import path from 'node:path';
import {
  BaseWindow,
  type BrowserWindow,
  type NativeImage,
  session,
  type WebContents,
  WebContentsView,
} from 'electron';
import {
  DEFAULT_STREAM_FLAGS,
  normalizeStreamFlags,
  type StreamOptimizationFlags,
} from '../../shared/streamFlags';
import type {
  BonusKind,
  ConnectionAuthStatus,
  ConnectionPointsStatus,
  GameBonusStatus,
  LoginPlatform,
  OfficialStreamChannel,
  PlaybackState,
  Settings,
  Slot,
  SlotStream,
  SlotStreamStatus,
  StreamConnection,
  StreamHubControlAction,
  StreamHubSelection,
  StreamItemStatus,
  StreamPlatform,
} from '../../shared/types';
import { normalizeStreamUrl } from '../storage/store';
import {
  type ChannelReward,
  classifyBonusReward,
  closeKickChestIfBlocking,
  pickBestRewardForBonus,
  readChannelBalance,
  readChannelRewards,
  redeemChannelReward,
  USER_INTERACTION_GRACE_MS,
} from './autoBonus';
import { allowedPopup, platformForHost, streamOrigin } from './origins';
import { KICK_COLLAPSE_CHAT_SCRIPT, KICK_ECO_CSS, KICK_RESTORE_CHAT_SCRIPT } from './streamCssKick';
import { TWITCH_COLLAPSE_CHAT_SCRIPT, TWITCH_ECO_CSS, TWITCH_RESTORE_CHAT_SCRIPT } from './streamCssTwitch';

const VIEW_BACKGROUND = '#0A0A0A';
const GLOBAL_GOOGLE_PARTITION = 'persist:midgard-google';

// Blocks only non-essential visual assets (emotes, badges, avatars, thumbnails) in live views.
// Never blocks video segments, auth, APIs, WebSockets, or presence/points telemetry.
const STREAM_BLOCKED_RESOURCE_PATTERNS = [
  'static-cdn.jtvnw.net/emoticons/',
  'static-cdn.jtvnw.net/badges/',
  'cdn.7tv.app/',
  '7tv.io/v3/emote',
  'cdn.betterttv.net/',
  'cdn.frankerfacez.com/',
  'static-cdn.jtvnw.net/jtv_user_pictures/',
  'static-cdn.jtvnw.net/user-default-pictures',
  'static-cdn.jtvnw.net/previews-ttv/',
  'static-cdn.jtvnw.net/cf_vods/',
  'vod-secure.twitch.tv/',
  'clips-media-assets2.twitch.tv/',
  'files.kick.com/images/user/',
  'files.kick.com/images/subcategories/',
  'images.kick.com/video_thumbnails/',
];

const STREAM_SAFE_RESOURCE_TYPES = new Set([
  'mainFrame',
  'subFrame',
  'script',
  'xhr',
  'websocket',
  'media',
  'ping',
  'cspReport',
]);

export interface StreamManagerOptions {
  hostWin: BrowserWindow;
  getSlot: (id: string) => Slot | null;
  getConnections?: () => StreamConnection[];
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
  connectionId?: string;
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
const CHANNEL_CACHE_MAX = 256;
const BONUS_TTL_MS = 90_000;

const AVATAR_TTL_MS = 6 * 60 * 60_000;
const AVATAR_FAIL_TTL_MS = 5 * 60_000;

function cacheChannel<T>(cache: Map<string, T>, key: string, value: T): void {
  cache.delete(key);
  if (cache.size >= CHANNEL_CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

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

type KickChannel = { status: ChannelLiveState; avatar: string | null; viewers?: number };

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
  private authBatch = 0;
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
    string,
    { key: string; status: ChannelLiveState; url: string | null; at: number }
  >();
  private readonly liveResolveInflight = new Map<
    string,
    { key: string; promise: Promise<{ status: ChannelLiveState; url: string | null }> }
  >();
  private readonly avatarCache = new Map<string, { url: string | null; at: number }>();
  private readonly avatarInflight = new Map<string, Promise<void>>();
  private readonly kickChannelInflight = new Map<string, Promise<KickChannel>>();
  private readonly directLiveCache = new Map<
    string,
    { status: ChannelLiveState; checkedAt: number; failures: number; nextCheckAt: number }
  >();
  private readonly directLiveInflight = new Map<string, Promise<ChannelLiveState>>();
  private readonly directViewerCache = new Map<string, number>();
  private readonly unmutedStreams = new Set<string>();
  private officialStreams: { twitch: OfficialStreamChannel[]; kick: OfficialStreamChannel[] } = {
    twitch: [],
    kick: [],
  };
  private readonly bonusSources = new Map<
    string,
    { occupied: number; accounts: Map<number, GameBonusStatus> }
  >();
  private gameBonus: GameBonusStatus = {
    active: { xp: null, capture: null, shiny: null },
    updatedAt: 0,
  };
  private readonly connectionPoints = new Map<string, ConnectionPointsStatus>();
  private readonly rewardsCache = new Map<string, { rewards: ChannelReward[]; at: number }>();
  private readonly lastRedeemAttempt = new Map<BonusKind, number>();
  private readonly lastViewInteractionAt = new Map<string, number>();
  private chestCheckTimer: ReturnType<typeof setInterval> | null = null;
  private pointsCheckTimer: ReturnType<typeof setInterval> | null = null;
  private initialPointsTimer: ReturnType<typeof setTimeout> | null = null;
  private redeemRunning = false;
  private pointsCycleRunning = false;
  private connectionsVisible = false;
  private connectionsSlotId: string | null = null;
  private checkTimer: ReturnType<typeof setInterval> | null = null;
  private jitterCheckTimer: ReturnType<typeof setTimeout> | null = null;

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
    connectionId?: string,
  ): Promise<string | undefined> {
    const isKickView = (wc?: Electron.WebContents) =>
      wc && !wc.isDestroyed() && streamOrigin(wc.getURL()) === 'kick';
    let wc = this.loginViews.get(`${slotId}:login:kick:${connectionId ?? 'default'}`)?.view.webContents;
    if (!isKickView(wc)) {
      wc = undefined;
      for (const entry of this.views.values()) {
        const matchesOwner = connectionId ? entry.connectionId === connectionId : entry.slotId === slotId;
        if (matchesOwner && entry.platform === 'kick' && isKickView(entry.view.webContents)) {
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

  private ensureCookieWatcher(
    slotId: string,
    partition: string,
    connectionId?: string,
    platform?: StreamPlatform | 'google',
  ): void {
    if (this.cookieWatchers.has(partition)) return;
    const { cookies } = session.fromPartition(partition);
    const onChange = (_event: Electron.Event, cookie: Electron.Cookie) => {
      const cookiePlatform = platformForHost(cookie.domain ?? '');
      const domain = (cookie.domain ?? '').toLowerCase().replace(/^\./, '');
      const isGoogle = domain === 'google.com' || domain.endsWith('.google.com');
      if (!cookiePlatform && !isGoogle) return;
      const isTwitch = cookiePlatform === 'twitch';
      const isKick = cookiePlatform === 'kick';
      const isAuthCookie =
        (isTwitch &&
          (cookie.name === 'auth-token' ||
            cookie.name === 'twilight-user' ||
            cookie.name === 'login' ||
            cookie.name === 'name')) ||
        (isKick && (cookie.name === 'session_token' || cookie.name.startsWith('remember_web'))) ||
        (isGoogle && GOOGLE_AUTH_COOKIE_NAMES.has(cookie.name));
      if (!isAuthCookie) return;

      this.authGen.set(partition, Symbol());
      this.authInflight.delete(partition);
      const prev = this.authCache.get(partition);
      if (prev) {
        this.authCache.set(partition, {
          ...prev,
          ...(isTwitch ? { twitchUser: undefined } : {}),
          ...(isKick ? { kickUser: undefined, kickToken: undefined } : {}),
        });
      }
      const existingTimer = this.cookieRefreshTimers.get(partition);
      if (existingTimer) clearTimeout(existingTimer);
      this.cookieRefreshTimers.set(
        partition,
        setTimeout(() => {
          this.cookieRefreshTimers.delete(partition);
          void this.refreshAuth(
            slotId,
            connectionId,
            platform ?? (partition === GLOBAL_GOOGLE_PARTITION ? 'google' : undefined),
          );
        }, 400),
      );
    };
    cookies.on('changed', onChange);
    this.cookieWatchers.set(partition, () => cookies.removeListener('changed', onChange));
  }

  async refreshAuth(
    slotId: string,
    connectionId?: string,
    platform?: StreamPlatform | 'google',
  ): Promise<AuthInfo> {
    const partition = this.connectionPartition(slotId, platform, connectionId);
    const authKey = partition;
    const existing = this.authInflight.get(authKey);
    if (existing) return existing;

    this.ensureCookieWatcher(slotId, partition, connectionId, platform);
    if (partition !== GLOBAL_GOOGLE_PARTITION) {
      this.ensureCookieWatcher(slotId, GLOBAL_GOOGLE_PARTITION, undefined, 'google');
    }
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
      const empty: AuthInfo = { twitch: false, kick: false, googleSessionDetected: false };
      if (!cookies || this.authGen.get(authKey) !== gen) {
        return this.authCache.get(authKey) ?? empty;
      }
      const [twitchCookies, kickCookies, googleCookies] = cookies;
      const twitch = twitchCookies.some((cookie) => cookie.name === 'auth-token' && Boolean(cookie.value));
      const kickToken = kickCookies.find(
        (cookie) => cookie.name === 'session_token' && Boolean(cookie.value),
      )?.value;
      const kick =
        Boolean(kickToken) ||
        kickCookies.some((cookie) => cookie.name.startsWith('remember_web') && Boolean(cookie.value));
      const prev = this.authCache.get(authKey);
      const twitchUser = twitch ? (this.extractTwitchUser(twitchCookies) ?? prev?.twitchUser) : undefined;
      const canReuseKickUser = Boolean(
        kick && prev?.kickUser && prev.kickToken && prev.kickToken === kickToken,
      );
      const kickUser = kick
        ? canReuseKickUser
          ? prev?.kickUser
          : await withAuthDeadline(this.resolveKickUser(slotId, authSes, kickCookies, connectionId), 6500)
        : undefined;

      const googleSessionDetected = googleCookies.some(
        (cookie) => GOOGLE_AUTH_COOKIE_NAMES.has(cookie.name) && Boolean(cookie.value),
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
        return this.authCache.get(authKey) ?? next;
      }
      this.authCache.set(authKey, next);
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
    this.clearAuthPartition(this.opts.partitionOf(slotId));
  }

  private clearAuthPartition(partition: string): void {
    this.cookieWatchers.get(partition)?.();
    this.cookieWatchers.delete(partition);
    this.authGen.delete(partition);
    this.authInflight.delete(partition);
    this.authCache.delete(partition);
    const timer = this.cookieRefreshTimers.get(partition);
    if (timer) clearTimeout(timer);
    this.cookieRefreshTimers.delete(partition);
  }

  private connectionPlayerTargets(connection: StreamConnection): Array<{ key: string; fixedUrl?: string }> {
    const watchMode = connection.watchMode ?? 'global';
    const active = connection.activeChannels ?? [];
    if (watchMode === 'fixed' && active.length > 0) {
      return active.map((ch) => ({ key: `conn:${connection.id}::${ch}`, fixedUrl: ch }));
    }
    return [{ key: `conn:${connection.id}` }];
  }

  private resolveConnectionHubKey(connectionId: string, channel?: string): string {
    if (channel) {
      const normalized = channel.trim();
      for (const entry of this.views.values()) {
        if (entry.key === `conn:${connectionId}::${normalized}` || entry.targetUrl === normalized) {
          if (entry.key.startsWith(`conn:${connectionId}`)) return entry.key;
        }
      }
    }
    const baseKey = `conn:${connectionId}`;
    if (this.views.has(baseKey)) return baseKey;
    for (const key of this.views.keys()) {
      if (key.startsWith(`${baseKey}::`)) return key;
    }
    return baseKey;
  }

  removeConnection(connectionId: string): string {
    const partition = this.connectionPartition('', undefined, connectionId);
    const prefix = `conn:${connectionId}`;
    for (const key of [...this.views.keys()]) {
      if (key === prefix || key.startsWith(`${prefix}::`)) {
        this.close(key);
        this.unmutedStreams.delete(key);
      }
    }
    for (const key of [...this.pendingStartTimers.keys(), ...this.startQueue.keys()]) {
      if (key === prefix || key.startsWith(`${prefix}::`)) {
        this.clearPendingStart(key);
      }
    }
    this.resetCrashState('conn', connectionId);
    this.connectionPoints.delete(connectionId);
    for (const key of this.rewardsCache.keys()) {
      if (key.startsWith(`${connectionId}:`)) this.rewardsCache.delete(key);
    }
    for (const [key, entry] of this.views) {
      if (entry.connectionId === connectionId) this.close(key);
    }
    for (const [key, entry] of this.loginViews) {
      if (entry.connectionId === connectionId) this.destroyLoginView(key);
    }
    this.clearAuthPartition(partition);
    this.destroyHiddenHostIfIdle();
    this.ensureCheckTimer();
    return partition;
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

  private destroyHiddenHostIfIdle(): void {
    if (this.views.size === 0 && this.pendingStartTimers.size === 0 && this.startQueue.size === 0) {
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
        const data = (await res.json()) as {
          livestream?: { viewer_count?: number } | null;
          user?: { profile_pic?: string };
        };
        const url = data?.user?.profile_pic;
        const viewers =
          data?.livestream && typeof data.livestream.viewer_count === 'number'
            ? data.livestream.viewer_count
            : undefined;
        return {
          status: data?.livestream ? 'live' : 'offline',
          avatar: typeof url === 'string' && url.startsWith('https://') ? url : null,
          viewers,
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

  setConnectionsContext(visible: boolean, slotId?: string | null): void {
    const nextVisible = Boolean(visible);
    const nextSlotId = slotId === undefined ? this.connectionsSlotId : slotId;
    if (this.connectionsVisible === nextVisible && this.connectionsSlotId === nextSlotId) return;
    this.connectionsVisible = nextVisible;
    this.connectionsSlotId = nextSlotId;
    if (!nextVisible) this.avatarInflight.clear();
    for (const entry of this.views.values()) {
      this.syncStreamRuntimeFlags(entry);
      this.syncStreamHiddenCss(entry);
    }
    this.opts.onChange();
  }

  refreshConnectionsAuth(connections: StreamConnection[]): void {
    const batch = ++this.authBatch;
    let index = 0;
    const worker = async () => {
      while (batch === this.authBatch && index < connections.length) {
        const connection = connections[index++];
        if (!connection) return;
        if (this.opts.getConnections && !this.opts.getConnections().some((c) => c.id === connection.id))
          continue;
        await this.refreshAuth('', connection.id, connection.platform).catch(() => {});
      }
    };
    const workerCount = Math.min(3, connections.length);
    for (let i = 0; i < workerCount; i += 1) void worker();
  }

  getConnectionAuthSnapshot(connections: StreamConnection[]): Record<string, ConnectionAuthStatus> {
    const out: Record<string, ConnectionAuthStatus> = {};
    for (const connection of connections) {
      const partition = this.connectionPartition('', connection.platform, connection.id);
      const auth = this.authCache.get(partition);
      const loggedIn = connection.platform === 'twitch' ? auth?.twitch : auth?.kick;
      const username = connection.platform === 'twitch' ? auth?.twitchUser : auth?.kickUser;
      out[connection.id] = {
        loggedIn: loggedIn ?? false,
        ...(username ? { username } : {}),
      };
    }
    return out;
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
        connectionId: owner?.connectionId,
      };
      if (!stream.enabled) return { ...common, state: 'off' };
      if (!this.opts.isSlotRunning(slot.id)) return { ...common, state: 'waiting-account' };
      if (alive && entry) {
        return {
          ...common,
          hasView: true,
          audioMuted: !this.unmutedStreams.has(entry.key),
          videoHeight: entry.videoHeight,
          state: entry.failed ? 'no-channel' : entry.loading ? 'loading' : (entry.playback ?? 'buffering'),
        };
      }
      if (this.crashPaused.has(key)) return { ...common, state: 'crash-paused' };
      if (stream.url && this.getFlags().liveOnly) {
        const directSlug = channelKey(stream.platform, stream.url);
        const directState = directSlug
          ? this.directLiveCache.get(`${stream.platform}:${directSlug}`)?.status
          : undefined;
        return {
          ...common,
          state: directState === 'offline' ? 'no-channel' : 'loading',
        };
      }
      const channels = stream.platform === 'twitch' ? settings.twitchChannels : settings.kickChannels;
      const cached = this.liveChannelCache.get(this.channelListCacheKey(stream.platform, channels));
      const hasGlobal = channels.length > 0 && cached?.status !== 'offline';
      return {
        ...common,
        state: stream.url || hasGlobal ? 'loading' : 'no-channel',
      };
    };

    for (const slot of allSlots) {
      const twitchAuth = this.authCache.get(this.connectionPartition(slot.id, 'twitch'));
      const kickAuth = this.authCache.get(this.connectionPartition(slot.id, 'kick'));
      const googleAuth = this.authCache.get(GLOBAL_GOOGLE_PARTITION);
      out[slot.id] = {
        twitchLoggedIn: twitchAuth?.twitch ?? false,
        twitchUser: twitchAuth?.twitchUser,
        kickLoggedIn: kickAuth?.kick ?? false,
        kickUser: kickAuth?.kickUser,
        googleSessionDetected: googleAuth?.googleSessionDetected ?? false,
        googleUser: googleAuth?.googleUser,
        googleName: googleAuth?.googleName,
        googleAvatarUrl: googleAuth?.googleAvatarUrl,
        items: (slot.streams ?? []).map((stream) => buildItem(slot, stream)),
      };
    }
    return out;
  }

  private buildConnectionItemStatus(
    connection: StreamConnection,
    key: string,
    configuredUrl: string,
    settings: Settings,
  ): StreamItemStatus {
    const entry = this.views.get(key);
    const alive = Boolean(entry && !entry.view.webContents.isDestroyed());
    const watchMode = connection.watchMode ?? 'global';
    const activeUrl = entry?.targetUrl || configuredUrl || undefined;
    const channel = this.extractChannelLabel(connection.platform, activeUrl);
    const avatarUrl =
      this.connectionsVisible && connection.enabled
        ? this.ensureAvatar(connection.platform, channel)
        : undefined;
    const common: Omit<StreamItemStatus, 'state'> = {
      id: connection.id,
      platform: connection.platform,
      url: configuredUrl,
      activeUrl,
      channel,
      avatarUrl,
      enabled: connection.enabled,
      connectionId: connection.id,
    };
    if (!connection.enabled) {
      return { ...common, state: 'off' };
    }
    if (alive && entry) {
      return {
        ...common,
        hasView: true,
        audioMuted: !this.unmutedStreams.has(entry.key),
        videoHeight: entry.videoHeight,
        state: entry.failed ? 'no-channel' : entry.loading ? 'loading' : (entry.playback ?? 'buffering'),
      };
    }
    if (this.crashPaused.has(key)) {
      return { ...common, state: 'crash-paused' };
    }
    if (watchMode === 'fixed') {
      if (!configuredUrl) {
        return { ...common, state: 'no-channel' };
      }
      const directSlug = channelKey(connection.platform, configuredUrl);
      const directState =
        directSlug && this.getFlags().liveOnly
          ? this.directLiveCache.get(`${connection.platform}:${directSlug}`)?.status
          : undefined;
      return { ...common, state: directState === 'offline' ? 'no-channel' : 'loading' };
    }
    const officialList = this.officialStreams[connection.platform];
    if (watchMode === 'global' && officialList.length > 0) {
      const hasLiveOfficial = officialList.some((c) => c.live && c.pointsActive);
      return { ...common, state: hasLiveOfficial ? 'loading' : 'no-channel' };
    }
    const list =
      watchMode === 'list'
        ? (connection.channels ?? [])
        : connection.platform === 'twitch'
          ? settings.twitchChannels
          : settings.kickChannels;
    const cached = this.liveChannelCache.get(this.channelListCacheKey(connection.platform, list));
    const hasLiveCandidate = list.length > 0 && cached?.status !== 'offline';
    return { ...common, state: hasLiveCandidate ? 'loading' : 'no-channel' };
  }

  getConnectionChannelStatusSnapshot(
    connections: StreamConnection[],
  ): Record<string, Record<string, StreamItemStatus>> {
    const settings = this.opts.getSettings();
    const out: Record<string, Record<string, StreamItemStatus>> = {};
    for (const connection of connections) {
      const watchMode = connection.watchMode ?? 'global';
      const saved = connection.channels ?? [];
      const active = watchMode === 'fixed' ? (connection.activeChannels ?? []) : [];
      const allChannels = [...new Set([...active, ...saved])];
      if (allChannels.length === 0) continue;
      const officialList = this.officialStreams[connection.platform];
      const map: Record<string, StreamItemStatus> = {};
      for (const ch of allChannels) {
        const slug = channelKey(connection.platform, ch);
        if (this.connectionsVisible && slug) {
          void this.probeDirectChannelLive(connection.platform, ch);
        }
        const cacheKey = slug ? `${connection.platform}:${slug}` : '';
        const cachedDirect = cacheKey ? this.directLiveCache.get(cacheKey)?.status : undefined;
        const officialMatch = slug ? officialList.find((o) => o.slug.toLowerCase() === slug) : undefined;
        const live =
          officialMatch?.live ??
          (cachedDirect === 'live' ? true : cachedDirect === 'offline' ? false : undefined);
        const viewers =
          (cacheKey ? this.directViewerCache.get(cacheKey) : undefined) ?? officialMatch?.viewers;
        const isActive =
          connection.enabled &&
          watchMode === 'fixed' &&
          (active.length > 0 ? active.includes(ch) : saved[0] === ch);
        if (isActive) {
          const key = active.length > 0 ? `conn:${connection.id}::${ch}` : `conn:${connection.id}`;
          const status = this.buildConnectionItemStatus(connection, key, ch, settings);
          map[ch] = {
            ...status,
            live: status.state === 'watching' ? true : live,
            viewers,
          };
        } else {
          map[ch] = {
            id: connection.id,
            platform: connection.platform,
            url: ch,
            channel: this.extractChannelLabel(connection.platform, ch),
            enabled: false,
            state: 'off',
            connectionId: connection.id,
            live,
            viewers,
          };
        }
      }
      out[connection.id] = map;
    }
    return out;
  }

  getConnectionStatusSnapshot(connections: StreamConnection[]): Record<string, StreamItemStatus> {
    const settings = this.opts.getSettings();
    const out: Record<string, StreamItemStatus> = {};
    for (const connection of connections) {
      const watchMode = connection.watchMode ?? 'global';
      const active = watchMode === 'fixed' ? (connection.activeChannels ?? []) : [];
      if (active.length > 0) {
        const statuses = active.map((ch) =>
          this.buildConnectionItemStatus(connection, `conn:${connection.id}::${ch}`, ch, settings),
        );
        const preferred =
          statuses.find((s) => s.state === 'watching') ??
          statuses.find((s) => s.state === 'loading' || s.state === 'buffering') ??
          statuses[0];
        if (preferred) out[connection.id] = preferred;
        continue;
      }
      const key = `conn:${connection.id}`;
      const configuredUrl =
        watchMode === 'fixed' || watchMode === 'list' ? (connection.channels?.[0] ?? '') : '';
      out[connection.id] = this.buildConnectionItemStatus(connection, key, configuredUrl, settings);
    }
    return out;
  }

  getOfficialStreams(): { twitch: OfficialStreamChannel[]; kick: OfficialStreamChannel[] } {
    return {
      twitch: [...this.officialStreams.twitch],
      kick: [...this.officialStreams.kick],
    };
  }

  getGameBonus(): GameBonusStatus {
    return {
      active: { ...this.gameBonus.active },
      updatedAt: this.gameBonus.updatedAt,
      outland: this.gameBonus.outland,
    };
  }

  getConnectionPointsSnapshot(): Record<string, ConnectionPointsStatus> {
    const out: Record<string, ConnectionPointsStatus> = {};
    for (const [id, status] of this.connectionPoints) {
      out[id] = { ...status };
    }
    return out;
  }

  clearGameBonus(slotId: string): void {
    if (this.bonusSources.delete(slotId)) this.mergeGameBonuses(false);
  }

  private mergeGameBonuses(allowRedeem: boolean): void {
    const next: GameBonusStatus = {
      active: { xp: null, capture: null, shiny: null },
      updatedAt: 0,
      outland: false,
    };
    const now = Date.now();
    let complete = true;
    for (const { accounts, occupied } of this.bonusSources.values()) {
      let fresh = 0;
      for (const source of accounts.values()) {
        if (now - source.updatedAt > BONUS_TTL_MS) continue;
        fresh++;
        next.updatedAt = next.updatedAt ? Math.min(next.updatedAt, source.updatedAt) : source.updatedAt;
        next.outland ||= source.outland;
        for (const kind of ['xp', 'capture', 'shiny'] as const) {
          const until = source.active[kind];
          if (until && until > now && until > (next.active[kind] ?? 0)) next.active[kind] = until;
        }
      }
      if (fresh !== occupied) complete = false;
    }
    if (!complete) next.updatedAt = 0;
    const changed =
      Boolean(this.gameBonus.updatedAt) !== Boolean(next.updatedAt) ||
      next.active.xp !== this.gameBonus.active.xp ||
      next.active.capture !== this.gameBonus.active.capture ||
      next.active.shiny !== this.gameBonus.active.shiny ||
      next.outland !== this.gameBonus.outland;
    this.gameBonus = next;
    if (changed) {
      this.opts.onChange();
      if (allowRedeem && next.updatedAt) void this.maybeAutoRedeemBonuses();
    }
  }

  updateGameBonus(raw: unknown, slotId = ''): void {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const payload = raw as {
      active?: Record<string, unknown>;
      outland?: unknown;
      account?: number;
      occupied?: number;
    };
    const { account = 0, occupied = 1 } = payload;
    if (
      !Number.isInteger(account) ||
      account < 0 ||
      account > 4 ||
      !Number.isInteger(occupied) ||
      occupied < 1 ||
      occupied > 4
    )
      return;
    const rawActive = payload.active;
    if (!rawActive || typeof rawActive !== 'object' || typeof payload.outland !== 'boolean') return;
    if (
      ![rawActive.xp, rawActive.capture, rawActive.shiny].every(
        (v) => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0),
      )
    )
      return;
    const parseTs = (v: unknown): number | null =>
      typeof v === 'number' && Number.isFinite(v) && v > Date.now() ? v : null;
    const next: GameBonusStatus = {
      active: {
        xp: parseTs(rawActive.xp),
        capture: parseTs(rawActive.capture),
        shiny: parseTs(rawActive.shiny),
      },
      updatedAt: Date.now(),
      outland: payload.outland === true,
    };
    const previous = this.bonusSources.get(slotId);
    const accounts = previous?.occupied === occupied ? previous.accounts : new Map<number, GameBonusStatus>();
    this.bonusSources.set(slotId, { occupied, accounts });
    accounts.set(account, next);
    this.mergeGameBonuses(true);
  }

  updateOfficialStreams(raw: unknown): void {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const payload = raw as { twitch?: unknown; kick?: unknown };
    const cleanList = (items: unknown, platform: StreamPlatform): OfficialStreamChannel[] | null => {
      if (!Array.isArray(items)) return null;
      const seen = new Set<string>();
      const out: OfficialStreamChannel[] = [];
      for (const item of items.slice(0, 64)) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const slug = String(rec.slug ?? '').trim();
        if (!slug || !/^[\w-]+$/.test(slug)) continue;
        const key = slug.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          platform,
          slug,
          name:
            String(rec.name || slug)
              .trim()
              .slice(0, 64) || slug,
          live: rec.live === true,
          pointsActive: rec.pointsActive === true,
          viewers:
            typeof rec.viewers === 'number' && Number.isFinite(rec.viewers) && rec.viewers >= 0
              ? Math.round(rec.viewers)
              : undefined,
        });
      }
      out.sort(
        (a, b) =>
          Number(b.live) - Number(a.live) ||
          Number(b.pointsActive) - Number(a.pointsActive) ||
          (b.viewers ?? 0) - (a.viewers ?? 0),
      );
      return out;
    };

    const nextTwitch = cleanList(payload.twitch, 'twitch');
    const nextKick = cleanList(payload.kick, 'kick');
    let changed = false;
    if (nextTwitch && JSON.stringify(nextTwitch) !== JSON.stringify(this.officialStreams.twitch)) {
      this.officialStreams.twitch = nextTwitch;
      changed = true;
    }
    if (nextKick && JSON.stringify(nextKick) !== JSON.stringify(this.officialStreams.kick)) {
      this.officialStreams.kick = nextKick;
      changed = true;
    }
    if (!changed) return;
    this.opts.onChange();
    this.syncConnections();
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

  private getFlags(): StreamOptimizationFlags {
    return normalizeStreamFlags(this.opts.getSettings()?.streamFlags, DEFAULT_STREAM_FLAGS);
  }

  private isDisplayedInHub(entry: StreamViewEntry): boolean {
    return this.activeHubKey === entry.key && !this.activeHubIsLogin && this.isHubVisible();
  }

  getPids(): number[] {
    const pids = new Set<number>();
    for (const entry of this.views.values()) {
      const wc = entry.view.webContents;
      if (!wc || wc.isDestroyed() || typeof wc.getOSProcessId !== 'function') continue;
      const pid = wc.getOSProcessId();
      if (pid > 0) pids.add(pid);
    }
    return [...pids];
  }

  syncFlags(): void {
    for (const entry of this.views.values()) {
      this.syncStreamRuntimeFlags(entry);
      this.syncStreamHiddenCss(entry);
    }
    this.ensureCheckTimer();
    this.syncAll();
  }

  shouldBlockRequest(webContentsId: number, resourceType: string, lowerUrl: string): boolean {
    const entry = this.viewByWcId.get(webContentsId);
    if (!entry || !this.getFlags().blockResources) return false;
    if (this.isDisplayedInHub(entry)) return false;
    if (resourceType === 'font') return true;
    if (STREAM_SAFE_RESOURCE_TYPES.has(resourceType)) return false;
    return STREAM_BLOCKED_RESOURCE_PATTERNS.some((pattern) => lowerUrl.includes(pattern));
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
      const lowerSlug = slug.toLowerCase();
      const { status, avatar, viewers } = await this.fetchKickChannel(lowerSlug);
      if (avatar) this.setAvatarCache(`kick:${lowerSlug}`, avatar);
      if (status === 'live' && typeof viewers === 'number') {
        this.directViewerCache.set(`kick:${lowerSlug}`, viewers);
      } else if (status === 'offline') {
        this.directViewerCache.delete(`kick:${lowerSlug}`);
      }
      return status;
    } catch {
      return 'unknown';
    }
  }

  private async probeDirectChannelLive(platform: StreamPlatform, url: string): Promise<ChannelLiveState> {
    const slug = channelKey(platform, url);
    if (!slug) return 'live';
    const cacheKey = `${platform}:${slug}`;
    const now = Date.now();
    const cached = this.directLiveCache.get(cacheKey);
    if (cached && now < cached.nextCheckAt) {
      return cached.status;
    }

    let inflight = this.directLiveInflight.get(cacheKey);
    if (!inflight) {
      inflight = this.isChannelLive(platform, url)
        .then((status) => {
          if (this.directLiveInflight.get(cacheKey) !== inflight) return status;
          const prevFailures = this.directLiveCache.get(cacheKey)?.failures ?? 0;
          const jitter = 0.8 + Math.random() * 0.4;
          if (status === 'unknown') {
            const failures = prevFailures + 1;
            const backoffMs = Math.round(Math.min(300_000, 15_000 * 2 ** (failures - 1)) * jitter);
            cacheChannel(this.directLiveCache, cacheKey, {
              status,
              checkedAt: Date.now(),
              failures,
              nextCheckAt: Date.now() + backoffMs,
            });
          } else {
            const ttlMs = Math.round(50_000 * jitter);
            cacheChannel(this.directLiveCache, cacheKey, {
              status,
              checkedAt: Date.now(),
              failures: 0,
              nextCheckAt: Date.now() + ttlMs,
            });
          }
          if (cached?.status !== status) this.opts.onChange();
          return status;
        })
        .finally(() => {
          if (this.directLiveInflight.get(cacheKey) === inflight) {
            this.directLiveInflight.delete(cacheKey);
          }
        });
      this.directLiveInflight.set(cacheKey, inflight);
    }

    return inflight;
  }

  private channelListCacheKey(platform: StreamPlatform, rawList: string[]): string {
    const list = [...new Set(rawList.map((entry) => normalizeStreamUrl(platform, entry)).filter(Boolean))];
    return `${platform}:${list.join('|')}`;
  }

  private async resolveChannelList(
    platform: StreamPlatform,
    rawList: string[],
    currentUrl?: string,
  ): Promise<string | null> {
    const list = [...new Set(rawList.map((entry) => normalizeStreamUrl(platform, entry)).filter(Boolean))];
    if (list.length === 0) return null;

    const fallback = currentUrl && list.includes(currentUrl) ? currentUrl : null;
    const cacheKey = this.channelListCacheKey(platform, list);
    const cached = this.liveChannelCache.get(cacheKey);
    if (cached && cached.key === cacheKey && Date.now() - cached.at < 60_000) {
      if (cached.status === 'unknown') return fallback;
      return cached.url;
    }

    let inflight = this.liveResolveInflight.get(cacheKey);
    if (!inflight || inflight.key !== cacheKey) {
      const checks = Promise.all(list.map((candidate) => this.isChannelLive(platform, candidate)));
      const promise = checks
        .then((results) => {
          const url = list[results.indexOf('live')] ?? null;
          const status: ChannelLiveState = url ? 'live' : results.includes('unknown') ? 'unknown' : 'offline';
          const latest = this.liveResolveInflight.get(cacheKey);
          if (latest?.promise === promise) {
            cacheChannel(this.liveChannelCache, cacheKey, { key: cacheKey, status, url, at: Date.now() });
            if (cached?.status !== status) this.opts.onChange();
          }
          return { status, url };
        })
        .finally(() => {
          if (this.liveResolveInflight.get(cacheKey)?.promise === promise) {
            this.liveResolveInflight.delete(cacheKey);
          }
        });
      inflight = { key: cacheKey, promise };
      this.liveResolveInflight.set(cacheKey, inflight);
    }

    const resolved = await inflight.promise;
    if (resolved.status === 'unknown') return fallback;
    return resolved.url;
  }

  private async resolveStreamUrl(stream: SlotStream, currentUrl?: string): Promise<string | null> {
    if (stream.url) {
      if (!this.getFlags().liveOnly) return stream.url;
      const state = await this.probeDirectChannelLive(stream.platform, stream.url);
      if (state === 'live') return stream.url;
      if (state === 'unknown') return currentUrl === stream.url ? stream.url : null;
      return null;
    }
    const settings = this.opts.getSettings();
    const rawList = stream.platform === 'twitch' ? settings.twitchChannels : settings.kickChannels;
    return this.resolveChannelList(stream.platform, rawList, currentUrl);
  }

  private async resolveConnectionUrl(
    connection: StreamConnection,
    currentUrl?: string,
  ): Promise<string | null> {
    const watchMode = connection.watchMode ?? 'global';
    if (watchMode === 'fixed') {
      const target = normalizeStreamUrl(connection.platform, connection.channels?.[0] ?? '');
      if (!target) return null;
      if (!this.getFlags().liveOnly) return target;
      const state = await this.probeDirectChannelLive(connection.platform, target);
      if (state === 'live') return target;
      if (state === 'unknown') return currentUrl === target ? target : null;
      return null;
    }
    if (watchMode === 'list') {
      return this.resolveChannelList(connection.platform, connection.channels ?? [], currentUrl);
    }
    const official = this.officialStreams[connection.platform];
    if (official.length > 0) {
      const eligible = official.filter((c) => c.live && c.pointsActive);
      if (eligible.length === 0) return null;
      const currentSlug = currentUrl ? channelKey(connection.platform, currentUrl) : null;
      const keep = currentSlug ? eligible.find((c) => c.slug.toLowerCase() === currentSlug) : undefined;
      const picked = keep ?? eligible[0];
      return picked ? normalizeStreamUrl(connection.platform, picked.slug) : null;
    }
    const settings = this.opts.getSettings();
    const rawList = connection.platform === 'twitch' ? settings.twitchChannels : settings.kickChannels;
    return this.resolveChannelList(connection.platform, rawList, currentUrl);
  }

  private clearCheckTimers(): void {
    if (this.checkTimer) {
      clearInterval(this.checkTimer);
      this.checkTimer = null;
    }
    if (this.jitterCheckTimer) {
      clearTimeout(this.jitterCheckTimer);
      this.jitterCheckTimer = null;
    }
    if (this.chestCheckTimer) {
      clearInterval(this.chestCheckTimer);
      this.chestCheckTimer = null;
    }
    if (this.pointsCheckTimer) {
      clearInterval(this.pointsCheckTimer);
      this.pointsCheckTimer = null;
    }
    if (this.initialPointsTimer) {
      clearTimeout(this.initialPointsTimer);
      this.initialPointsTimer = null;
    }
  }

  private ensureAuxiliaryTimers(): void {
    const hasKick = [...this.views.values()].some((v) => v.platform === 'kick');
    if (hasKick && !this.chestCheckTimer) {
      this.chestCheckTimer = setInterval(() => {
        for (const entry of this.views.values()) {
          if (entry.platform !== 'kick' || this.redeemRunning || this.isDisplayedInHub(entry)) continue;
          const wc = entry.view.webContents;
          if (!wc.isDestroyed()) {
            void closeKickChestIfBlocking(wc, this.lastViewInteractionAt.get(entry.key) ?? 0);
          }
        }
      }, 5_000);
    } else if (!hasKick && this.chestCheckTimer) {
      clearInterval(this.chestCheckTimer);
      this.chestCheckTimer = null;
    }

    if (this.views.size > 0 && !this.pointsCheckTimer) {
      this.pointsCheckTimer = setInterval(() => {
        void this.refreshConnectionPointsAndAutoRedeem();
      }, 30_000);
      if (!this.initialPointsTimer) {
        this.initialPointsTimer = setTimeout(() => {
          this.initialPointsTimer = null;
          void this.refreshConnectionPointsAndAutoRedeem();
        }, 6_000);
      }
    } else if (this.views.size === 0) {
      if (this.pointsCheckTimer) {
        clearInterval(this.pointsCheckTimer);
        this.pointsCheckTimer = null;
      }
      if (this.initialPointsTimer) {
        clearTimeout(this.initialPointsTimer);
        this.initialPointsTimer = null;
      }
    }
  }

  private async refreshConnectionPointsAndAutoRedeem(): Promise<void> {
    if (this.pointsCycleRunning) return;
    this.pointsCycleRunning = true;
    try {
      let changed = false;
      for (const entry of this.views.values()) {
        if (!entry.connectionId) continue;
        const wc = entry.view.webContents;
        if (wc.isDestroyed()) continue;
        const ch = channelKey(entry.platform, entry.targetUrl);
        if (!ch || ch !== channelKey(entry.platform, wc.getURL())) continue;
        const balance = await readChannelBalance(wc, entry.platform);
        if (
          balance === null ||
          wc.isDestroyed() ||
          this.views.get(entry.key) !== entry ||
          ch !== channelKey(entry.platform, entry.targetUrl) ||
          ch !== channelKey(entry.platform, wc.getURL())
        )
          continue;
        const prev = this.connectionPoints.get(entry.connectionId);
        if (prev?.balance !== balance || prev?.channel !== ch) {
          this.connectionPoints.set(entry.connectionId, {
            ...prev,
            balance,
            channel: ch,
            updatedAt: Date.now(),
          });
          changed = true;
        }
      }
      if (changed) this.opts.onChange();
      await this.maybeAutoRedeemBonuses();
    } finally {
      this.pointsCycleRunning = false;
    }
  }

  private async getCachedRewards(
    entry: StreamViewEntry,
    channelSlug: string,
  ): Promise<ChannelReward[] | null> {
    const cacheKey = `${entry.connectionId}:${entry.platform}:${channelSlug.toLowerCase()}`;
    const cached = this.rewardsCache.get(cacheKey);
    if (cached && Date.now() - cached.at < 3_600_000) return cached.rewards;
    const rewards = await readChannelRewards(entry.view.webContents, entry.platform, channelSlug);
    if (rewards?.length && this.views.get(entry.key) === entry) {
      for (const [key, value] of this.rewardsCache) {
        if (Date.now() - value.at >= 3_600_000) this.rewardsCache.delete(key);
      }
      cacheChannel(this.rewardsCache, cacheKey, { rewards, at: Date.now() });
    }
    return rewards;
  }

  private async maybeAutoRedeemBonuses(): Promise<void> {
    if (this.redeemRunning) return;
    this.redeemRunning = true;
    try {
      await this.redeemAvailableBonus();
    } finally {
      this.redeemRunning = false;
    }
  }

  private async redeemAvailableBonus(): Promise<void> {
    const auto = this.opts.getSettings().autoBonus;
    if (
      !auto?.enabled ||
      this.gameBonus.outland ||
      !this.gameBonus.updatedAt ||
      Date.now() - this.gameBonus.updatedAt > BONUS_TTL_MS
    )
      return;

    const now = Date.now();
    const unavailable = new Set<StreamViewEntry>();
    const kinds: BonusKind[] = ['xp', 'capture', 'shiny'];
    for (const kind of kinds) {
      if (!auto.kinds[kind]) continue;
      const activeUntil = this.gameBonus.active[kind];
      if (activeUntil !== null && activeUntil > now) continue;
      const lastAttempt = this.lastRedeemAttempt.get(kind) ?? 0;
      if (now - lastAttempt < 90_000) continue;

      for (const entry of this.views.values()) {
        if (!entry.connectionId || unavailable.has(entry)) continue;
        const wc = entry.view.webContents;
        if (wc.isDestroyed()) continue;
        const channelSlug = channelKey(entry.platform, entry.targetUrl);
        const isCurrent = () =>
          this.views.get(entry.key) === entry &&
          !wc.isDestroyed() &&
          !entry.loading &&
          !entry.failed &&
          !this.isDisplayedInHub(entry) &&
          Date.now() - (this.lastViewInteractionAt.get(entry.key) ?? -Infinity) >=
            USER_INTERACTION_GRACE_MS &&
          channelSlug === channelKey(entry.platform, entry.targetUrl) &&
          channelSlug === channelKey(entry.platform, wc.getURL());
        if (!channelSlug || !isCurrent()) continue;
        const rewards = await this.getCachedRewards(entry, channelSlug);
        if (!rewards?.length) {
          unavailable.add(entry);
          continue;
        }
        if (!isCurrent() || !rewards.some((reward) => classifyBonusReward(reward.title) === kind)) continue;
        const balance = await readChannelBalance(wc, entry.platform, true);
        const settings = this.opts.getSettings().autoBonus;
        if (
          balance === null ||
          !isCurrent() ||
          !settings?.enabled ||
          !settings.kinds[kind] ||
          this.gameBonus.outland ||
          !this.gameBonus.updatedAt ||
          Date.now() - this.gameBonus.updatedAt > BONUS_TTL_MS ||
          (this.gameBonus.active[kind] ?? 0) > Date.now()
        )
          continue;
        const reward = pickBestRewardForBonus(rewards, kind, balance, settings.minReserve);
        if (!reward) continue;
        const ptStatus = this.connectionPoints.get(entry.connectionId);

        this.lastRedeemAttempt.set(kind, Date.now());
        const res = await redeemChannelReward(
          wc,
          entry.platform,
          reward.title,
          reward.cost,
          () => {
            const current = this.opts.getSettings().autoBonus;
            return (
              isCurrent() &&
              !!current?.enabled &&
              current.kinds[kind] &&
              balance - reward.cost >= current.minReserve &&
              !this.gameBonus.outland &&
              this.gameBonus.updatedAt > 0 &&
              Date.now() - this.gameBonus.updatedAt <= BONUS_TTL_MS &&
              (this.gameBonus.active[kind] ?? 0) <= Date.now()
            );
          },
          balance,
        );
        if (!isCurrent()) return;
        this.rewardsCache.delete(`${entry.connectionId}:${entry.platform}:${channelSlug.toLowerCase()}`);
        const observed = await readChannelBalance(wc, entry.platform, true);
        if (!isCurrent()) return;
        if (res.ok && observed === balance - reward.cost) {
          this.connectionPoints.set(entry.connectionId, {
            balance: observed,
            channel: channelSlug,
            updatedAt: Date.now(),
            lastRedeemedAt: Date.now(),
            lastRedeemedKind: kind,
          });
        } else {
          this.connectionPoints.set(entry.connectionId, {
            ...ptStatus,
            balance: observed ?? balance,
            channel: channelSlug,
            updatedAt: Date.now(),
            lastError: res.reason ?? 'unconfirmed',
          });
        }
        this.opts.onChange();
        return;
      }
    }
  }

  private scheduleNextJitterCheck(): void {
    if (this.jitterCheckTimer) return;
    const delayMs = 48_000 + Math.floor(Math.random() * 24_000);
    this.jitterCheckTimer = setTimeout(() => {
      this.jitterCheckTimer = null;
      if (!this.getFlags().liveOnly) {
        this.ensureCheckTimer();
        return;
      }
      this.syncAll();
      this.ensureCheckTimer();
    }, delayMs);
  }

  ensureCheckTimer(): void {
    let hasActive = (this.opts.getConnections?.() ?? []).some((connection) => connection.enabled);
    if (!hasActive) {
      for (const id of this.opts.getRunningIds()) {
        const s = this.opts.getSlot(id);
        if (s?.streams?.some((st) => st.enabled)) {
          hasActive = true;
          break;
        }
      }
    }
    if (!hasActive) {
      this.clearCheckTimers();
      return;
    }
    if (this.getFlags().liveOnly) {
      if (this.checkTimer) {
        clearInterval(this.checkTimer);
        this.checkTimer = null;
      }
      this.scheduleNextJitterCheck();
      return;
    }
    if (this.jitterCheckTimer) {
      clearTimeout(this.jitterCheckTimer);
      this.jitterCheckTimer = null;
    }
    if (this.checkTimer) return;
    this.checkTimer = setInterval(() => {
      this.syncAll();
    }, 60_000);
  }

  syncAll(): void {
    this.syncConnections();
    for (const id of [...this.opts.getRunningIds()]) {
      this.syncSlot(id);
    }
    this.ensureCheckTimer();
    this.ensureAuxiliaryTimers();
  }

  private syncStreamRuntimeFlags(entry: StreamViewEntry): void {
    const wc = entry.view.webContents;
    if (wc.isDestroyed()) return;
    const flags = this.getFlags();
    const displayedInHub = this.isDisplayedInHub(entry);
    const shouldBeVisible = displayedInHub ? true : !flags.hideView;
    const shouldThrottle = displayedInHub ? false : flags.backgroundThrottling;
    const userUnmuted = this.unmutedStreams.has(entry.key);
    const shouldMuteWc = !userUnmuted;

    if (typeof entry.view.setVisible === 'function') {
      entry.view.setVisible(shouldBeVisible);
    }
    if (typeof wc.setBackgroundThrottling === 'function') {
      wc.setBackgroundThrottling(shouldThrottle);
    }
    if (typeof wc.setAudioMuted === 'function') {
      wc.setAudioMuted(shouldMuteWc);
    }
    if (typeof wc.send === 'function') {
      wc.send('midgard:streamFlags', { flags, userUnmuted });
    }
  }

  private syncStreamHiddenCss(entry: StreamViewEntry): void {
    const wc = entry.view.webContents;
    if (wc.isDestroyed()) return;
    const flags = this.getFlags();
    const displayedInHub = this.isDisplayedInHub(entry);
    const shouldApplyEcoCss = flags.ecoCss && !displayedInHub;
    const ecoCss = entry.platform === 'twitch' ? TWITCH_ECO_CSS : KICK_ECO_CSS;
    const collapseScript =
      entry.platform === 'twitch' ? TWITCH_COLLAPSE_CHAT_SCRIPT : KICK_COLLAPSE_CHAT_SCRIPT;
    const restoreScript = entry.platform === 'twitch' ? TWITCH_RESTORE_CHAT_SCRIPT : KICK_RESTORE_CHAT_SCRIPT;

    if (shouldApplyEcoCss) {
      if (!entry.hiddenCssKey && typeof wc.insertCSS === 'function') {
        const gen = ++entry.hiddenCssGen;
        void wc
          .insertCSS(ecoCss)
          .then((cssKey) => {
            if (wc.isDestroyed()) return;
            const stillApply = this.getFlags().ecoCss && !this.isDisplayedInHub(entry);
            if (gen === entry.hiddenCssGen && stillApply) {
              entry.hiddenCssKey = cssKey;
            } else if (typeof wc.removeInsertedCSS === 'function') {
              void wc.removeInsertedCSS(cssKey).catch(() => {});
            }
          })
          .catch(() => {});
      }
      if (typeof wc.executeJavaScript === 'function' && !this.opts.getSettings().autoBonus?.enabled) {
        void wc.executeJavaScript(collapseScript, true).catch(() => {});
      }
    } else {
      entry.hiddenCssGen++;
      if (entry.hiddenCssKey) {
        const cssKey = entry.hiddenCssKey;
        entry.hiddenCssKey = null;
        if (typeof wc.removeInsertedCSS === 'function') {
          void wc.removeInsertedCSS(cssKey).catch(() => {});
        }
      }
      if (typeof wc.executeJavaScript === 'function') {
        void wc.executeJavaScript(restoreScript, true).catch(() => {});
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
    this.syncStreamRuntimeFlags(entry);
    this.syncStreamHiddenCss(entry);
  }

  private isRaidOrForeignChannelNavigation(entry: StreamViewEntry, navigatedUrl: string): boolean {
    if (!this.getFlags().liveOnly || !navigatedUrl) return false;
    const expectedChannel = channelKey(entry.platform, entry.targetUrl);
    if (!expectedChannel) return false;
    try {
      const parsed = new URL(navigatedUrl);
      const ref = (parsed.searchParams.get('referrer') ?? '').toLowerCase();
      if (ref === 'raid' || parsed.searchParams.has('raid')) return true;
    } catch {
      return false;
    }
    const actualChannel = channelKey(entry.platform, navigatedUrl);
    return Boolean(actualChannel && actualChannel !== expectedChannel);
  }

  private handleRaidOrHostRedirect(entry: StreamViewEntry): void {
    const expectedChannel = channelKey(entry.platform, entry.targetUrl);
    if (expectedChannel) {
      this.directLiveCache.delete(`${entry.platform}:${expectedChannel}`);
    }
    for (const cacheKey of [...this.liveChannelCache.keys()]) {
      if (cacheKey.startsWith(`${entry.platform}:`)) this.liveChannelCache.delete(cacheKey);
    }
    this.close(entry.key);
    if (entry.slotId) this.syncSlot(entry.slotId);
    else this.syncConnections();
  }

  private createStreamView(
    slotId: string,
    stream: SlotStream,
    url: string,
    customKey?: string,
  ): StreamViewEntry {
    const key = customKey ?? `${slotId}:${stream.id}`;
    const partition = this.connectionPartition(slotId, stream.platform, stream.connectionId);
    this.opts.preparePartition(slotId, partition);
    const flags = this.getFlags();

    const view = new WebContentsView({
      webPreferences: {
        partition,
        preload: path.resolve(__dirname, '../preload/stream.js'),
        additionalArguments: [`--midgard-stream-flags=${JSON.stringify(flags)}`],
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        spellcheck: false,
        backgroundThrottling: flags.backgroundThrottling,
      },
    });
    view.setBackgroundColor(VIEW_BACKGROUND);
    view.setBorderRadius(11);
    const wc = view.webContents;
    wc.setBackgroundThrottling(flags.backgroundThrottling);
    wc.setAudioMuted(!this.unmutedStreams.has(key));
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('before-input-event', (_event, input) => {
      if (input.type === 'mouseDown' || input.type === 'keyDown') {
        this.lastViewInteractionAt.set(key, Date.now());
      }
    });

    const wcId = wc.id;
    const entry: StreamViewEntry = {
      key,
      wcId,
      slotId,
      streamId: stream.id,
      platform: stream.platform,
      connectionId: stream.connectionId,
      view,
      targetUrl: url,
      navigationUrl: url,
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
        event.senderFrame === wc.mainFrame && streamOrigin(event.senderFrame.url) === entry.platform;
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
    wc.on('did-navigate', (_event, navigatedUrl) => {
      if (this.views.get(key) === entry && this.isRaidOrForeignChannelNavigation(entry, navigatedUrl)) {
        this.handleRaidOrHostRedirect(entry);
        return;
      }
      void this.refreshAuth(slotId, entry.connectionId, stream.platform);
    });
    wc.on('did-navigate-in-page', (_event, navigatedUrl, isMainFrame) => {
      if (!isMainFrame || this.views.get(key) !== entry) return;
      if (this.isRaidOrForeignChannelNavigation(entry, navigatedUrl)) {
        this.handleRaidOrHostRedirect(entry);
        return;
      }
      this.syncStreamRuntimeFlags(entry);
      this.syncStreamHiddenCss(entry);
    });
    wc.on('dom-ready', () => {
      this.syncStreamRuntimeFlags(entry);
      this.syncStreamHiddenCss(entry);
      if (!entry.failed) markLoaded();
    });
    wc.on('did-finish-load', () => {
      entry.failed = false;
      this.syncStreamRuntimeFlags(entry);
      this.syncStreamHiddenCss(entry);
      markLoaded();
      void this.refreshAuth(slotId, entry.connectionId, stream.platform);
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
      if (
        (entry.slotId && this.opts.isSlotRunning(slotId)) ||
        (!entry.slotId && this.opts.getConnections?.().some((c) => c.id === entry.connectionId && c.enabled))
      ) {
        if (!this.opts.hostWin.isDestroyed()) {
          const timer = setTimeout(() => {
            this.pendingStartTimers.delete(key);
            if (this.opts.hostWin.isDestroyed()) return;
            if (entry.slotId) {
              if (this.opts.isSlotRunning(slotId)) this.syncSlot(slotId);
            } else {
              this.syncConnections();
            }
          }, delay);
          this.pendingStartTimers.set(key, timer);
        }
      }
    });

    this.views.set(key, entry);
    this.ensureAuxiliaryTimers();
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
    this.lastViewInteractionAt.delete(key);
    if (entry.connectionId && ![...this.views.values()].some((v) => v.connectionId === entry.connectionId))
      this.connectionPoints.delete(entry.connectionId);
    this.ensureAuxiliaryTimers();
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
    this.clearGameBonus(slotId);
    for (const key of [...this.unmutedStreams]) {
      if (key.startsWith(`${slotId}:`)) this.unmutedStreams.delete(key);
    }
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
    this.authBatch++;
    this.bonusSources.clear();
    this.gameBonus = { active: { xp: null, capture: null, shiny: null }, updatedAt: 0 };
    for (const key of [...this.pendingStartTimers.keys(), ...this.startQueue.keys()])
      this.clearPendingStart(key);
    for (const key of [...this.views.keys()]) this.close(key);
    for (const loginKey of [...this.loginViews.keys()]) this.destroyLoginView(loginKey);
    this.clearCheckTimers();
    this.nextStartAt = 0;
    this.rewardsCache.clear();
    this.lastViewInteractionAt.clear();
    this.connectionPoints.clear();
    this.avatarCache.clear();
    this.googleProfileCache.clear();
    this.officialStreams = { twitch: [], kick: [] };
    this.liveResolveInflight.clear();
    this.liveChannelCache.clear();
    this.directLiveInflight.clear();
    this.directLiveCache.clear();
    this.directViewerCache.clear();
    this.unmutedStreams.clear();
    this.viewByWcId.clear();
    this.syncSeq.clear();
    this.sharedPlayers.clear();
    this.crashTimestamps.clear();
    this.crashPaused.clear();
    for (const partition of [...this.cookieWatchers.keys()]) this.clearAuthPartition(partition);
    this.avatarInflight.clear();
    this.kickChannelInflight.clear();
    if (this.hiddenHost && !this.hiddenHost.isDestroyed()) {
      this.hiddenHost.destroy();
      this.hiddenHost = null;
    }
  }

  private playerKey(slotId: string, streamId: string): string {
    const key = `${slotId}:${streamId}`;
    return this.sharedPlayers.get(key) ?? key;
  }

  private async syncOneStream(slotId: string, stream: SlotStream): Promise<void> {
    const key = `${slotId}:${stream.id}`;
    const seq = ++this.syncCounter;
    this.syncSeq.set(key, seq);

    const managedByConnection = Boolean(
      stream.connectionId && this.opts.getConnections?.().some((c) => c.id === stream.connectionId),
    );
    if (
      managedByConnection ||
      !stream.enabled ||
      !this.opts.isSlotRunning(slotId) ||
      this.crashPaused.has(key)
    ) {
      this.close(key);
      return;
    }

    const requestedUrl = stream.url;
    const requestedPlatform = stream.platform;
    const requestedConnectionId = stream.connectionId;
    const existingBefore = this.views.get(this.playerKey(slotId, stream.id));
    const url = await this.resolveStreamUrl(stream, existingBefore?.targetUrl);
    if (this.syncSeq.get(key) !== seq) return;
    if (this.opts.hostWin.isDestroyed() || !url || !this.opts.isSlotRunning(slotId)) {
      this.close(key);
      return;
    }

    const latestSlot = this.opts.getSlot(slotId);
    const latestStream = latestSlot?.streams?.find((candidate) => candidate.id === stream.id);
    if (!latestSlot || !latestStream?.enabled) {
      this.close(key);
      return;
    }

    if (
      latestStream.platform !== requestedPlatform ||
      latestStream.url !== requestedUrl ||
      latestStream.connectionId !== requestedConnectionId
    ) {
      return this.syncOneStream(slotId, latestStream);
    }
    const channel = channelKey(stream.platform, url);
    if (channel) {
      const partition = this.connectionPartition(slotId, stream.platform, latestStream.connectionId);
      const candidates =
        latestSlot.streams?.filter(
          (item) =>
            item.enabled &&
            item.platform === stream.platform &&
            this.connectionPartition(slotId, item.platform, item.connectionId) === partition,
        ) ?? [];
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
      if (existing.connectionId !== latestStream.connectionId) {
        this.close(key);
        this.syncSeq.set(key, seq);
      } else {
        const shouldRetryFailed = existing.failed && Date.now() - existing.failedAt >= STREAM_FAILED_RETRY_MS;
        const navigationUrl = url;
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
    }

    this.startQueue.set(key, () => {
      const current = this.opts.getSlot(slotId)?.streams?.find((candidate) => candidate.id === stream.id);
      if (
        this.syncSeq.get(key) !== seq ||
        this.crashPaused.has(key) ||
        this.opts.hostWin.isDestroyed() ||
        !this.opts.isSlotRunning(slotId) ||
        !current?.enabled
      )
        return;
      if (
        current.url !== requestedUrl ||
        current.platform !== requestedPlatform ||
        current.connectionId !== requestedConnectionId
      ) {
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
      void this.refreshAuth(slotId, current.connectionId, current.platform);
    });
    this.drainStarts();
  }

  private async syncOneConnection(
    connection: StreamConnection,
    key = `conn:${connection.id}`,
    fixedUrlOverride?: string,
  ): Promise<void> {
    const targetKey = (item: StreamConnection) =>
      JSON.stringify([item.platform, item.watchMode ?? 'global', item.channels, item.activeChannels ?? []]);
    const requestedTarget = targetKey(connection);
    const seq = ++this.syncCounter;
    this.syncSeq.set(key, seq);

    if (!connection.enabled || this.crashPaused.has(key)) {
      this.close(key);
      return;
    }

    const existingBefore = this.views.get(key);
    const effectiveConnection =
      fixedUrlOverride !== undefined
        ? { ...connection, watchMode: 'fixed' as const, channels: [fixedUrlOverride] }
        : connection;
    const url = await this.resolveConnectionUrl(effectiveConnection, existingBefore?.targetUrl);
    if (this.syncSeq.get(key) !== seq) return;
    if (this.opts.hostWin.isDestroyed() || !url) {
      this.close(key);
      return;
    }

    const latest = this.opts.getConnections?.().find((c) => c.id === connection.id);
    if (!latest?.enabled) {
      this.close(key);
      return;
    }
    if (targetKey(latest) !== requestedTarget) {
      return this.syncOneConnection(latest, key, fixedUrlOverride);
    }

    const existing = this.views.get(key);
    if (existing && !existing.view.webContents.isDestroyed()) {
      const shouldRetryFailed = existing.failed && Date.now() - existing.failedAt >= STREAM_FAILED_RETRY_MS;
      if (existing.targetUrl !== url || existing.navigationUrl !== url || shouldRetryFailed) {
        existing.targetUrl = url;
        existing.navigationUrl = url;
        existing.playback = undefined;
        existing.videoHeight = undefined;
        existing.failed = false;
        existing.failedAt = 0;
        existing.loading = true;
        void existing.view.webContents.loadURL(url).catch(() => {});
      }
      return;
    }

    const syntheticStream: SlotStream = {
      id: connection.id,
      platform: connection.platform,
      url,
      enabled: true,
      connectionId: connection.id,
    };
    this.startQueue.set(key, () => {
      const current = this.opts.getConnections?.().find((c) => c.id === connection.id);
      if (
        this.syncSeq.get(key) !== seq ||
        this.crashPaused.has(key) ||
        this.opts.hostWin.isDestroyed() ||
        !current?.enabled
      ) {
        return;
      }
      if (targetKey(current) !== requestedTarget) {
        void this.syncOneConnection(current, key, fixedUrlOverride);
        return;
      }
      this.nextStartAt = Date.now() + STREAM_STAGGER_MS;
      this.createStreamView('', syntheticStream, url, key);
      this.opts.onLog?.(
        'start',
        current.name,
        `Live ${current.platform === 'twitch' ? 'Twitch' : 'Kick'} iniciada (${this.extractChannelLabel(current.platform, url) ?? url})`,
      );
      void this.refreshAuth('', current.id, current.platform);
    });
    this.drainStarts();
  }

  syncConnections(): void {
    const connections = this.opts.getConnections?.() ?? [];
    const desiredKeys = new Set<string>();
    for (const connection of connections) {
      for (const target of this.connectionPlayerTargets(connection)) {
        desiredKeys.add(target.key);
      }
    }
    for (const key of [...this.unmutedStreams]) {
      if (key.startsWith('conn:') && !desiredKeys.has(key)) this.unmutedStreams.delete(key);
    }
    for (const key of [...this.pendingStartTimers.keys(), ...this.startQueue.keys()]) {
      if (key.startsWith('conn:') && !desiredKeys.has(key)) this.clearPendingStart(key);
    }
    for (const key of [...this.views.keys()]) {
      if (key.startsWith('conn:') && !desiredKeys.has(key)) this.close(key);
    }
    for (const connection of connections) {
      const targets = this.connectionPlayerTargets(connection);
      if (!connection.enabled) {
        this.resetCrashState('conn', connection.id);
        for (const target of targets) this.close(target.key);
        continue;
      }
      for (const target of targets) {
        if (this.crashPaused.has(target.key)) {
          this.clearPendingStart(target.key);
          continue;
        }
        if (this.pendingStartTimers.has(target.key)) continue;
        void this.syncOneConnection(connection, target.key, target.fixedUrl);
      }
    }
  }

  syncSlot(slotId: string): void {
    const slot = this.opts.getSlot(slotId);
    const desiredIds = new Set((slot?.streams ?? []).map((s) => `${slotId}:${s.id}`));
    for (const key of this.crashTimestamps.keys()) {
      if (key.startsWith(`${slotId}:`) && !desiredIds.has(key)) {
        this.crashTimestamps.delete(key);
        this.crashPaused.delete(key);
      }
    }
    for (const key of [...this.unmutedStreams]) {
      if (key.startsWith(`${slotId}:`) && !desiredIds.has(key)) this.unmutedStreams.delete(key);
    }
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
    view.setBorderRadius(11);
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
      if (!profile || wc.isDestroyed()) return;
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
      if (prevLogin) void this.refreshAuth(prevLogin.slotId, prevLogin.connectionId, prevLogin.platform);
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
    const resolvedSlotId = slotId || (selection?.kind === 'login' && selection.connectionId ? '__hub__' : '');
    const needsSlotId =
      selection?.kind === 'stream' || (selection?.kind === 'login' && !selection.connectionId);
    if (
      !hubWin ||
      hubWin.isDestroyed() ||
      (needsSlotId && !resolvedSlotId) ||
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
        ? `${resolvedSlotId}:login:${selection.platform}:${selection.connectionId ?? 'default'}`
        : selection.kind === 'connection'
          ? this.resolveConnectionHubKey(selection.connectionId, selection.channel)
          : this.playerKey(resolvedSlotId, selection.streamId);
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
      const loginEntry = this.getOrCreateLoginView(
        resolvedSlotId,
        selection.platform,
        selection.connectionId,
      );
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
    this.syncStreamRuntimeFlags(streamEntry);
    this.syncStreamHiddenCss(streamEntry);
  }

  controlHubView(slotId: string, selection: StreamHubSelection, action: StreamHubControlAction): void {
    const resolvedSlotId = slotId || (selection.kind === 'login' && selection.connectionId ? '__hub__' : '');
    const key =
      selection.kind === 'login'
        ? `${resolvedSlotId}:login:${selection.platform}:${selection.connectionId ?? 'default'}`
        : selection.kind === 'connection'
          ? this.resolveConnectionHubKey(selection.connectionId, selection.channel)
          : this.playerKey(resolvedSlotId, selection.streamId);
    const streamEntry = selection.kind !== 'login' ? this.views.get(key) : undefined;
    const view = selection.kind === 'login' ? this.loginViews.get(key)?.view : streamEntry?.view;
    const wc = view?.webContents;
    if (!view || !wc || wc.isDestroyed()) return;
    if (action === 'toggle-audio') {
      if (!streamEntry) return;
      if (this.unmutedStreams.has(streamEntry.key)) {
        this.unmutedStreams.delete(streamEntry.key);
      } else {
        this.unmutedStreams.add(streamEntry.key);
      }
      this.syncStreamRuntimeFlags(streamEntry);
      this.opts.onChange();
      return;
    }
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
