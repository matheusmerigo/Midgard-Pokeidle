import path from 'node:path';
import { BrowserWindow, type NativeImage } from 'electron';
import type { Settings, Slot } from '../shared/types';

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
}

// [Stream Manager]
export class StreamManager {
  private readonly opts: StreamManagerOptions;
  private readonly windows = new Map<string, BrowserWindow>();
  private readonly targetUrls = new Map<string, string>();
  private readonly syncSeq = new Map<string, number>();
  private readonly liveChannelCache = new Map<'twitch' | 'kick', { key: string; url: string | null; at: number }>();
  private readonly liveResolveInflight = new Map<'twitch' | 'kick', Promise<string | null>>();
  private checkTimer: ReturnType<typeof setInterval> | null = null;

  constructor(opts: StreamManagerOptions) {
    this.opts = opts;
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
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) return false;
        const html = await res.text();
        return html.includes('"isLiveBroadcast":true');
      }
      const slug = url.replace(/^https?:\/\/(www\.)?kick\.com\//i, '').split(/[/?#]/)[0];
      if (!slug) return false;
      const res = await fetch(`https://kick.com/api/v2/channels/${encodeURIComponent(slug)}`, {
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
    if (inflight) return inflight;

    let chosen: string = list[0];
    const job = (async () => {
      for (const candidate of list) {
        if (await this.isChannelLive(platform, candidate)) {
          chosen = candidate;
          break;
        }
      }
      this.liveChannelCache.set(platform, { key: cacheKey, url: chosen, at: Date.now() });
      return chosen;
    })().finally(() => {
      if (this.liveResolveInflight.get(platform) === job) {
        this.liveResolveInflight.delete(platform);
      }
    });
    this.liveResolveInflight.set(platform, job);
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
    }, 120_000);
  }

  syncAll(): void {
    for (const id of [...this.opts.getRunningIds()]) {
      this.syncSlot(id);
    }
  }

  close(key: string): void {
    const streamWin = this.windows.get(key);
    this.targetUrls.delete(key);
    if (!streamWin) return;
    this.windows.delete(key);
    if (!streamWin.isDestroyed()) streamWin.destroy();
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
    created.webContents.setFrameRate(show ? 60 : 10);

    let hiddenCssKey: string | null = null;
    let hiddenCssGen = 0;
    const syncStreamHiddenCss = () => {
      if (created.isDestroyed() || created.webContents.isDestroyed()) return;
      const visible = created.isVisible();
      created.webContents.setFrameRate(visible ? 60 : 10);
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

    created.webContents.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      hiddenCssGen++;
      hiddenCssKey = null;
    });
    created.webContents.on('did-finish-load', syncStreamHiddenCss);
    created.on('show', syncStreamHiddenCss);
    created.on('hide', syncStreamHiddenCss);
    created.on('page-title-updated', (e) => e.preventDefault());
    created.on('close', (e) => {
      const latest = this.opts.getSlot(id);
      const keepAlive =
        !this.opts.hostWin.isDestroyed() &&
        this.opts.isSlotRunning(id) &&
        Boolean(latest && (platform === 'twitch' ? latest.twitchEnabled : latest.kickEnabled));
      if (keepAlive) {
        e.preventDefault();
        created.hide();
      } else {
        this.windows.delete(key);
        this.targetUrls.delete(key);
      }
    });
    this.windows.set(key, created);
    this.targetUrls.set(key, url);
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

  openWindow(id: string, platform: 'twitch' | 'kick', overrideUrl?: string): void {
    const slot = this.opts.getSlot(id);
    if (!slot) return;
    const fallbackUrl = platform === 'twitch' ? 'https://www.twitch.tv' : 'https://kick.com';
    const settings = this.opts.getSettings();
    const firstGlobal = (platform === 'twitch' ? settings.twitchChannels : settings.kickChannels)[0];
    const resolvedGlobal = firstGlobal ? this.normalizeChannelUrl(platform, firstGlobal) : null;
    const url = overrideUrl || (platform === 'twitch' ? slot.twitchUrl : slot.kickUrl) || resolvedGlobal || fallbackUrl;
    const key = `${id}:${platform}`;
    const existing = this.windows.get(key);
    if (!existing || existing.isDestroyed()) {
      this.createWindow(id, platform, slot.name, url, true);
    } else {
      if (overrideUrl && this.targetUrls.get(key) !== overrideUrl) {
        this.targetUrls.set(key, overrideUrl);
        void existing.loadURL(overrideUrl).catch(() => {});
      }
      const bounds = existing.getBounds();
      if (bounds.width < 800 || bounds.height < 500) {
        existing.setSize(960, 580);
      }
      existing.show();
      existing.focus();
    }
  }
}
