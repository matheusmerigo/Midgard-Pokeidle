import type http from 'node:http';
import path from 'node:path';
import {
  BaseWindow,
  type BrowserWindow,
  type NativeImage,
  session,
  type WebContents,
  WebContentsView,
} from 'electron';
import type {
  LoginPlatform,
  PlaybackState,
  Settings,
  Slot,
  SlotStream,
  SlotStreamStatus,
  StreamHubSelection,
  StreamItemStatus,
  StreamPlatform,
} from '../../shared/types';
import { normalizeStreamUrl } from '../storage/store';
import { allowedPopup, platformForHost, streamOrigin } from './origins';

const VIEW_BACKGROUND = '#0A0A0A';
const GLOBAL_GOOGLE_PARTITION = 'persist:midgard-google';

const STREAM_BLOCKED_DOMAINS = [
  'irc-ws.chat.twitch.tv',
  'static-cdn.jtvnw.net/emoticons',
  'static-cdn.jtvnw.net/badges',
  'spade.twitch.tv',
  'countess.twitch.tv',
  'imasdk.googleapis.com',
];

const STREAM_HIDDEN_CSS = `
  /* Hide heavy live chat, sidebars, and animations while stream view is hidden in background. */
  .chat-room, [data-a-target="chat-room"], .right-column, .side-nav, .channel-root__right-column,
  #channel-chatroom, [data-testid="chatroom"] {
    display: none !important;
  }
  *, *::before, *::after {
    animation: none !important;
    transition: none !important;
  }
`;

export interface StreamManagerOptions {
  hostWin: BrowserWindow;
  getSlot: (id: string) => Slot | null;
  getSettings: () => Settings;
  isSlotRunning: (id: string) => boolean;
  getRunningIds: () => Iterable<string>;
  preparePartition: (slotId: string, partition: string) => void;
  partitionOf: (slotId: string) => string;
  getWindowIcon: () => NativeImage;
  onChange: () => void;
  onLog?: (
    type: 'start' | 'stop' | 'reload' | 'crash' | 'eco' | 'memory',
    slotName: string,
    message: string,
  ) => void;
  onProcessCrash?: (target: string, reason: string, exitCode: number) => void;
}

interface StreamViewEntry {
  key: string;
  wcId: number;
  slotId: string;
  streamId: string;
  platform: StreamPlatform;
  view: WebContentsView;
  targetUrl: string;
  navigationUrl: string;
  loading: boolean;
  failed: boolean;
  failedAt: number;
  hiddenCssKey: string | null;
  hiddenCssGen: number;
  playback?: PlaybackState;
  videoHeight?: number;
}

interface LoginViewEntry {
  key: string;
  slotId: string;
  platform: LoginPlatform;
  connectionId?: string;
  view: WebContentsView;
}

export interface HubRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface AuthInfo {
  twitch: boolean;
  twitchUser?: string;
  kick: boolean;
  kickUser?: string;
  kickToken?: string;
  googleSessionDetected: boolean;
  googleUser?: string;
  googleName?: string;
  googleAvatarUrl?: string;
}

const GOOGLE_AUTH_COOKIE_NAMES = new Set([
  'SID',
  'SSID',
  'HSID',
  'LSID',
  'APISID',
  'SAPISID',
  '__Secure-1PSID',
  '__Secure-3PSID',
]);

function maskGoogleEmail(email: string): string {
  const clean = email.trim();
  const at = clean.indexOf('@');
  if (at <= 0) return `${clean.slice(0, 4)}****`;
  return `${clean.slice(0, 4)}****${clean.slice(at)}`;
}

type ChannelLiveState = 'live' | 'offline' | 'unknown';

const STREAM_STAGGER_MS = 5_000;
const STREAM_FAILED_RETRY_MS = 60_000;
const STREAM_CRASH_BACKOFF_MS = [5_000, 15_000, 45_000] as const;
const STREAM_CRASH_WINDOW_MS = 180_000;
const STREAM_CRASH_MAX_IN_WINDOW = 5;
const AVATAR_CACHE_MAX = 100;
const AVATAR_TTL_MS = 6 * 60 * 60_000;
const AVATAR_FAIL_TTL_MS = 5 * 60_000;

async function withAuthDeadline<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

type KickChannel = { status: ChannelLiveState; avatar: string | null };

// Only canonical channel pages can share a player. Never merge login, video or clip routes.
function channelKey(platform: StreamPlatform, url: string): string | null {
  if (!url || streamOrigin(url) !== platform) return null;
  const parsed = new URL(url);
  const host = platform === 'kick' ? 'kick.com' : 'twitch.tv';
  if (parsed.hostname !== host && parsed.hostname !== `www.${host}`) return null;
  const channel = /^\/([\w-]+)\/?$/.exec(parsed.pathname)?.[1]?.toLowerCase();
  if (!channel || ['login', 'signup', 'directory', 'videos', 'clips'].includes(channel)) return null;
  return channel;
}

function _buildTwitchEmbedHtml(channel: string): string {
  const safeChannel = JSON.stringify(channel);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  html, body, #player { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #0A0A0A; }
</style>
<script src="https://player.twitch.tv/js/embed/v1.js"></script>
</head>
<body>
<div id="player"></div>
<script>
  (function () {
    const channel = ${safeChannel};
    let lastHeight = 160;
    function post(state, height) {
      window.postMessage({ type: 'midgard:twitch-playback', state, height: Number.isInteger(height) ? height : 0 }, window.location.origin);
    }
    if (!window.Twitch || !window.Twitch.Player) {
      post('buffering', 0);
      return;
    }
    const player = new window.Twitch.Player('player', {
      channel,
      width: '100%',
      height: '100%',
      autoplay: true,
      muted: true,
      parent: ['localhost'],
    });
    function pickLowestQuality() {
      try {
        const list = player.getQualities();
        if (!Array.isArray(list) || !list.length) return;
        const explicit = list.filter((q) => q && q.group && q.group !== 'auto' && q.group !== 'chunked');
        const target = explicit.find((q) => /^160p/.test(q.group)) || explicit[explicit.length - 1];
        if (target && target.group) {
          player.setQuality(target.group);
          const match = /^(\\d+)p/.exec(target.group);
          if (match) lastHeight = Number(match[1]) || 160;
        }
      } catch {}
    }
    function syncPlaying() {
      try {
        player.setMuted(true);
        pickLowestQuality();
        const q = player.getQuality();
        const match = typeof q === 'string' ? /^(\\d+)p/.exec(q) : null;
        if (match) lastHeight = Number(match[1]) || lastHeight;
      } catch {}
      post('watching', lastHeight);
    }
    player.addEventListener(window.Twitch.Player.READY, () => {
      try { player.setMuted(true); } catch {}
      pickLowestQuality();
    });
    player.addEventListener(window.Twitch.Player.PLAYING, syncPlaying);
    player.addEventListener(window.Twitch.Player.PAUSE, () => {
      post('paused', lastHeight);
      try { player.play(); } catch {}
    });
    player.addEventListener(window.Twitch.Player.PLAYBACK_BLOCKED, () => {
      post('buffering', 0);
      try { player.setMuted(true); player.play(); } catch {}
    });
    player.addEventListener(window.Twitch.Player.OFFLINE, () => post('paused', 0));
    player.addEventListener(window.Twitch.Player.ENDED, () => post('paused', 0));
    setInterval(() => {
      try {
        if (!player.isPaused() && !player.getEnded()) syncPlaying();
      } catch {}
    }, 15000);
  })();
</script>
</body>
</html>`;
}

void _buildTwitchEmbedHtml;

function playerUrl(targetUrl: string): string {
  return targetUrl;
}

// [Stream Manager]
export class StreamManager {
  private readonly opts: StreamManagerOptions;
  private readonly views = new Map<string, StreamViewEntry>();
  private readonly sharedPlayers = new Map<string, string>();
  private readonly viewByWcId = new Map<number, StreamViewEntry>();
  private readonly loginViews = new Map<string, LoginViewEntry>();
  private readonly startQueue = new Map<string, () => void>();
  private startTimer: ReturnType<typeof setTimeout> | null = null;
  private nextStartAt = 0;
  private readonly pendingStartTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly crashTimestamps = new Map<string, number[]>();
  private readonly crashPaused = new Set<string>();
  private readonly authCache = new Map<string, AuthInfo>();
  private readonly googleProfileCache = new Map<
    string,
    { email?: string; name?: string; avatarUrl?: string }
  >();
  private readonly authInflight = new Map<string, Promise<AuthInfo>>();
  private readonly authGen = new Map<string, symbol>();
  private readonly cookieWatchers = new Map<string, () => void>();
  private readonly cookieRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly syncSeq = new Map<string, number>();
  private syncCounter = 0;
  private readonly liveChannelCache = new Map<
    StreamPlatform,
    { key: string; status: ChannelLiveState; url: string | null; at: number }
  >();
  private readonly liveResolveInflight = new Map<
    StreamPlatform,
    { key: string; promise: Promise<{ status: ChannelLiveState; url: string | null }> }
  >();
  private readonly avatarCache = new Map<string, { url: string | null; at: number }>();
  private readonly avatarInflight = new Map<string, Promise<void>>();
  private readonly kickChannelInflight = new Map<string, Promise<KickChannel>>();
  private twitchEmbedServer: http.Server | null = null;
  private twitchEmbedOrigin: string | null = null;
  private connectionsVisible = false;
  private connectionsSlotId: string | null = null;
  private checkTimer: ReturnType<typeof setInterval> | null = null;

  private hiddenHost: BaseWindow | null = null;
  private hubWin: BrowserWindow | null = null;
  private activeHubKey: string | null = null;
  private activeHubIsLogin = false;
  private activeHubBoundsKey = '';

  constructor(opts: StreamManagerOptions) {
    this.opts = opts;
  }

  private connectionPartition(
    slotId: string,
    platform?: StreamPlatform | LoginPlatform,
    connectionId?: string,
  ): string {
    if (platform === 'google') return GLOBAL_GOOGLE_PARTITION;
    const id =
      connectionId ??
      (platform
        ? this.opts.getSlot(slotId)?.streams?.find((stream) => stream.platform === platform)?.connectionId
        : undefined);
    return id
      ? `persist:midgard-stream-${id.replace(/[^a-zA-Z0-9_-]/g, '_')}`
      : this.opts.partitionOf(slotId);
  }

  private getOrCreateHiddenHost(): BaseWindow {
    if (this.hiddenHost && !this.hiddenHost.isDestroyed()) return this.hiddenHost;
    this.hiddenHost = new BaseWindow({
      width: 480,
      height: 300,
      show: false,
      skipTaskbar: true,
      frame: false,
      backgroundColor: VIEW_BACKGROUND,
      icon: this.opts.getWindowIcon(),
    });
    return this.hiddenHost;
  }

  private extractChannelLabel(platform: StreamPlatform, url?: string): string | undefined {
    if (!url) return undefined;
    const stripped =
      platform === 'twitch'
        ? url.replace(/^https?:\/\/(www\.)?twitch\.tv\//i, '')
        : url.replace(/^https?:\/\/(www\.)?kick\.com\//i, '');
    const slug = stripped.split(/[/?#]/)[0]?.trim();
    if (!slug || slug.toLowerCase() === 'login') return undefined;
    return slug;
  }

  private extractTwitchUser(cookies: Electron.Cookie[]): string | undefined {
    const twilight = cookies.find((c) => c.name === 'twilight-user' && Boolean(c.value));
    if (twilight) {
      try {
        const parsed = JSON.parse(decodeURIComponent(twilight.value)) as {
          displayName?: string;
          login?: string;
        };
        const name = (parsed.displayName || parsed.login || '').trim();
        if (name) return name;
      } catch {
        // Fallback to plain cookies below.
      }
    }
    const raw = cookies.find((c) => (c.name === 'login' || c.name === 'name') && Boolean(c.value))?.value;
    if (!raw) return undefined;
    try {
      return decodeURIComponent(raw).trim() || undefined;
    } catch {
      return raw.trim() || undefined;
    }
  }

  private async resolveKickUser(
    slotId: string,
    ses: Electron.Session,
    kickCookies: Electron.Cookie[],
  ): Promise<string | undefined> {
    const isKickView = (wc?: Electron.WebContents) =>
      wc && !wc.isDestroyed() && streamOrigin(wc.getURL()) === 'kick';
    let wc = this.loginViews.get(`${slotId}:login:kick`)?.view.webContents;
    if (!isKickView(wc)) {
      wc = undefined;
      for (const entry of this.views.values()) {
        if (entry.slotId === slotId && entry.platform === 'kick' && isKickView(entry.view.webContents)) {
          wc = entry.view.webContents;
          break;
        }
      }
    }

    if (wc) {
      try {
        const username = await withAuthDeadline(
          wc.executeJavaScript(
            `fetch('/api/v1/user', { credentials: 'include', signal: AbortSignal.timeout(2000), headers: { Accept: 'application/json' } })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => (d && typeof d.username === 'string' ? d.username.trim() : ''))
            .catch(() => '')`,
          ),
          2200,
        );
        if (typeof username === 'string' && username) return username;
      } catch {
        // Ignore transient script errors and try fallback below.
      }
    }

    const sessionCookie = kickCookies.find((c) => c.name === 'session_token' && Boolean(c.value))?.value;
    let bearer: string | undefined;
    if (sessionCookie) {
      try {
        bearer = decodeURIComponent(sessionCookie);
      } catch {
        bearer = sessionCookie;
      }
    }

    try {
      const res = await ses.fetch('https://kick.com/api/v1/user', {
        headers: {
          Accept: 'application/json',
          ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        },
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        const data = (await res.json()) as { username?: string };
        if (typeof data?.username === 'string' && data.username.trim()) {
          return data.username.trim();
        }
      }
    } catch {
      // Ignore transient network errors while fetching Kick username.
    }
    return undefined;
  }

  private ensureCookieWatcher(slotId: string, partition: string): void {
    if (this.cookieWatchers.has(slotId)) return;
    const { cookies } = session.fromPartition(partition);
    const onChange = (_event: Electron.Event, cookie: Electron.Cookie) => {
      const platform = platformForHost(cookie.domain ?? '');
      const domain = (cookie.domain ?? '').toLowerCase().replace(/^\./, '');
      const isGoogle = domain === 'google.com' || domain.endsWith('.google.com');
      if (!platform && !isGoogle) return;
      const isTwitch = platform === 'twitch';
      const isKick = platform === 'kick';
      const isAuthCookie =
        (isTwitch &&
          (cookie.name === 'auth-token' ||
            cookie.name === 'twilight-user' ||
            cookie.name === 'login' ||
            cookie.name === 'name')) ||
        (isKick && (cookie.name === 'session_token' || cookie.name.startsWith('remember_web'))) ||
        (isGoogle && GOOGLE_AUTH_COOKIE_NAMES.has(cookie.name));
      if (!isAuthCookie) return;

      // A debounced refresh must never join a lookup started before this cookie change.
      const authKey = `${slotId}:${partition}`;
      this.authGen.set(authKey, Symbol());
      this.authInflight.delete(authKey);
      const prev = this.authCache.get(slotId);
      if (prev) {
        this.authCache.set(slotId, {
          ...prev,
          ...(isTwitch ? { twitchUser: undefined } : {}),
          ...(isKick ? { kickUser: undefined, kickToken: undefined } : {}),
        });
      }
      const existingTimer = this.cookieRefreshTimers.get(slotId);
      if (existingTimer) clearTimeout(existingTimer);
      this.cookieRefreshTimers.set(
        slotId,
        setTimeout(() => {
          this.cookieRefreshTimers.delete(slotId);
          void this.refreshAuth(
            slotId,
            undefined,
            partition === GLOBAL_GOOGLE_PARTITION ? 'google' : undefined,
          );
        }, 400),
      );
    };
    cookies.on('changed', onChange);
    this.cookieWatchers.set(slotId, () => cookies.removeListener('changed', onChange));
  }

  async refreshAuth(
    slotId: string,
    connectionId?: string,
    platform?: StreamPlatform | 'google',
  ): Promise<AuthInfo> {
    const partition = this.connectionPartition(slotId, platform, connectionId);
    const authKey = `${slotId}:${partition}`;
    const existing = this.authInflight.get(authKey);
    if (existing) return existing;

    this.ensureCookieWatcher(slotId, partition);
    if (partition !== GLOBAL_GOOGLE_PARTITION) this.ensureCookieWatcher(slotId, GLOBAL_GOOGLE_PARTITION);
    const gen = Symbol();
    this.authGen.set(authKey, gen);

    const job = (async () => {
      const ses = session.fromPartition(partition);
      const authSes = platform === 'google' ? session.fromPartition(this.opts.partitionOf(slotId)) : ses;
      const googleSes = session.fromPartition(GLOBAL_GOOGLE_PARTITION);
      const cookies = await withAuthDeadline(
        Promise.all([
          authSes.cookies.get({ url: 'https://www.twitch.tv' }),
          authSes.cookies.get({ url: 'https://kick.com' }),
          googleSes.cookies.get({ url: 'https://accounts.google.com' }),
        ]).catch(() => undefined),
        3000,
      );
      if (!cookies || this.authGen.get(authKey) !== gen) {
        return this.authCache.get(slotId) ?? { twitch: false, kick: false, googleSessionDetected: false };
      }
      const [twitchCookies, kickCookies, googleCookies] = cookies;
      const twitch = twitchCookies.some((c) => c.name === 'auth-token' && Boolean(c.value));
      const kickToken = kickCookies.find((c) => c.name === 'session_token' && Boolean(c.value))?.value;
      const kick =
        Boolean(kickToken) || kickCookies.some((c) => c.name.startsWith('remember_web') && Boolean(c.value));
      const prev = this.authCache.get(slotId);
      const twitchUser = twitch ? (this.extractTwitchUser(twitchCookies) ?? prev?.twitchUser) : undefined;
      const canReuseKickUser = Boolean(
        kick && prev?.kickUser && prev.kickToken && prev.kickToken === kickToken,
      );
      const kickUser = kick
        ? canReuseKickUser
          ? prev?.kickUser
          : await withAuthDeadline(this.resolveKickUser(slotId, authSes, kickCookies), 6500)
        : undefined;

      const googleSessionDetected = googleCookies.some(
        (c) => GOOGLE_AUTH_COOKIE_NAMES.has(c.name) && Boolean(c.value),
      );
      if (!googleSessionDetected) this.googleProfileCache.delete(GLOBAL_GOOGLE_PARTITION);
      const googleProfile = googleSessionDetected
        ? this.googleProfileCache.get(GLOBAL_GOOGLE_PARTITION)
        : undefined;
      const next: AuthInfo = {
        twitch,
        twitchUser,
        kick,
        kickUser,
        kickToken,
        googleSessionDetected,
        googleUser: googleProfile?.email,
        googleName: googleProfile?.name,
        googleAvatarUrl: googleProfile?.avatarUrl,
      };
      if (this.authGen.get(authKey) !== gen) {
        return this.authCache.get(slotId) ?? next;
      }
      this.authCache.set(slotId, next);
      if (
        !prev ||
        prev.twitch !== next.twitch ||
        prev.twitchUser !== next.twitchUser ||
        prev.kick !== next.kick ||
        prev.kickUser !== next.kickUser ||
        prev.googleSessionDetected !== next.googleSessionDetected ||
        prev.googleUser !== next.googleUser ||
        prev.googleName !== next.googleName ||
        prev.googleAvatarUrl !== next.googleAvatarUrl
      ) {
        this.opts.onChange();
      }
      return next;
    })().finally(() => {
      if (this.authInflight.get(authKey) === job) {
        this.authInflight.delete(authKey);
      }
    });
    this.authInflight.set(authKey, job);
    return job;
  }

  clearAuthCache(slotId: string): void {
    this.cookieWatchers.get(slotId)?.();
    this.cookieWatchers.delete(slotId);
    this.authGen.delete(slotId);
    const timer = this.cookieRefreshTimers.get(slotId);
    if (timer) {
      clearTimeout(timer);
      this.cookieRefreshTimers.delete(slotId);
    }
    this.authInflight.delete(slotId);
    this.authCache.delete(slotId);
  }

  resetCrashState(slotId: string, streamId?: string): void {
    if (streamId) {
      const key = `${slotId}:${streamId}`;
      this.crashPaused.delete(key);
      this.crashTimestamps.delete(key);
      return;
    }
    const prefix = `${slotId}:`;
    for (const key of [...this.crashPaused]) {
      if (key.startsWith(prefix)) this.crashPaused.delete(key);
    }
    for (const key of [...this.crashTimestamps.keys()]) {
      if (key.startsWith(prefix)) this.crashTimestamps.delete(key);
    }
  }

  private isTwitchEmbedUrl(raw: string): boolean {
    if (!this.twitchEmbedOrigin) return false;
    try {
      const parsed = new URL(raw);
      return parsed.origin === this.twitchEmbedOrigin && parsed.pathname === '/twitch-embed';
    } catch {
      return false;
    }
  }

  private closeTwitchEmbedServer(): void {
    this.twitchEmbedOrigin = null;
    if (this.twitchEmbedServer) {
      try {
        this.twitchEmbedServer.close();
      } catch {
        // Ignore close errors during shutdown.
      }
      this.twitchEmbedServer = null;
    }
  }

  private destroyHiddenHostIfIdle(): void {
    if (this.views.size === 0 && this.pendingStartTimers.size === 0 && this.startQueue.size === 0) {
      this.closeTwitchEmbedServer();
    }
    if (this.views.size === 0 && this.hiddenHost && !this.hiddenHost.isDestroyed()) {
      this.hiddenHost.destroy();
      this.hiddenHost = null;
    }
  }

  private setAvatarCache(key: string, url: string | null): void {
    if (!this.avatarCache.has(key) && this.avatarCache.size >= AVATAR_CACHE_MAX) {
      const oldestKey = this.avatarCache.keys().next().value;
      if (oldestKey !== undefined) this.avatarCache.delete(oldestKey);
    }
    this.avatarCache.set(key, { url, at: Date.now() });
  }

  private fetchKickChannel(slug: string): Promise<KickChannel> {
    const existing = this.kickChannelInflight.get(slug);
    if (existing) return existing;
    const job = (async (): Promise<KickChannel> => {
      try {
        const res = await fetch(`https://kick.com/api/v2/channels/${encodeURIComponent(slug)}`, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) return { status: res.status === 404 ? 'offline' : 'unknown', avatar: null };
        const data = (await res.json()) as { livestream?: unknown; user?: { profile_pic?: string } };
        const url = data?.user?.profile_pic;
        return {
          status: data?.livestream ? 'live' : 'offline',
          avatar: typeof url === 'string' && url.startsWith('https://') ? url : null,
        };
      } catch {
        return { status: 'unknown', avatar: null };
      }
    })().finally(() => {
      if (this.kickChannelInflight.get(slug) === job) this.kickChannelInflight.delete(slug);
    });
    this.kickChannelInflight.set(slug, job);
    return job;
  }

  private ensureAvatar(platform: StreamPlatform, channel?: string): string | undefined {
    if (!channel) return undefined;
    const slug = channel.toLowerCase();
    const key = `${platform}:${slug}`;
    const cached = this.avatarCache.get(key);
    if (cached && Date.now() - cached.at < (cached.url ? AVATAR_TTL_MS : AVATAR_FAIL_TTL_MS)) {
      return cached.url ?? undefined;
    }
    if (!this.avatarInflight.has(key)) {
      const job = Promise.resolve()
        .then(async () => {
          if (!this.connectionsVisible || this.avatarInflight.get(key) !== job) return;
          let found: string | null = null;
          try {
            if (platform === 'kick') {
              found = (await this.fetchKickChannel(slug)).avatar;
            } else {
              const res = await fetch(`https://www.twitch.tv/${encodeURIComponent(slug)}`, {
                signal: AbortSignal.timeout(5000),
              });
              if (res.ok) {
                const html = await res.text();
                const jsonMatch = /"profileImageURL"\s*:\s*"(https:[^"]+)"/i.exec(html);
                const ogMatch =
                  /<meta[^>]+property=["']og:image["'][^>]+content=["'](https:[^"']+)["']/i.exec(html);
                const candidate = jsonMatch?.[1]?.replace(/\\u002F/g, '/') ?? ogMatch?.[1];
                if (candidate?.startsWith('https://')) {
                  found = candidate;
                }
              }
            }
          } catch {
            found = null;
          }
          if (this.avatarInflight.get(key) !== job) return;
          this.setAvatarCache(key, found);
          if (this.connectionsVisible && found !== (cached?.url ?? null)) this.opts.onChange();
        })
        .finally(() => {
          if (this.avatarInflight.get(key) === job) {
            this.avatarInflight.delete(key);
          }
        });
      this.avatarInflight.set(key, job);
    }
    return cached?.url ?? undefined;
  }

  getStatusSnapshot(allSlots: Slot[]): Record<string, SlotStreamStatus> {
    const settings = this.opts.getSettings();
    const out: Record<string, SlotStreamStatus> = {};

    const buildItem = (slot: Slot, stream: SlotStream): StreamItemStatus => {
      const key = this.playerKey(slot.id, stream.id);
      const entry = this.views.get(key);
      const alive = Boolean(entry && !entry.view.webContents.isDestroyed());
      const activeUrl = entry?.targetUrl || stream.url || undefined;
      const channel = this.extractChannelLabel(stream.platform, activeUrl);
      const avatarUrl =
        this.connectionsVisible &&
        slot.id === this.connectionsSlotId &&
        stream.enabled &&
        this.opts.isSlotRunning(slot.id)
          ? this.ensureAvatar(stream.platform, channel)
          : undefined;

      const owner =
        entry && entry.streamId !== stream.id
          ? slot.streams?.find((item) => item.id === entry.streamId)
          : stream;
      const common = {
        id: stream.id,
        platform: stream.platform,
        url: stream.url,
        activeUrl,
        channel,
        avatarUrl,
        enabled: stream.enabled,
        playerMode: owner?.playerMode ?? 'page',
        connectionId: owner?.connectionId,
      };
      if (!stream.enabled) return { ...common, state: 'off' };
      if (!this.opts.isSlotRunning(slot.id)) return { ...common, state: 'waiting-account' };
      if (alive && entry) {
        return {
          ...common,
          hasView: true,
          videoHeight: entry.videoHeight,
          state: entry.failed ? 'no-channel' : entry.loading ? 'loading' : (entry.playback ?? 'buffering'),
        };
      }
      if (this.crashPaused.has(key)) return { ...common, state: 'crash-paused' };
      const channels = stream.platform === 'twitch' ? settings.twitchChannels : settings.kickChannels;
      const cached = this.liveChannelCache.get(stream.platform);
      const hasGlobal = channels.length > 0 && cached?.status !== 'offline';
      return {
        ...common,
        state: stream.url || hasGlobal ? 'loading' : 'no-channel',
      };
    };

    for (const slot of allSlots) {
      const auth = this.authCache.get(slot.id);
      out[slot.id] = {
        twitchLoggedIn: auth?.twitch ?? false,
        twitchUser: auth?.twitchUser,
        kickLoggedIn: auth?.kick ?? false,
        kickUser: auth?.kickUser,
        googleSessionDetected: auth?.googleSessionDetected ?? false,
        googleUser: auth?.googleUser,
        googleName: auth?.googleName,
        googleAvatarUrl: auth?.googleAvatarUrl,
        items: (slot.streams ?? []).map((s) => buildItem(slot, s)),
      };
    }
    return out;
  }

  setConnectionsContext(visible: boolean, slotId?: string | null): void {
    if (slotId !== undefined) this.connectionsSlotId = slotId;
    if (visible === this.connectionsVisible) return;
    this.connectionsVisible = visible;
    const entry = this.activeHubKey && !this.activeHubIsLogin && this.views.get(this.activeHubKey);
    if (entry) this.syncStreamHiddenCss(entry);
  }

  private isHubVisible(): boolean {
    return Boolean(
      this.connectionsVisible &&
        this.hubWin &&
        !this.hubWin.isDestroyed() &&
        this.hubWin.isVisible() &&
        !this.hubWin.isMinimized(),
    );
  }

  shouldBlockRequest(slotId: string, webContentsId: number, resourceType: string, lowerUrl: string): boolean {
    const entry = this.viewByWcId.get(webContentsId);
    if (!entry || entry.slotId !== slotId) return false;
    if (this.activeHubKey === entry.key && !this.activeHubIsLogin && this.isHubVisible()) {
      return false;
    }
    return (
      resourceType === 'font' ||
      resourceType === 'image' ||
      resourceType === 'ping' ||
      resourceType === 'cspReport' ||
      STREAM_BLOCKED_DOMAINS.some((domain) => lowerUrl.includes(domain))
    );
  }

  private async isChannelLive(platform: StreamPlatform, url: string): Promise<ChannelLiveState> {
    try {
      if (platform === 'twitch') {
        const signal = AbortSignal.timeout(5000);
        const slug = this.extractChannelLabel('twitch', url)?.toLowerCase();
        if (slug) {
          const headRes = await fetch(
            `https://static-cdn.jtvnw.net/previews-ttv/live_user_${encodeURIComponent(slug)}-320x180.jpg`,
            { method: 'HEAD', redirect: 'manual', signal },
          ).catch(() => null);
          if (headRes) {
            if (headRes.status === 200) return 'live';
            if (headRes.status === 404 || headRes.status === 301 || headRes.status === 302) return 'offline';
          }
        }
        const res = await fetch(url, { signal });
        if (!res.ok) return 'unknown';
        const html = await res.text();
        return html.includes('"isLiveBroadcast":true') ? 'live' : 'offline';
      }
      const slug = url.replace(/^https?:\/\/(www\.)?kick\.com\//i, '').split(/[/?#]/)[0];
      if (!slug) return 'offline';
      const { status, avatar } = await this.fetchKickChannel(slug.toLowerCase());
      if (avatar) this.setAvatarCache(`kick:${slug.toLowerCase()}`, avatar);
      return status;
    } catch {
      return 'unknown';
    }
  }

  private async resolveStreamUrl(stream: SlotStream, currentUrl?: string): Promise<string | null> {
    if (stream.url) return stream.url;
    const settings = this.opts.getSettings();
    const rawList = stream.platform === 'twitch' ? settings.twitchChannels : settings.kickChannels;
    const list = [
      ...new Set(rawList.map((entry) => normalizeStreamUrl(stream.platform, entry)).filter(Boolean)),
    ];
    if (list.length === 0) return null;

    const fallback = currentUrl && list.includes(currentUrl) ? currentUrl : null;
    const cacheKey = list.join('|');
    const cached = this.liveChannelCache.get(stream.platform);
    if (cached && cached.key === cacheKey && Date.now() - cached.at < 60_000) {
      if (cached.status === 'unknown') return fallback;
      return cached.url;
    }

    let inflight = this.liveResolveInflight.get(stream.platform);
    if (!inflight || inflight.key !== cacheKey) {
      const checks = Promise.all(list.map((candidate) => this.isChannelLive(stream.platform, candidate)));
      const promise = checks
        .then((results) => {
          const url = list[results.indexOf('live')] ?? null;
          const status: ChannelLiveState = url ? 'live' : results.includes('unknown') ? 'unknown' : 'offline';
          const latest = this.liveResolveInflight.get(stream.platform);
          if (latest?.promise === promise) {
            this.liveChannelCache.set(stream.platform, { key: cacheKey, status, url, at: Date.now() });
            if (cached?.status !== status) this.opts.onChange();
          }
          return { status, url };
        })
        .finally(() => {
          if (this.liveResolveInflight.get(stream.platform)?.promise === promise) {
            this.liveResolveInflight.delete(stream.platform);
          }
        });
      inflight = { key: cacheKey, promise };
      this.liveResolveInflight.set(stream.platform, inflight);
    }

    const resolved = await inflight.promise;
    if (resolved.status === 'unknown') return fallback;
    return resolved.url;
  }

  ensureCheckTimer(): void {
    let hasActive = false;
    for (const id of this.opts.getRunningIds()) {
      const s = this.opts.getSlot(id);
      if (s?.streams?.some((st) => st.enabled)) {
        hasActive = true;
        break;
      }
    }
    if (!hasActive) {
      if (this.checkTimer) {
        clearInterval(this.checkTimer);
        this.checkTimer = null;
      }
      return;
    }
    if (this.checkTimer) return;
    this.checkTimer = setInterval(() => {
      this.syncAll();
    }, 60_000);
  }

  syncAll(): void {
    for (const id of [...this.opts.getRunningIds()]) {
      this.syncSlot(id);
    }
  }

  private syncStreamHiddenCss(entry: StreamViewEntry): void {
    const wc = entry.view.webContents;
    if (wc.isDestroyed()) return;
    const displayedInHub = this.activeHubKey === entry.key && !this.activeHubIsLogin && this.isHubVisible();

    if (!displayedInHub) {
      if (entry.hiddenCssKey) return;
      const gen = ++entry.hiddenCssGen;
      void wc
        .insertCSS(STREAM_HIDDEN_CSS)
        .then((cssKey) => {
          if (wc.isDestroyed()) return;
          const stillHidden =
            this.activeHubKey !== entry.key || this.activeHubIsLogin || !this.isHubVisible();
          if (gen === entry.hiddenCssGen && stillHidden) {
            entry.hiddenCssKey = cssKey;
          } else {
            void wc.removeInsertedCSS(cssKey).catch(() => {});
          }
        })
        .catch(() => {});
      if (typeof wc.executeJavaScript === 'function') {
        void wc
          .executeJavaScript(
            `document.getAnimations?.().forEach((a) => { if (a.playState === 'running') a.pause(); });`,
            true,
          )
          .catch(() => {});
      }
    } else {
      entry.hiddenCssGen++;
      if (entry.hiddenCssKey) {
        const cssKey = entry.hiddenCssKey;
        entry.hiddenCssKey = null;
        void wc.removeInsertedCSS(cssKey).catch(() => {});
      }
      if (typeof wc.executeJavaScript === 'function') {
        void wc
          .executeJavaScript(
            `document.getAnimations?.().forEach((a) => { if (a.playState === 'paused') a.play(); });`,
            true,
          )
          .catch(() => {});
      }
    }
  }

  private detachViewFromParents(view: WebContentsView): void {
    if (this.hubWin && !this.hubWin.isDestroyed()) {
      try {
        this.hubWin.contentView.removeChildView(view);
      } catch {
        // Ignore if not attached.
      }
    }
    if (this.hiddenHost && !this.hiddenHost.isDestroyed()) {
      try {
        this.hiddenHost.contentView.removeChildView(view);
      } catch {
        // Ignore if not attached.
      }
    }
  }

  private attachToHiddenHost(entry: StreamViewEntry): void {
    const host = this.getOrCreateHiddenHost();
    this.detachViewFromParents(entry.view);
    host.contentView.addChildView(entry.view);
    entry.view.setBounds({ x: 0, y: 0, width: 320, height: 180 });
    entry.view.setVisible(true);
    this.syncStreamHiddenCss(entry);
  }

  private createStreamView(slotId: string, stream: SlotStream, url: string): StreamViewEntry {
    const key = `${slotId}:${stream.id}`;
    const partition = this.connectionPartition(slotId, stream.platform, stream.connectionId);
    this.opts.preparePartition(slotId, partition);

    const view = new WebContentsView({
      webPreferences: {
        partition,
        preload: path.resolve(__dirname, '../preload/stream.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    view.setBackgroundColor(VIEW_BACKGROUND);
    view.setBorderRadius(5);
    const wc = view.webContents;
    wc.setBackgroundThrottling(false);
    wc.setAudioMuted(true);
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));

    const wcId = wc.id;
    const entry: StreamViewEntry = {
      key,
      wcId,
      slotId,
      streamId: stream.id,
      platform: stream.platform,
      view,
      targetUrl: url,
      navigationUrl: playerUrl(url),
      loading: true,
      failed: false,
      failedAt: 0,
      hiddenCssKey: null,
      hiddenCssGen: 0,
    };
    this.viewByWcId.set(wcId, entry);
    wc.once('destroyed', () => {
      if (this.viewByWcId.get(wcId) === entry) {
        this.viewByWcId.delete(wcId);
      }
    });

    wc.on('ipc-message', (event, channel, state: unknown, height: unknown) => {
      const validOrigin =
        event.senderFrame === wc.mainFrame &&
        (streamOrigin(event.senderFrame.url) === entry.platform ||
          (entry.platform === 'twitch' && this.isTwitchEmbedUrl(event.senderFrame.url)));
      if (channel !== 'midgard:playback' || this.views.get(key) !== entry || entry.failed || !validOrigin)
        return;
      if (state !== 'watching' && state !== 'paused' && state !== 'buffering') return;
      if (typeof height !== 'number' || !Number.isInteger(height) || height < 0 || height > 16384) return;
      if (entry.playback === state && entry.videoHeight === height) return;
      entry.playback = state;
      entry.videoHeight = height;
      this.opts.onChange();
    });

    const markLoaded = () => {
      if (entry.loading) {
        entry.loading = false;
        this.opts.onChange();
      }
    };

    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      entry.playback = undefined;
      entry.videoHeight = undefined;
      entry.hiddenCssGen++;
      entry.hiddenCssKey = null;
      entry.failed = false;
      if (!entry.loading) {
        entry.loading = true;
        this.opts.onChange();
      }
    });
    wc.on('did-navigate', () => {
      void this.refreshAuth(slotId, stream.connectionId, stream.platform);
    });
    wc.on('dom-ready', () => {
      this.syncStreamHiddenCss(entry);
      if (!entry.failed) markLoaded();
    });
    wc.on('did-finish-load', () => {
      entry.failed = false;
      this.syncStreamHiddenCss(entry);
      markLoaded();
      void this.refreshAuth(slotId, stream.connectionId, stream.platform);
    });
    wc.on('did-stop-loading', () => {
      if (!entry.failed) markLoaded();
    });
    wc.on('did-fail-load', (_e, errorCode, _desc, _url, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return;
      entry.loading = false;
      entry.failed = true;
      entry.failedAt = Date.now();
      this.opts.onChange();
    });
    wc.on('render-process-gone', (_event, details) => {
      const slot = this.opts.getSlot(slotId);
      const reason = details?.reason ?? 'unknown';
      const exitCode = details?.exitCode ?? -1;
      this.opts.onProcessCrash?.(`${slot?.name ?? slotId}:live:${stream.platform}`, reason, exitCode);
      const now = Date.now();
      const recent = (this.crashTimestamps.get(key) ?? []).filter((ts) => now - ts < STREAM_CRASH_WINDOW_MS);
      recent.push(now);
      this.crashTimestamps.set(key, recent);
      this.close(key);
      if (recent.length >= STREAM_CRASH_MAX_IN_WINDOW) {
        this.crashPaused.add(key);
        if (slot) {
          this.opts.onLog?.(
            'crash',
            slot.name,
            `Múltiplas quedas na live (${reason}); recuperação automática pausada`,
          );
        }
        this.opts.onChange();
        return;
      }
      const delay =
        STREAM_CRASH_BACKOFF_MS[Math.min(recent.length - 1, STREAM_CRASH_BACKOFF_MS.length - 1)] ??
        STREAM_CRASH_BACKOFF_MS[0];
      if (slot) {
        this.opts.onLog?.(
          'crash',
          slot.name,
          `Player de live travou (${reason}); reabrindo em ${Math.round(delay / 1000)}s`,
        );
      }
      if (this.opts.isSlotRunning(slotId) && !this.opts.hostWin.isDestroyed()) {
        const timer = setTimeout(() => {
          this.pendingStartTimers.delete(key);
          if (!this.opts.hostWin.isDestroyed() && this.opts.isSlotRunning(slotId)) {
            this.syncSlot(slotId);
          }
        }, delay);
        this.pendingStartTimers.set(key, timer);
      }
    });

    this.views.set(key, entry);
    this.attachToHiddenHost(entry);
    this.opts.onChange();

    void wc.loadURL(entry.navigationUrl).catch(() => {});
    return entry;
  }

  private drainStarts(): void {
    if (this.startTimer || !this.startQueue.size) return;
    const wait = this.nextStartAt - Date.now();
    if (wait > STREAM_STAGGER_MS) this.nextStartAt = Date.now() + STREAM_STAGGER_MS;
    if (wait > 0) {
      this.startTimer = setTimeout(
        () => {
          this.startTimer = null;
          this.drainStarts();
        },
        Math.min(wait, STREAM_STAGGER_MS),
      );
      return;
    }
    const next = this.startQueue.entries().next();
    if (next.done) return;
    const [key, start] = next.value;
    this.startQueue.delete(key);
    start();
    this.drainStarts();
  }

  private clearPendingStart(key: string): void {
    this.startQueue.delete(key);
    if (!this.startQueue.size && this.startTimer) {
      clearTimeout(this.startTimer);
      this.startTimer = null;
    }
    const timer = this.pendingStartTimers.get(key);
    if (timer) {
      clearTimeout(timer);
      this.pendingStartTimers.delete(key);
    }
  }

  close(key: string): void {
    this.sharedPlayers.delete(key);
    this.clearPendingStart(key);
    this.syncSeq.delete(key);
    const entry = this.views.get(key);
    if (!entry) return;
    if (this.activeHubKey === key && !this.activeHubIsLogin) {
      this.activeHubKey = null;
    }
    this.views.delete(key);
    if (this.viewByWcId.get(entry.wcId) === entry) {
      this.viewByWcId.delete(entry.wcId);
    }
    this.detachViewFromParents(entry.view);
    const wc = entry.view.webContents;
    if (wc && !wc.isDestroyed()) {
      wc.removeAllListeners();
      wc.stop();
      wc.close();
    }
    this.destroyHiddenHostIfIdle();
    this.opts.onChange();
  }

  closeSlot(slotId: string): void {
    for (const key of this.sharedPlayers.keys()) {
      if (key.startsWith(`${slotId}:`)) this.sharedPlayers.delete(key);
    }
    for (const key of [...this.pendingStartTimers.keys(), ...this.startQueue.keys()]) {
      if (key.startsWith(`${slotId}:`)) this.clearPendingStart(key);
    }
    for (const key of [...this.syncSeq.keys()]) {
      if (key.startsWith(`${slotId}:`)) this.syncSeq.delete(key);
    }
    this.resetCrashState(slotId);
    for (const key of [...this.views.keys()]) {
      if (key.startsWith(`${slotId}:`)) this.close(key);
    }
    for (const [loginKey, loginEntry] of [...this.loginViews.entries()]) {
      if (loginEntry.slotId === slotId) {
        this.destroyLoginView(loginKey);
      }
    }
    this.destroyHiddenHostIfIdle();
  }

  closeAll(): void {
    if (this.checkTimer) {
      clearInterval(this.checkTimer);
      this.checkTimer = null;
    }
    for (const key of [...this.pendingStartTimers.keys(), ...this.startQueue.keys()])
      this.clearPendingStart(key);
    for (const key of [...this.views.keys()]) this.close(key);
    for (const loginKey of [...this.loginViews.keys()]) this.destroyLoginView(loginKey);
    this.nextStartAt = 0;
    this.liveResolveInflight.clear();
    this.liveChannelCache.clear();
    this.viewByWcId.clear();
    this.syncSeq.clear();
    this.sharedPlayers.clear();
    this.crashTimestamps.clear();
    this.crashPaused.clear();
    for (const id of this.cookieWatchers.keys()) this.clearAuthCache(id);
    this.avatarInflight.clear();
    this.kickChannelInflight.clear();
    if (this.hiddenHost && !this.hiddenHost.isDestroyed()) {
      this.hiddenHost.destroy();
      this.hiddenHost = null;
    }
    this.closeTwitchEmbedServer();
  }

  private playerKey(slotId: string, streamId: string): string {
    const key = `${slotId}:${streamId}`;
    return this.sharedPlayers.get(key) ?? key;
  }

  private async syncOneStream(slotId: string, stream: SlotStream): Promise<void> {
    const key = `${slotId}:${stream.id}`;
    const seq = ++this.syncCounter;
    this.syncSeq.set(key, seq);

    if (!stream.enabled || !this.opts.isSlotRunning(slotId) || this.crashPaused.has(key)) {
      this.close(key);
      return;
    }

    const requestedUrl = stream.url;
    const requestedPlatform = stream.platform;
    const existingBefore = this.views.get(this.playerKey(slotId, stream.id));
    const url = await this.resolveStreamUrl(stream, existingBefore?.targetUrl);
    if (this.syncSeq.get(key) !== seq) return;
    if (this.opts.hostWin.isDestroyed() || !url || !this.opts.isSlotRunning(slotId)) {
      this.close(key);
      return;
    }

    const latestSlot = this.opts.getSlot(slotId);
    const latestStream = latestSlot?.streams?.find((s) => s.id === stream.id);
    if (!latestSlot || !latestStream?.enabled) {
      this.close(key);
      return;
    }

    if (latestStream.platform !== requestedPlatform || latestStream.url !== requestedUrl) {
      return this.syncOneStream(slotId, latestStream);
    }
    const channel = channelKey(stream.platform, url);
    if (channel) {
      const candidates =
        latestSlot.streams?.filter((item) => item.enabled && item.platform === stream.platform) ?? [];
      // Prefer direct channels regardless of the order in which global lookups resolve.
      const owner =
        candidates.find((item) => channelKey(item.platform, item.url) === channel) ??
        candidates.find((item) => !item.url);
      if (owner && owner.id !== stream.id) {
        const ownerKey = `${slotId}:${owner.id}`;
        if (this.sharedPlayers.get(key) !== ownerKey) {
          this.close(key);
          this.sharedPlayers.set(key, ownerKey);
          this.opts.onChange();
        }
        return;
      }
    }
    if (this.sharedPlayers.delete(key)) this.opts.onChange();
    const existing = this.views.get(key);
    if (existing && !existing.view.webContents.isDestroyed()) {
      const shouldRetryFailed = existing.failed && Date.now() - existing.failedAt >= STREAM_FAILED_RETRY_MS;
      const navigationUrl = playerUrl(url);
      if (existing.targetUrl !== url || existing.navigationUrl !== navigationUrl || shouldRetryFailed) {
        existing.targetUrl = url;
        existing.navigationUrl = navigationUrl;
        existing.playback = undefined;
        existing.videoHeight = undefined;
        existing.failed = false;
        existing.failedAt = 0;
        existing.loading = true;
        void existing.view.webContents.loadURL(navigationUrl).catch(() => {});
      }
      return;
    }

    this.startQueue.set(key, () => {
      const current = this.opts.getSlot(slotId)?.streams?.find((s) => s.id === stream.id);
      if (
        this.syncSeq.get(key) !== seq ||
        this.crashPaused.has(key) ||
        this.opts.hostWin.isDestroyed() ||
        !this.opts.isSlotRunning(slotId) ||
        !current?.enabled
      )
        return;
      if (current.url !== requestedUrl || current.platform !== requestedPlatform) {
        void this.syncOneStream(slotId, current);
        return;
      }
      this.nextStartAt = Date.now() + STREAM_STAGGER_MS;
      this.createStreamView(slotId, current, url);
      this.opts.onLog?.(
        'start',
        latestSlot.name,
        `Stream ${current.platform === 'twitch' ? 'Twitch' : 'Kick'} iniciada (${this.extractChannelLabel(current.platform, url) ?? url})`,
      );
      void this.refreshAuth(slotId, stream.connectionId, stream.platform);
    });
    this.drainStarts();
  }

  syncSlot(slotId: string): void {
    const slot = this.opts.getSlot(slotId);
    const desiredIds = new Set((slot?.streams ?? []).map((s) => `${slotId}:${s.id}`));
    for (const key of this.sharedPlayers.keys()) {
      if (key.startsWith(`${slotId}:`) && !desiredIds.has(key)) this.sharedPlayers.delete(key);
    }
    for (const key of [...this.pendingStartTimers.keys(), ...this.startQueue.keys()]) {
      if (key.startsWith(`${slotId}:`) && !desiredIds.has(key)) {
        this.clearPendingStart(key);
      }
    }
    for (const key of [...this.views.keys()]) {
      if (key.startsWith(`${slotId}:`) && !desiredIds.has(key)) {
        this.close(key);
      }
    }
    if (!slot || !this.opts.isSlotRunning(slotId)) {
      for (const key of [...this.pendingStartTimers.keys(), ...this.startQueue.keys()]) {
        if (key.startsWith(`${slotId}:`)) this.clearPendingStart(key);
      }
      for (const key of [...this.views.keys()]) {
        if (key.startsWith(`${slotId}:`)) this.close(key);
      }
      return;
    }

    for (const stream of slot.streams ?? []) {
      const key = `${slotId}:${stream.id}`;
      if (this.crashPaused.has(key)) {
        this.clearPendingStart(key);
        continue;
      }
      if (!stream.enabled || this.views.has(key)) {
        this.clearPendingStart(key);
        void this.syncOneStream(slotId, stream);
        continue;
      }
      if (this.pendingStartTimers.has(key)) continue;
      void this.syncOneStream(slotId, stream);
    }
  }

  // [Hub View Embedding]
  private destroyLoginView(loginKey: string): void {
    const entry = this.loginViews.get(loginKey);
    if (!entry) return;
    if (this.activeHubKey === loginKey && this.activeHubIsLogin) {
      this.activeHubKey = null;
      this.activeHubIsLogin = false;
    }
    this.loginViews.delete(loginKey);
    this.detachViewFromParents(entry.view);
    const wc = entry.view.webContents;
    if (wc && !wc.isDestroyed()) {
      wc.removeAllListeners();
      wc.stop();
      wc.close();
    }
  }

  private loginHome(platform: LoginPlatform): string {
    switch (platform) {
      case 'google':
        return 'https://myaccount.google.com/?hl=en';
      case 'twitch':
        return 'https://www.twitch.tv/login';
      case 'kick':
        return 'https://kick.com';
    }
  }

  private getOrCreateLoginView(
    slotId: string,
    platform: LoginPlatform,
    connectionId?: string,
  ): LoginViewEntry {
    const key = `${slotId}:login:${platform}:${connectionId ?? 'default'}`;
    const existing = this.loginViews.get(key);
    if (existing && !existing.view.webContents.isDestroyed()) return existing;

    const partition = this.connectionPartition(
      slotId,
      platform === 'google' ? 'google' : platform,
      connectionId,
    );
    this.opts.preparePartition(slotId, partition);
    const view = new WebContentsView({
      webPreferences: {
        partition,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
      },
    });
    view.setBackgroundColor(VIEW_BACKGROUND);
    view.setBorderRadius(5);
    const url = this.loginHome(platform);

    if (platform === 'google') {
      view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      view.webContents.on('will-navigate', (event, target) => {
        try {
          const parsed = new URL(target);
          if (
            parsed.protocol === 'https:' &&
            (parsed.hostname === 'google.com' || parsed.hostname.endsWith('.google.com'))
          )
            return;
        } catch {
          // Reject malformed navigation.
        }
        event.preventDefault();
      });
    } else {
      view.webContents.setWindowOpenHandler(({ url: target }) =>
        allowedPopup(target, url)
          ? {
              action: 'allow',
              overrideBrowserWindowOptions: {
                webPreferences: {
                  partition,
                  sandbox: true,
                  contextIsolation: true,
                  nodeIntegration: false,
                  webviewTag: false,
                },
              },
            }
          : { action: 'deny' },
      );
    }
    view.webContents.on('did-navigate', () => {
      if (platform === 'google') {
        setTimeout(() => void this.captureGoogleProfile(view.webContents), 900);
      }
      void this.refreshAuth(slotId, connectionId, platform === 'google' ? 'google' : platform).then(
        (auth) => {
          const authenticated =
            platform === 'google'
              ? auth.googleSessionDetected
              : platform === 'twitch'
                ? auth.twitch
                : auth.kick;
          if (authenticated && !view.webContents.isDestroyed()) view.setVisible(false);
        },
      );
    });
    view.webContents.on('did-finish-load', () => {
      if (platform === 'google') {
        void this.captureGoogleProfile(view.webContents);
        setTimeout(() => void this.captureGoogleProfile(view.webContents), 1200);
      }
      void this.refreshAuth(slotId, connectionId, platform === 'google' ? 'google' : platform).then(
        (auth) => {
          const authenticated =
            platform === 'google'
              ? auth.googleSessionDetected
              : platform === 'twitch'
                ? auth.twitch
                : auth.kick;
          if (authenticated && !view.webContents.isDestroyed()) view.setVisible(false);
        },
      );
    });

    const entry: LoginViewEntry = { key, slotId, platform, connectionId, view };
    this.loginViews.set(key, entry);
    void view.webContents.loadURL(url).catch(() => {});
    return entry;
  }

  private async captureGoogleProfile(wc: WebContents): Promise<void> {
    if (wc.isDestroyed()) return;
    try {
      const profile = (await wc.executeJavaScript(
        `(() => {
          const emailRe = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}/;
          const emailNode = document.querySelector('[data-email]');
          const attr = emailNode?.getAttribute('data-email');
          let email = attr && emailRe.test(attr) ? attr.match(emailRe)?.[0] : '';
          const labeled = document.querySelector('[aria-label*="@"]');
          const labelMatch = labeled?.getAttribute('aria-label')?.match(emailRe);
          if (!email && labelMatch) email = labelMatch[0];
          const textMatch = document.body?.innerText?.match(emailRe);
          if (!email && textMatch) email = textMatch[0];
          const avatar = Array.from(document.images).find((img) => /googleusercontent\\.com/i.test(img.src));
          const nameNode = document.querySelector(
            '[data-name], [data-display-name], [aria-label^="Google Account"], h1',
          );
          const titleName = document.querySelector('meta[property="og:title"]')?.getAttribute('content');
          return {
            email: email || null,
            name:
              nameNode?.getAttribute('data-name') ||
              nameNode?.getAttribute('data-display-name') ||
              nameNode?.textContent?.trim() ||
              titleName ||
              null,
            avatarUrl: avatar?.src || null,
          };
        })()`,
        true,
      )) as { email?: string | null; name?: string | null; avatarUrl?: string | null } | null;
      if (!profile) return;
      const nextProfile = {
        email:
          typeof profile.email === 'string' && profile.email.includes('@')
            ? maskGoogleEmail(profile.email)
            : undefined,
        name: typeof profile.name === 'string' ? profile.name.trim() || undefined : undefined,
        avatarUrl:
          typeof profile.avatarUrl === 'string' && /^https:\/\/[^\s]+$/i.test(profile.avatarUrl)
            ? profile.avatarUrl
            : undefined,
      };
      const previous = this.googleProfileCache.get(GLOBAL_GOOGLE_PARTITION);
      if (
        previous?.email === nextProfile.email &&
        previous?.name === nextProfile.name &&
        previous?.avatarUrl === nextProfile.avatarUrl
      ) {
        return;
      }
      this.googleProfileCache.set(GLOBAL_GOOGLE_PARTITION, nextProfile);
      let changed = false;
      for (const [cachedSlotId, cached] of this.authCache) {
        if (cached.googleSessionDetected) {
          this.authCache.set(cachedSlotId, {
            ...cached,
            googleUser: nextProfile.email,
            googleName: nextProfile.name,
            googleAvatarUrl: nextProfile.avatarUrl,
          });
          changed = true;
        }
      }
      if (changed) this.opts.onChange();
    } catch {
      // Ignore transient errors during navigation.
    }
  }

  private cleanupActiveHubEntry(): void {
    if (!this.activeHubKey) return;
    if (this.activeHubIsLogin) {
      const prevLogin = this.loginViews.get(this.activeHubKey);
      if (prevLogin) void this.refreshAuth(prevLogin.slotId);
      this.destroyLoginView(this.activeHubKey);
    } else {
      const prevStream = this.views.get(this.activeHubKey);
      this.activeHubKey = null;
      if (prevStream && !prevStream.view.webContents.isDestroyed()) {
        this.attachToHiddenHost(prevStream);
      }
    }
    this.activeHubKey = null;
    this.activeHubIsLogin = false;
    this.activeHubBoundsKey = '';
  }

  clearHubView(): void {
    this.cleanupActiveHubEntry();
    this.hubWin = null;
  }

  setHubView(
    hubWin: BrowserWindow | null,
    slotId: string | null,
    selection: StreamHubSelection | null,
    rect: HubRect | null,
  ): void {
    if (
      !hubWin ||
      hubWin.isDestroyed() ||
      !slotId ||
      !selection ||
      !rect ||
      rect.width < 2 ||
      rect.height < 2
    ) {
      this.clearHubView();
      return;
    }

    const nextKey =
      selection.kind === 'login'
        ? `${slotId}:login:${selection.platform}:${selection.connectionId ?? 'default'}`
        : this.playerKey(slotId, selection.streamId);
    const nextIsLogin = selection.kind === 'login';
    const bounds = {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
    const nextBoundsKey = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`;

    if (this.hubWin === hubWin && this.activeHubKey === nextKey && this.activeHubIsLogin === nextIsLogin) {
      if (this.activeHubBoundsKey !== nextBoundsKey) {
        const view = nextIsLogin ? this.loginViews.get(nextKey)?.view : this.views.get(nextKey)?.view;
        const wc = view?.webContents;
        if (view && wc && !wc.isDestroyed()) {
          this.activeHubBoundsKey = nextBoundsKey;
          view.setBounds(bounds);
        }
      }
      return;
    }

    if (this.activeHubKey) {
      this.cleanupActiveHubEntry();
    }

    this.hubWin = hubWin;
    this.activeHubKey = nextKey;
    this.activeHubIsLogin = nextIsLogin;
    this.activeHubBoundsKey = nextBoundsKey;

    if (selection.kind === 'login') {
      const loginEntry = this.getOrCreateLoginView(slotId, selection.platform, selection.connectionId);
      this.detachViewFromParents(loginEntry.view);
      hubWin.contentView.addChildView(loginEntry.view);
      loginEntry.view.setBounds(bounds);
      loginEntry.view.setVisible(true);
      return;
    }

    const streamEntry = this.views.get(nextKey);
    const streamWc = streamEntry?.view.webContents;
    if (!streamEntry || !streamWc || streamWc.isDestroyed()) {
      this.activeHubKey = null;
      this.activeHubBoundsKey = '';
      return;
    }
    this.detachViewFromParents(streamEntry.view);
    hubWin.contentView.addChildView(streamEntry.view);
    streamEntry.view.setBounds(bounds);
    streamEntry.view.setVisible(true);
    this.syncStreamHiddenCss(streamEntry);
  }

  controlHubView(slotId: string, selection: StreamHubSelection, action: 'back' | 'reload' | 'home'): void {
    const key =
      selection.kind === 'login'
        ? `${slotId}:login:${selection.platform}:${selection.connectionId ?? 'default'}`
        : this.playerKey(slotId, selection.streamId);
    const streamEntry = selection.kind === 'stream' ? this.views.get(key) : undefined;
    const view = selection.kind === 'login' ? this.loginViews.get(key)?.view : streamEntry?.view;
    const wc = view?.webContents;
    if (!view || !wc || wc.isDestroyed()) return;
    if (action === 'back') {
      if (wc.canGoBack()) wc.goBack();
      return;
    }
    if (action === 'reload') {
      wc.reload();
      return;
    }
    const platform = selection.kind === 'login' ? selection.platform : (streamEntry?.platform ?? 'twitch');
    void wc
      .loadURL(platform === 'twitch' ? 'https://www.twitch.tv' : this.loginHome(platform))
      .catch(() => {});
  }
}
