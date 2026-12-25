import path from 'node:path';
import { BrowserWindow, session, type NativeImage } from 'electron';
import type { Settings, Slot, SlotStreamStatus, StreamPlatformStatus } from '../shared/types';

const VIEW_BACKGROUND = '#0A0A0A';

const STREAM_BLOCKED_DOMAINS = [
  'irc-ws.chat.twitch.tv',
  'static-cdn.jtvnw.net/emoticons',
  'static-cdn.jtvnw.net/badges',
];

const STREAM_HIDDEN_CSS = `
  /* Hide heavy live chat, sidebars, and animations while stream window is hidden in background. */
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
  applyProxy: (id: string) => Promise<void>;
  partitionOf: (slotId: string) => string;
  getWindowIcon: () => NativeImage;
  onChange: () => void;
  onLog?: (type: 'start' | 'stop' | 'reload' | 'crash' | 'eco' | 'memory', slotName: string, message: string) => void;
}

// [Stream Manager]
export class StreamManager {
  private readonly opts: StreamManagerOptions;
  private readonly windows = new Map<string, BrowserWindow>();
  private readonly targetUrls = new Map<string, string>();
  private readonly loadingKeys = new Set<string>();
  private readonly authCache = new Map<string, { twitch: boolean; kick: boolean }>();
  private readonly authInflight = new Map<string, Promise<{ twitch: boolean; kick: boolean }>>();
  private readonly syncSeq = new Map<string, number>();
  private readonly liveChannelCache = new Map<'twitch' | 'kick', { key: string; url: string | null; at: number }>();
  private readonly liveResolveInflight = new Map<'twitch' | 'kick', { key: string; promise: Promise<string | null> }>();
  private checkTimer: ReturnType<typeof setInterval> | null = null;

  constructor(opts: StreamManagerOptions) {
    this.opts = opts;
  }

  private extractChannelLabel(platform: 'twitch' | 'kick', url?: string): string | undefined {
    if (!url) return undefined;
    const stripped =
      platform === 'twitch'
        ? url.replace(/^https?:\/\/(www\.)?twitch\.tv\//i, '')
        : url.replace(/^https?:\/\/(www\.)?kick\.com\//i, '');
    const slug = stripped.split(/[/?#]/)[0]?.trim();
    if (!slug || slug.toLowerCase() === 'login') return undefined;
    return slug;
  }

  async refreshAuth(slotId: string): Promise<{ twitch: boolean; kick: boolean }> {
    const existing = this.authInflight.get(slotId);
    if (existing) return existing;

    const job = (async () => {
      const ses = session.fromPartition(this.opts.partitionOf(slotId));
      const [twitchCookies, kickCookies] = await Promise.all([
        ses.cookies.get({ url: 'https://www.twitch.tv' }).catch(() => []),
        ses.cookies.get({ url: 'https://kick.com' }).catch(() => []),
      ]);
      const next = {
        twitch: twitchCookies.some((c) => c.name === 'auth-token' && Boolean(c.value)),
        kick: kickCookies.some(
          (c) => (c.name === 'session_token' || c.name.startsWith('remember_web')) && Boolean(c.value),
        ),
      };
      const prev = this.authCache.get(slotId);
      this.authCache.set(slotId, next);
      if (!prev || prev.twitch !== next.twitch || prev.kick !== next.kick) {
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

  getStatusSnapshot(allSlots: Slot[]): Record<string, SlotStreamStatus> {
    const settings = this.opts.getSettings();
    const out: Record<string, SlotStreamStatus> = {};

    const buildPlatform = (slot: Slot, platform: 'twitch' | 'kick'): StreamPlatformStatus => {
      const loggedIn = this.authCache.get(slot.id)?.[platform] ?? false;
      const enabled = Boolean(platform === 'twitch' ? slot.twitchEnabled : slot.kickEnabled);
      const key = `${slot.id}:${platform}`;
      const activeUrl = this.targetUrls.get(key);
      const channel = this.extractChannelLabel(platform, activeUrl);
      const win = this.windows.get(key);
      const alive = Boolean(win && !win.isDestroyed());

      if (!enabled) {
        return { loggedIn, activeUrl, channel, state: 'off' };
      }
      if (!this.opts.isSlotRunning(slot.id)) {
        return { loggedIn, activeUrl, channel, state: 'waiting-account' };
      }
      if (alive) {
        return { loggedIn, activeUrl, channel, state: this.loadingKeys.has(key) ? 'loading' : 'watching' };
      }
      const hasDirect = Boolean(platform === 'twitch' ? slot.twitchUrl : slot.kickUrl);
      const hasGlobal = (platform === 'twitch' ? settings.twitchChannels : settings.kickChannels).length > 0;
      return {
        loggedIn,
        activeUrl,
        channel,
        state: hasDirect || hasGlobal ? 'loading' : 'no-channel',
      };
    };

    for (const slot of allSlots) {
      out[slot.id] = {
        twitch: buildPlatform(slot, 'twitch'),
        kick: buildPlatform(slot, 'kick'),
      };
    }
    return out;
  }

  shouldBlockRequest(slotId: string, webContentsId: number, resourceType: string, lowerUrl: string): boolean {
    for (const platform of ['twitch', 'kick'] as const) {
      const streamWin = this.windows.get(`${slotId}:${platform}`);
      if (
        streamWin &&
        !streamWin.isDestroyed() &&
        !streamWin.isVisible() &&
        streamWin.webContents.id === webContentsId
      ) {
        return (
          resourceType === 'font' ||
          STREAM_BLOCKED_DOMAINS.some((domain) => lowerUrl.includes(domain))
        );
      }
    }
    return false;
  }

  private normalizeChannelUrl(platform: 'twitch' | 'kick', raw: string): string | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    const slug = trimmed.replace(/^@/, '').replace(/^\/+/, '');
    if (!slug) return null;
    return platform === 'twitch' ? `https://www.twitch.tv/${slug}` : `https://kick.com/${slug}`;
  }

  private async isChannelLive(platform: 'twitch' | 'kick', url: string): Promise<boolean> {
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
            if (headRes.status === 200) return true;
            if (headRes.status === 404 || headRes.status === 301 || headRes.status === 302) return false;
          }
        }
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) return false;
        const html = await res.text();
        return html.includes('"isLiveBroadcast":true');
      }
      const slug = url.replace(/^https?:\/\/(www\.)?kick\.com\//i, '').split(/[/?#]/)[0];
      if (!slug) return false;
      const res = await fetch(`https://kick.com/api/v2/channels/${encodeURIComponent(slug)}`, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) return false;
      const data = (await res.json()) as { livestream?: unknown };
      return Boolean(data?.livestream);
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  private async resolveStreamUrl(slot: Slot, platform: 'twitch' | 'kick'): Promise<string | null> {
    const direct = platform === 'twitch' ? slot.twitchUrl : slot.kickUrl;
    if (direct) return direct;
    const settings = this.opts.getSettings();
    const list = (platform === 'twitch' ? settings.twitchChannels : settings.kickChannels)
      .map((entry) => this.normalizeChannelUrl(platform, entry))
      .filter((u): u is string => Boolean(u));
    if (list.length === 0) return null;

    const cacheKey = list.join('|');
    const cached = this.liveChannelCache.get(platform);
    if (cached && cached.key === cacheKey && Date.now() - cached.at < 60_000) {
      return cached.url;
    }

    const inflight = this.liveResolveInflight.get(platform);
    if (inflight && inflight.key === cacheKey) return inflight.promise;

    const job = (async () => {
      const results = await Promise.all(list.map((candidate) => this.isChannelLive(platform, candidate)));
      const liveIdx = results.findIndex(Boolean);
      const chosen = liveIdx >= 0 ? list[liveIdx] : list[0];
      this.liveChannelCache.set(platform, { key: cacheKey, url: chosen, at: Date.now() });
      return chosen;
    })().finally(() => {
      if (this.liveResolveInflight.get(platform)?.promise === job) {
        this.liveResolveInflight.delete(platform);
      }
    });
    this.liveResolveInflight.set(platform, { key: cacheKey, promise: job });
    return job;
  }

  ensureCheckTimer(): void {
    let hasActive = false;
    for (const id of this.opts.getRunningIds()) {
      const s = this.opts.getSlot(id);
      if (s && (s.twitchEnabled || s.kickEnabled)) {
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

  close(key: string): void {
    const streamWin = this.windows.get(key);
    this.targetUrls.delete(key);
    this.loadingKeys.delete(key);
    if (!streamWin) return;
    this.windows.delete(key);
    if (!streamWin.isDestroyed()) streamWin.destroy();
    this.opts.onChange();
  }

  closeSlot(id: string): void {
    this.close(`${id}:twitch`);
    this.close(`${id}:kick`);
  }

  closeAll(): void {
    if (this.checkTimer) {
      clearInterval(this.checkTimer);
      this.checkTimer = null;
    }
    for (const key of [...this.windows.keys()]) this.close(key);
  }

  private createWindow(
    id: string,
    platform: 'twitch' | 'kick',
    slotName: string,
    url: string,
    show: boolean,
  ): BrowserWindow {
    const key = `${id}:${platform}`;
    const partition = this.opts.partitionOf(id);
    this.opts.preparePartition(id, partition);
    const label = platform === 'twitch' ? 'Twitch' : 'Kick';
    const created = new BrowserWindow({
      title: `${label} - ${slotName}`,
      icon: this.opts.getWindowIcon(),
      width: show ? 960 : 480,
      height: show ? 580 : 300,
      show,
      skipTaskbar: true,
      paintWhenInitiallyHidden: true,
      autoHideMenuBar: true,
      backgroundColor: VIEW_BACKGROUND,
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
    created.webContents.setBackgroundThrottling(false);
    created.webContents.setAudioMuted(true);

    let hiddenCssKey: string | null = null;
    let hiddenCssGen = 0;
    const syncStreamHiddenCss = () => {
      if (created.isDestroyed() || created.webContents.isDestroyed()) return;
      const visible = created.isVisible();
      if (!visible) {
        if (hiddenCssKey) return;
        const gen = ++hiddenCssGen;
        void created.webContents
          .insertCSS(STREAM_HIDDEN_CSS)
          .then((cssKey) => {
            if (created.isDestroyed() || created.webContents.isDestroyed()) return;
            if (gen === hiddenCssGen && !created.isVisible()) {
              hiddenCssKey = cssKey;
            } else {
              void created.webContents.removeInsertedCSS(cssKey).catch(() => {});
            }
          })
          .catch(() => {});
      } else {
        hiddenCssGen++;
        if (hiddenCssKey) {
          const cssKey = hiddenCssKey;
          hiddenCssKey = null;
          void created.webContents.removeInsertedCSS(cssKey).catch(() => {});
        }
      }
    };

    const markLoaded = () => {
      if (this.loadingKeys.delete(key)) {
        this.opts.onChange();
      }
    };

    created.webContents.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      hiddenCssGen++;
      hiddenCssKey = null;
      this.loadingKeys.add(key);
      this.opts.onChange();
    });
    created.webContents.on('did-navigate', () => {
      void this.refreshAuth(id);
    });
    created.webContents.on('dom-ready', () => {
      syncStreamHiddenCss();
      markLoaded();
    });
    created.webContents.on('did-finish-load', () => {
      syncStreamHiddenCss();
      markLoaded();
      void this.refreshAuth(id);
    });
    created.webContents.on('did-stop-loading', markLoaded);
    created.webContents.on('did-fail-load', (_event, _code, _desc, _url, isMainFrame) => {
      if (!isMainFrame) return;
      markLoaded();
    });
    created.on('show', syncStreamHiddenCss);
    created.on('hide', syncStreamHiddenCss);
    created.on('page-title-updated', (e) => e.preventDefault());
    created.on('close', (e) => {
      void this.refreshAuth(id);
      const latest = this.opts.getSlot(id);
      const keepAlive =
        !this.opts.hostWin.isDestroyed() &&
        this.opts.isSlotRunning(id) &&
        Boolean(latest && (platform === 'twitch' ? latest.twitchEnabled : latest.kickEnabled));
      if (keepAlive) {
        e.preventDefault();
        created.hide();
        const currentTarget = this.targetUrls.get(key);
        const settings = this.opts.getSettings();
        const hasKickChannel = Boolean(latest?.kickUrl || settings.kickChannels.length > 0);
        if (
          (platform === 'twitch' && currentTarget === 'https://www.twitch.tv/login') ||
          (platform === 'kick' && currentTarget === 'https://kick.com' && hasKickChannel)
        ) {
          void this.syncPlatform(id, platform, true);
        }
      } else {
        this.windows.delete(key);
        this.targetUrls.delete(key);
        this.loadingKeys.delete(key);
        this.opts.onChange();
      }
    });
    this.windows.set(key, created);
    this.targetUrls.set(key, url);
    this.loadingKeys.add(key);
    this.opts.onChange();
    void this.opts.applyProxy(id).finally(() => {
      if (!created.isDestroyed()) {
        void created.loadURL(url).catch(() => {});
      }
    });
    return created;
  }

  private async syncPlatform(id: string, platform: 'twitch' | 'kick', enabled?: boolean): Promise<void> {
    const slot = this.opts.getSlot(id);
    const key = `${id}:${platform}`;
    const seq = (this.syncSeq.get(key) ?? 0) + 1;
    this.syncSeq.set(key, seq);

    if (!slot || !enabled || !this.opts.isSlotRunning(id)) {
      this.close(key);
      return;
    }
    const url = await this.resolveStreamUrl(slot, platform);
    if (this.syncSeq.get(key) !== seq) return;
    if (this.opts.hostWin.isDestroyed()) {
      this.close(key);
      return;
    }
    if (!url || !this.opts.isSlotRunning(id)) {
      this.close(key);
      return;
    }
    const currentSlot = this.opts.getSlot(id);
    if (!currentSlot || !(platform === 'twitch' ? currentSlot.twitchEnabled : currentSlot.kickEnabled)) {
      this.close(key);
      return;
    }
    const existing = this.windows.get(key);
    if (existing && !existing.isDestroyed()) {
      if (this.targetUrls.get(key) !== url && !existing.isVisible()) {
        this.targetUrls.set(key, url);
        void existing.loadURL(url).catch(() => {});
      }
      return;
    }
    this.createWindow(id, platform, currentSlot.name, url, false);
    this.opts.onLog?.(
      'start',
      currentSlot.name,
      `Stream ${platform === 'twitch' ? 'Twitch' : 'Kick'} iniciada (${this.extractChannelLabel(platform, url) ?? url})`,
    );
    void this.refreshAuth(id);
  }

  syncSlot(id: string): void {
    const slot = this.opts.getSlot(id);
    if (!slot || !this.opts.isSlotRunning(id)) {
      this.closeSlot(id);
      return;
    }
    void this.syncPlatform(id, 'twitch', slot.twitchEnabled);
    void this.syncPlatform(id, 'kick', slot.kickEnabled);
  }

  private revealWindow(win: BrowserWindow): void {
    const bounds = win.getBounds();
    if (bounds.width < 800 || bounds.height < 500) {
      win.setSize(960, 580);
    }
    win.show();
    win.focus();
  }

  async openWindow(id: string, platform: 'twitch' | 'kick', overrideUrl?: string): Promise<void> {
    const slot = this.opts.getSlot(id);
    if (!slot) return;
    const auth = await this.refreshAuth(id);
    if (this.opts.hostWin.isDestroyed()) return;
    const latest = this.opts.getSlot(id);
    if (!latest) return;
    const loggedIn = auth[platform];
    const fallbackUrl = platform === 'twitch' ? 'https://www.twitch.tv' : 'https://kick.com';
    const settings = this.opts.getSettings();
    const firstGlobal = (platform === 'twitch' ? settings.twitchChannels : settings.kickChannels)[0];
    const resolvedGlobal = firstGlobal ? this.normalizeChannelUrl(platform, firstGlobal) : null;
    const targetUrl = overrideUrl || (platform === 'twitch' ? latest.twitchUrl : latest.kickUrl) || resolvedGlobal || fallbackUrl;
    const desiredUrl = !loggedIn && platform === 'twitch' ? 'https://www.twitch.tv/login' : targetUrl;
    const key = `${id}:${platform}`;
    const existing = this.windows.get(key);

    if (!existing || existing.isDestroyed()) {
      this.createWindow(id, platform, latest.name, desiredUrl, true);
      return;
    }

    const currentTarget = this.targetUrls.get(key);
    const needsNavigate =
      (!loggedIn && platform === 'twitch' && currentTarget !== desiredUrl) ||
      (loggedIn &&
        ((overrideUrl && currentTarget !== overrideUrl) ||
          currentTarget === 'https://www.twitch.tv/login'));
    if (needsNavigate) {
      this.targetUrls.set(key, desiredUrl);
      void existing.loadURL(desiredUrl).catch(() => {});
    }
    this.revealWindow(existing);
  }
}
