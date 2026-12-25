import path from 'node:path';
import { BrowserWindow, WebContentsView, session, type NativeImage } from 'electron';
import type {
  Settings,
  Slot,
  SlotStream,
  SlotStreamStatus,
  StreamHubSelection,
  StreamItemStatus,
  StreamPlatform,
} from '../shared/types';
import { normalizeStreamUrl } from './store';

const VIEW_BACKGROUND = '#0A0A0A';

const STREAM_BLOCKED_DOMAINS = [
  'irc-ws.chat.twitch.tv',
  'static-cdn.jtvnw.net/emoticons',
  'static-cdn.jtvnw.net/badges',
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
  onLog?: (type: 'start' | 'stop' | 'reload' | 'crash' | 'eco' | 'memory', slotName: string, message: string) => void;
}

interface StreamViewEntry {
  key: string;
  wcId: number;
  slotId: string;
  streamId: string;
  platform: StreamPlatform;
  view: WebContentsView;
  targetUrl: string;
  loading: boolean;
  failed: boolean;
  failedAt: number;
  hiddenCssKey: string | null;
  hiddenCssGen: number;
}

interface LoginViewEntry {
  key: string;
  slotId: string;
  platform: StreamPlatform;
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
}

type ChannelLiveState = 'live' | 'offline' | 'unknown';

const STREAM_STAGGER_MS = 5_000;
const STREAM_FAILED_RETRY_MS = 60_000;
const STREAM_CRASH_BACKOFF_MS = [5_000, 15_000, 45_000];
const STREAM_CRASH_WINDOW_MS = 180_000;
const STREAM_CRASH_MAX_IN_WINDOW = 5;
const AVATAR_CACHE_MAX = 100;
const AVATAR_FAIL_TTL_MS = 5 * 60_000;

// [Stream Manager]
export class StreamManager {
  private readonly opts: StreamManagerOptions;
  private readonly views = new Map<string, StreamViewEntry>();
  private readonly viewByWcId = new Map<number, StreamViewEntry>();
  private readonly loginViews = new Map<string, LoginViewEntry>();
  private readonly pendingStartTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly crashTimestamps = new Map<string, number[]>();
  private readonly authCache = new Map<string, AuthInfo>();
  private readonly authInflight = new Map<string, Promise<AuthInfo>>();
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
  private checkTimer: ReturnType<typeof setInterval> | null = null;

  private hiddenHost: BrowserWindow | null = null;
  private hubWin: BrowserWindow | null = null;
  private activeHubKey: string | null = null;
  private activeHubIsLogin = false;
  private activeHubBoundsKey = '';

  constructor(opts: StreamManagerOptions) {
    this.opts = opts;
  }

  private getOrCreateHiddenHost(): BrowserWindow {
    if (this.hiddenHost && !this.hiddenHost.isDestroyed()) return this.hiddenHost;
    this.hiddenHost = new BrowserWindow({
      width: 480,
      height: 300,
      show: false,
      skipTaskbar: true,
      paintWhenInitiallyHidden: true,
      frame: false,
      backgroundColor: VIEW_BACKGROUND,
      icon: this.opts.getWindowIcon(),
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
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
        const parsed = JSON.parse(decodeURIComponent(twilight.value)) as { displayName?: string; login?: string };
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
    const candidateViews: Electron.WebContents[] = [];
    const loginView = this.loginViews.get(`${slotId}:login:kick`)?.view.webContents;
    if (loginView && !loginView.isDestroyed()) candidateViews.push(loginView);
    for (const entry of this.views.values()) {
      if (entry.slotId === slotId && entry.platform === 'kick' && !entry.view.webContents.isDestroyed()) {
        candidateViews.push(entry.view.webContents);
      }
    }

    for (const wc of candidateViews) {
      if (!wc.getURL().toLowerCase().includes('kick.com')) continue;
      try {
        const username = (await wc.executeJavaScript(
          `fetch('/api/v1/user', { credentials: 'include', headers: { Accept: 'application/json' } })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => (d && typeof d.username === 'string' ? d.username.trim() : ''))
            .catch(() => '')`,
          true,
        )) as string;
        if (username) return username;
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

  async refreshAuth(slotId: string): Promise<AuthInfo> {
    const existing = this.authInflight.get(slotId);
    if (existing) return existing;

    const job = (async () => {
      const ses = session.fromPartition(this.opts.partitionOf(slotId));
      const [twitchCookies, kickCookies] = await Promise.all([
        ses.cookies.get({ url: 'https://www.twitch.tv' }).catch(() => []),
        ses.cookies.get({ url: 'https://kick.com' }).catch(() => []),
      ]);
      const twitch = twitchCookies.some((c) => c.name === 'auth-token' && Boolean(c.value));
      const kick = kickCookies.some(
        (c) => (c.name === 'session_token' || c.name.startsWith('remember_web')) && Boolean(c.value),
      );
      const prev = this.authCache.get(slotId);
      const twitchUser = twitch ? this.extractTwitchUser(twitchCookies) ?? prev?.twitchUser : undefined;
      const kickUser = kick
        ? prev?.kickUser ?? (await this.resolveKickUser(slotId, ses, kickCookies))
        : undefined;

      const next: AuthInfo = { twitch, twitchUser, kick, kickUser };
      this.authCache.set(slotId, next);
      if (
        !prev ||
        prev.twitch !== next.twitch ||
        prev.twitchUser !== next.twitchUser ||
        prev.kick !== next.kick ||
        prev.kickUser !== next.kickUser
      ) {
        this.opts.onChange();
      }
      return next;
    })().finally(() => {
      if (this.authInflight.get(slotId) === job) {
        this.authInflight.delete(slotId);
      }
    });
    this.authInflight.set(slotId, job);
    return job;
  }

  clearAuthCache(slotId: string): void {
    this.authCache.delete(slotId);
  }

  private destroyHiddenHostIfIdle(): void {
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

  private ensureAvatar(platform: StreamPlatform, channel?: string): string | undefined {
    if (!channel) return undefined;
    const slug = channel.toLowerCase();
    const key = `${platform}:${slug}`;
    const cached = this.avatarCache.get(key);
    if (cached && (cached.url !== null || Date.now() - cached.at < AVATAR_FAIL_TTL_MS)) {
      return cached.url ?? undefined;
    }
    if (!this.avatarInflight.has(key)) {
      const job = (async () => {
        let found: string | null = null;
        try {
          if (platform === 'kick') {
            const res = await fetch(`https://kick.com/api/v2/channels/${encodeURIComponent(slug)}`, {
              headers: { Accept: 'application/json' },
              signal: AbortSignal.timeout(5000),
            });
            if (res.ok) {
              const data = (await res.json()) as { user?: { profile_pic?: string } };
              if (typeof data?.user?.profile_pic === 'string' && /^https?:\/\//i.test(data.user.profile_pic)) {
                found = data.user.profile_pic;
              }
            }
          } else {
            const res = await fetch(`https://www.twitch.tv/${encodeURIComponent(slug)}`, {
              signal: AbortSignal.timeout(5000),
            });
            if (res.ok) {
              const html = await res.text();
              const jsonMatch = /"profileImageURL"\s*:\s*"(https:[^"]+)"/i.exec(html);
              const ogMatch = /<meta[^>]+property=["']og:image["'][^>]+content=["'](https:[^"']+)["']/i.exec(html);
              const candidate = jsonMatch?.[1]?.replace(/\\u002F/g, '/') ?? ogMatch?.[1];
              if (candidate && /^https?:\/\//i.test(candidate)) {
                found = candidate;
              }
            }
          }
        } catch {
          found = null;
        }
        this.setAvatarCache(key, found);
        if (found) this.opts.onChange();
      })().finally(() => {
        if (this.avatarInflight.get(key) === job) {
          this.avatarInflight.delete(key);
        }
      });
      this.avatarInflight.set(key, job);
    }
    return undefined;
  }

  getStatusSnapshot(allSlots: Slot[]): Record<string, SlotStreamStatus> {
    const settings = this.opts.getSettings();
    const out: Record<string, SlotStreamStatus> = {};

    const buildItem = (slot: Slot, stream: SlotStream): StreamItemStatus => {
      const key = `${slot.id}:${stream.id}`;
      const entry = this.views.get(key);
      const alive = Boolean(entry && !entry.view.webContents.isDestroyed());
      const activeUrl = entry?.targetUrl || (stream.url || undefined);
      const channel = this.extractChannelLabel(stream.platform, activeUrl);
      const avatarUrl = this.ensureAvatar(stream.platform, channel);

      if (!stream.enabled) {
        return {
          id: stream.id,
          platform: stream.platform,
          url: stream.url,
          activeUrl,
          channel,
          avatarUrl,
          enabled: false,
          state: 'off',
        };
      }
      if (!this.opts.isSlotRunning(slot.id)) {
        return {
          id: stream.id,
          platform: stream.platform,
          url: stream.url,
          activeUrl,
          channel,
          avatarUrl,
          enabled: true,
          state: 'waiting-account',
        };
      }
      if (alive && entry) {
        return {
          id: stream.id,
          platform: stream.platform,
          url: stream.url,
          activeUrl,
          channel,
          avatarUrl,
          enabled: true,
          state: entry.failed ? 'no-channel' : entry.loading ? 'loading' : 'watching',
        };
      }
      const hasGlobal = (stream.platform === 'twitch' ? settings.twitchChannels : settings.kickChannels).length > 0;
      return {
        id: stream.id,
        platform: stream.platform,
        url: stream.url,
        activeUrl,
        channel,
        avatarUrl,
        enabled: true,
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
        items: (slot.streams ?? []).map((s) => buildItem(slot, s)),
      };
    }
    return out;
  }

  private isHubVisible(): boolean {
    return Boolean(this.hubWin && !this.hubWin.isDestroyed() && this.hubWin.isVisible() && !this.hubWin.isMinimized());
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
      STREAM_BLOCKED_DOMAINS.some((domain) => lowerUrl.includes(domain))
    );
  }

  private async isChannelLive(platform: StreamPlatform, url: string): Promise<ChannelLiveState> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      if (platform === 'twitch') {
        const slug = this.extractChannelLabel('twitch', url)?.toLowerCase();
        if (slug) {
          const headRes = await fetch(
            `https://static-cdn.jtvnw.net/previews-ttv/live_user_${encodeURIComponent(slug)}-320x180.jpg`,
            { method: 'HEAD', redirect: 'manual', signal: controller.signal },
          ).catch(() => null);
          if (headRes) {
            if (headRes.status === 200) return 'live';
            if (headRes.status === 404 || headRes.status === 301 || headRes.status === 302) return 'offline';
          }
        }
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) return 'unknown';
        const html = await res.text();
        return html.includes('"isLiveBroadcast":true') ? 'live' : 'offline';
      }
      const slug = url.replace(/^https?:\/\/(www\.)?kick\.com\//i, '').split(/[/?#]/)[0];
      if (!slug) return 'offline';
      const res = await fetch(`https://kick.com/api/v2/channels/${encodeURIComponent(slug)}`, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) return res.status === 404 ? 'offline' : 'unknown';
      const data = (await res.json()) as { livestream?: unknown; user?: { profile_pic?: string } };
      if (typeof data?.user?.profile_pic === 'string' && /^https?:\/\//i.test(data.user.profile_pic)) {
        this.setAvatarCache(`kick:${slug.toLowerCase()}`, data.user.profile_pic);
      }
      return data?.livestream ? 'live' : 'offline';
    } catch {
      return 'unknown';
    } finally {
      clearTimeout(timer);
    }
  }

  private async resolveStreamUrl(stream: SlotStream, currentUrl?: string): Promise<string | null> {
    if (stream.url) return stream.url;
    const settings = this.opts.getSettings();
    const rawList = stream.platform === 'twitch' ? settings.twitchChannels : settings.kickChannels;
    const list = rawList
      .map((entry) => normalizeStreamUrl(stream.platform, entry))
      .filter(Boolean);
    if (list.length === 0) return null;

    const cacheKey = list.join('|');
    const cached = this.liveChannelCache.get(stream.platform);
    if (cached && cached.key === cacheKey && Date.now() - cached.at < 60_000) {
      if (cached.status === 'unknown') return currentUrl ?? null;
      return cached.url;
    }

    let inflight = this.liveResolveInflight.get(stream.platform);
    if (!inflight || inflight.key !== cacheKey) {
      const promise = (async (): Promise<{ status: ChannelLiveState; url: string | null }> => {
        const results = await Promise.all(list.map((candidate) => this.isChannelLive(stream.platform, candidate)));
        const liveIdx = results.findIndex((r) => r === 'live');
        if (liveIdx >= 0) {
          const result = { status: 'live' as const, url: list[liveIdx] };
          this.liveChannelCache.set(stream.platform, { key: cacheKey, ...result, at: Date.now() });
          return result;
        }
        const hasUnknown = results.some((r) => r === 'unknown');
        const result = { status: (hasUnknown ? 'unknown' : 'offline') as ChannelLiveState, url: null };
        this.liveChannelCache.set(stream.platform, { key: cacheKey, ...result, at: Date.now() });
        return result;
      })().finally(() => {
        if (this.liveResolveInflight.get(stream.platform)?.promise === promise) {
          this.liveResolveInflight.delete(stream.platform);
        }
      });
      inflight = { key: cacheKey, promise };
      this.liveResolveInflight.set(stream.platform, inflight);
    }

    const resolved = await inflight.promise;
    if (resolved.status === 'unknown') return currentUrl ?? null;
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
    const displayedInHub =
      this.activeHubKey === entry.key &&
      !this.activeHubIsLogin &&
      this.isHubVisible();

    if (!displayedInHub) {
      if (entry.hiddenCssKey) return;
      const gen = ++entry.hiddenCssGen;
      void wc
        .insertCSS(STREAM_HIDDEN_CSS)
        .then((cssKey) => {
          if (wc.isDestroyed()) return;
          const stillHidden =
            this.activeHubKey !== entry.key ||
            this.activeHubIsLogin ||
            !this.isHubVisible();
          if (gen === entry.hiddenCssGen && stillHidden) {
            entry.hiddenCssKey = cssKey;
          } else {
            void wc.removeInsertedCSS(cssKey).catch(() => {});
          }
        })
        .catch(() => {});
    } else {
      entry.hiddenCssGen++;
      if (entry.hiddenCssKey) {
        const cssKey = entry.hiddenCssKey;
        entry.hiddenCssKey = null;
        void wc.removeInsertedCSS(cssKey).catch(() => {});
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
    entry.view.setBounds({ x: 0, y: 0, width: 480, height: 300 });
    entry.view.setVisible(true);
    this.syncStreamHiddenCss(entry);
  }

  private createStreamView(slotId: string, stream: SlotStream, url: string): StreamViewEntry {
    const key = `${slotId}:${stream.id}`;
    const partition = this.opts.partitionOf(slotId);
    this.opts.preparePartition(slotId, partition);

    const view = new WebContentsView({
      webPreferences: {
        partition,
        preload: path.resolve(__dirname, '../preload/streamPreload.js'),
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

    const markLoaded = () => {
      if (entry.loading) {
        entry.loading = false;
        this.opts.onChange();
      }
    };

    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      entry.hiddenCssGen++;
      entry.hiddenCssKey = null;
      entry.failed = false;
      if (!entry.loading) {
        entry.loading = true;
        this.opts.onChange();
      }
    });
    wc.on('did-navigate', () => {
      void this.refreshAuth(slotId);
    });
    wc.on('dom-ready', () => {
      this.syncStreamHiddenCss(entry);
      if (!entry.failed) markLoaded();
    });
    wc.on('did-finish-load', () => {
      entry.failed = false;
      this.syncStreamHiddenCss(entry);
      markLoaded();
      void this.refreshAuth(slotId);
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
    wc.on('render-process-gone', () => {
      const slot = this.opts.getSlot(slotId);
      const now = Date.now();
      const recent = (this.crashTimestamps.get(key) ?? []).filter((ts) => now - ts < STREAM_CRASH_WINDOW_MS);
      recent.push(now);
      this.crashTimestamps.set(key, recent);
      this.close(key);
      if (recent.length >= STREAM_CRASH_MAX_IN_WINDOW) {
        if (slot) {
          this.opts.onLog?.('crash', slot.name, 'Múltiplas quedas na live; recuperação automática pausada');
        }
        return;
      }
      const delay = STREAM_CRASH_BACKOFF_MS[Math.min(recent.length - 1, STREAM_CRASH_BACKOFF_MS.length - 1)];
      if (slot) {
        this.opts.onLog?.('crash', slot.name, `Player de live travou; reabrindo em ${Math.round(delay / 1000)}s`);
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

    void wc.loadURL(url).catch(() => {});
    return entry;
  }

  private clearPendingStart(key: string): void {
    const timer = this.pendingStartTimers.get(key);
    if (timer) {
      clearTimeout(timer);
      this.pendingStartTimers.delete(key);
    }
  }

  close(key: string): void {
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
    if (!entry.view.webContents.isDestroyed()) {
      entry.view.webContents.removeAllListeners();
      entry.view.webContents.stop();
      entry.view.webContents.close();
    }
    this.destroyHiddenHostIfIdle();
    this.opts.onChange();
  }

  closeSlot(slotId: string): void {
    for (const key of [...this.pendingStartTimers.keys()]) {
      if (key.startsWith(`${slotId}:`)) this.clearPendingStart(key);
    }
    for (const key of [...this.syncSeq.keys()]) {
      if (key.startsWith(`${slotId}:`)) this.syncSeq.delete(key);
    }
    for (const key of [...this.crashTimestamps.keys()]) {
      if (key.startsWith(`${slotId}:`)) this.crashTimestamps.delete(key);
    }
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
    for (const key of [...this.pendingStartTimers.keys()]) this.clearPendingStart(key);
    for (const key of [...this.views.keys()]) this.close(key);
    for (const loginKey of [...this.loginViews.keys()]) this.destroyLoginView(loginKey);
    this.viewByWcId.clear();
    this.syncSeq.clear();
    this.crashTimestamps.clear();
    this.avatarInflight.clear();
    if (this.hiddenHost && !this.hiddenHost.isDestroyed()) {
      this.hiddenHost.destroy();
      this.hiddenHost = null;
    }
  }

  private async syncOneStream(slotId: string, stream: SlotStream): Promise<void> {
    const key = `${slotId}:${stream.id}`;
    const seq = ++this.syncCounter;
    this.syncSeq.set(key, seq);

    if (!stream.enabled || !this.opts.isSlotRunning(slotId)) {
      this.close(key);
      return;
    }

    const existingBefore = this.views.get(key);
    const url = await this.resolveStreamUrl(stream, existingBefore?.targetUrl);
    if (this.syncSeq.get(key) !== seq) return;
    if (this.opts.hostWin.isDestroyed() || !url || !this.opts.isSlotRunning(slotId)) {
      this.close(key);
      return;
    }

    const latestSlot = this.opts.getSlot(slotId);
    const latestStream = latestSlot?.streams?.find((s) => s.id === stream.id);
    if (!latestSlot || !latestStream || !latestStream.enabled) {
      this.close(key);
      return;
    }

    const existing = this.views.get(key);
    if (existing && !existing.view.webContents.isDestroyed()) {
      const shouldRetryFailed = existing.failed && Date.now() - existing.failedAt >= STREAM_FAILED_RETRY_MS;
      if (existing.targetUrl !== url || shouldRetryFailed) {
        existing.targetUrl = url;
        existing.failed = false;
        existing.failedAt = 0;
        existing.loading = true;
        void existing.view.webContents.loadURL(url).catch(() => {});
      }
      return;
    }

    this.createStreamView(slotId, latestStream, url);
    this.opts.onLog?.(
      'start',
      latestSlot.name,
      `Stream ${latestStream.platform === 'twitch' ? 'Twitch' : 'Kick'} iniciada (${this.extractChannelLabel(latestStream.platform, url) ?? url})`,
    );
    void this.refreshAuth(slotId);
  }

  syncSlot(slotId: string): void {
    const slot = this.opts.getSlot(slotId);
    const desiredIds = new Set((slot?.streams ?? []).map((s) => `${slotId}:${s.id}`));
    for (const key of [...this.pendingStartTimers.keys()]) {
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
      for (const key of [...this.pendingStartTimers.keys()]) {
        if (key.startsWith(`${slotId}:`)) this.clearPendingStart(key);
      }
      for (const key of [...this.views.keys()]) {
        if (key.startsWith(`${slotId}:`)) this.close(key);
      }
      return;
    }

    let staggerIdx = 0;
    for (const stream of slot.streams ?? []) {
      const key = `${slotId}:${stream.id}`;
      if (!stream.enabled || this.views.has(key)) {
        this.clearPendingStart(key);
        void this.syncOneStream(slotId, stream);
        continue;
      }
      if (this.pendingStartTimers.has(key)) continue;

      const delay = staggerIdx * STREAM_STAGGER_MS;
      staggerIdx += 1;
      if (delay === 0) {
        void this.syncOneStream(slotId, stream);
      } else {
        const streamId = stream.id;
        const timer = setTimeout(() => {
          this.pendingStartTimers.delete(key);
          if (this.opts.hostWin.isDestroyed() || !this.opts.isSlotRunning(slotId)) return;
          const latestStream = this.opts.getSlot(slotId)?.streams?.find((s) => s.id === streamId);
          if (latestStream?.enabled) {
            void this.syncOneStream(slotId, latestStream);
          }
        }, delay);
        this.pendingStartTimers.set(key, timer);
      }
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
    if (!entry.view.webContents.isDestroyed()) {
      entry.view.webContents.removeAllListeners();
      entry.view.webContents.stop();
      entry.view.webContents.close();
    }
  }

  private getOrCreateLoginView(slotId: string, platform: StreamPlatform): LoginViewEntry {
    const key = `${slotId}:login:${platform}`;
    const existing = this.loginViews.get(key);
    if (existing && !existing.view.webContents.isDestroyed()) return existing;

    const partition = this.opts.partitionOf(slotId);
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
    const url = platform === 'twitch' ? 'https://www.twitch.tv/login' : 'https://kick.com';

    view.webContents.on('did-navigate', () => {
      void this.refreshAuth(slotId);
    });
    view.webContents.on('did-finish-load', () => {
      void this.refreshAuth(slotId);
    });

    const entry: LoginViewEntry = { key, slotId, platform, view };
    this.loginViews.set(key, entry);
    void view.webContents.loadURL(url).catch(() => {});
    return entry;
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
    if (!hubWin || hubWin.isDestroyed() || !slotId || !selection || !rect || rect.width < 2 || rect.height < 2) {
      this.clearHubView();
      return;
    }

    const nextKey =
      selection.kind === 'login' ? `${slotId}:login:${selection.platform}` : `${slotId}:${selection.streamId}`;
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
        if (view && !view.webContents.isDestroyed()) {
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
      const loginEntry = this.getOrCreateLoginView(slotId, selection.platform);
      this.detachViewFromParents(loginEntry.view);
      hubWin.contentView.addChildView(loginEntry.view);
      loginEntry.view.setBounds(bounds);
      loginEntry.view.setVisible(true);
      return;
    }

    const streamEntry = this.views.get(nextKey);
    if (!streamEntry || streamEntry.view.webContents.isDestroyed()) {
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
      selection.kind === 'login' ? `${slotId}:login:${selection.platform}` : `${slotId}:${selection.streamId}`;
    const streamEntry = selection.kind === 'stream' ? this.views.get(key) : undefined;
    const view = selection.kind === 'login' ? this.loginViews.get(key)?.view : streamEntry?.view;
    if (!view || view.webContents.isDestroyed()) return;
    const wc = view.webContents;
    if (action === 'back') {
      if (wc.canGoBack()) wc.goBack();
      return;
    }
    if (action === 'reload') {
      wc.reload();
      return;
    }
    const platform: StreamPlatform =
      selection.kind === 'login' ? selection.platform : streamEntry?.platform ?? 'twitch';
    const platformHome = platform === 'twitch' ? 'https://www.twitch.tv' : 'https://kick.com';
    void wc.loadURL(platformHome).catch(() => {});
  }
}
