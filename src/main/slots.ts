import path from 'node:path';
import { BrowserWindow, WebContentsView, nativeImage, session, type WebContents } from 'electron';
import type { ActivityLogItem, LayoutRect, Settings, Slot, SlotRuntime } from '../shared/types';

const VIEW_BACKGROUND = '#0A0A0A';

function getWindowIcon() {
  return nativeImage.createFromPath(path.resolve(__dirname, '../../assets/avatar.png'));
}
// Warmup prevents anti-bot/login timers from failing right after initial load.
const WARMUP_MS = 45_000;

const ALLOWED_PERMISSIONS = new Set([
  'fullscreen',
  'pointerLock',
  'clipboard-sanitized-write',
  'notifications',
  'storage-access',
  'top-level-storage-access',
]);

// Non-essential media types blocked in Eco when the slot is hidden.
const ECO_BLOCKED_TYPES = new Set(['media', 'font']);
const ECO_TRACKER_DOMAINS = [
  'google-analytics.com',
  'googletagmanager.com',
  'doubleclick.net',
  'googlesyndication.com',
  'connect.facebook.net',
  'facebook.com/tr',
  'analytics.google.com',
];

const ECO_SNAPSHOT_INTERVAL_MS = 30_000;
const INITIAL_SNAP_DELAY_MS = 4_000;

export function partitionOf(slotId: string): string {
  return `persist:midgard-slot-${slotId}`;
}

export function isHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(String(url));
}

interface RuntimeEntry {
  view: WebContentsView;
  loading: boolean;
  crashed: boolean;
  warming: boolean;
  visible: boolean;
  initialSnapPending: boolean;
  boundsKey: string;
  warmTimer: ReturnType<typeof setTimeout> | null;
  cpuPercent: number;
  memoryMB: number;
}

interface SlotsOptions {
  win: BrowserWindow;
  getSlot: (id: string) => Slot | null;
  getSettings: () => Settings;
  isMuted: (slot: Slot) => boolean;
  onChange: () => void;
  onFocus?: (id: string) => void;
  onSnapshots?: (snapshots: Record<string, string>) => void;
  onLog: (type: ActivityLogItem['type'], slotName: string, message: string) => void;
}

// [Slot View Manager]
export class Slots {
  private readonly win: BrowserWindow;
  private readonly getSlot: (id: string) => Slot | null;
  private readonly getSettings: () => Settings;
  private readonly isMuted: (slot: Slot) => boolean;
  private readonly onChange: () => void;
  private readonly onFocus?: (id: string) => void;
  private readonly onSnapshots?: (snapshots: Record<string, string>) => void;
  private readonly onLog: SlotsOptions['onLog'];

  private readonly runtimes = new Map<string, RuntimeEntry>();
  private readonly streamWindows = new Map<string, BrowserWindow>();
  private readonly streamSyncSeq = new Map<string, number>();
  private readonly liveChannelCache = new Map<'twitch' | 'kick', { key: string; url: string | null; at: number }>();
  private streamCheckTimer: ReturnType<typeof setInterval> | null = null;
  private rects = new Map<string, LayoutRect>();
  private readonly snapshots = new Map<string, string>();
  private ecoTimer: ReturnType<typeof setInterval> | null = null;
  private capturingEco = false;
  private hostVisible = true;
  private readonly preparedPartitions = new Set<string>();

  constructor(opts: SlotsOptions) {
    this.win = opts.win;
    this.getSlot = opts.getSlot;
    this.getSettings = opts.getSettings;
    this.isMuted = opts.isMuted;
    this.onChange = opts.onChange;
    this.onFocus = opts.onFocus;
    this.onSnapshots = opts.onSnapshots;
    this.onLog = opts.onLog;
  }

  isRunning(id: string): boolean {
    return this.runtimes.has(id);
  }

  getSnapshot(): Record<string, SlotRuntime> {
    const out: Record<string, SlotRuntime> = {};
    for (const [id, rt] of this.runtimes) {
      out[id] = {
        loading: rt.loading,
        crashed: rt.crashed,
        warming: rt.warming,
        cpuPercent: rt.cpuPercent,
        memoryMB: rt.memoryMB,
      };
    }
    return out;
  }

  getPids(): Map<string, number> {
    const out = new Map<string, number>();
    for (const [id, rt] of this.runtimes) {
      if (!rt.view.webContents.isDestroyed()) {
        out.set(id, rt.view.webContents.getOSProcessId());
      }
    }
    return out;
  }

  updateMetrics(id: string, cpuPercent: number, memoryMB: number): void {
    const rt = this.runtimes.get(id);
    if (!rt) return;
    rt.cpuPercent = cpuPercent;
    rt.memoryMB = memoryMB;
  }

  private prepareSession(slotId: string, partition: string): void {
    if (this.preparedPartitions.has(partition)) return;
    this.preparedPartitions.add(partition);

    const ses = session.fromPartition(partition);

    ses.setPermissionRequestHandler((_wc, permission, done, details) => {
      if (permission === 'notifications' && details && details.isMainFrame === false) {
        return done(false);
      }
      return done(ALLOWED_PERMISSIONS.has(permission));
    });
    ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));

    // Eco mode blocks known trackers/ads and non-essential media/fonts while hidden.
    ses.webRequest.onBeforeRequest((details, callback) => {
      const slot = this.getSlot(slotId);
      if (slot && slot.ecoMode === 'eco') {
        const lowerUrl = details.url.toLowerCase();
        if (ECO_TRACKER_DOMAINS.some((domain) => lowerUrl.includes(domain))) {
          return callback({ cancel: true });
        }
        const rt = this.runtimes.get(slotId);
        if (rt && !rt.warming && !rt.visible && ECO_BLOCKED_TYPES.has(details.resourceType)) {
          return callback({ cancel: true });
        }
      }
      return callback({ cancel: false });
    });
  }

  async applyProxy(id: string): Promise<void> {
    const slot = this.getSlot(id);
    if (!slot) return;
    const ses = session.fromPartition(partitionOf(id));
    if (slot.proxy) {
      await ses.setProxy({ proxyRules: slot.proxy }).catch(() => {});
    } else {
      await ses.setProxy({ mode: 'direct' }).catch(() => {});
    }
  }

  start(id: string): void {
    const slot = this.getSlot(id);
    if (!slot || this.runtimes.has(id) || this.win.isDestroyed()) return;

    const partition = partitionOf(id);
    this.prepareSession(id, partition);
    void this.applyProxy(id);

    const view = new WebContentsView({
      webPreferences: {
        partition,
        preload: path.resolve(__dirname, '../preload/slotPreload.js'),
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
    view.setVisible(false);
    view.setBounds({ x: 0, y: 0, width: 1024, height: 640 });
    this.win.contentView.addChildView(view);

    const rt: RuntimeEntry = {
      view,
      loading: true,
      crashed: false,
      warming: true,
      visible: false,
      initialSnapPending: false,
      boundsKey: '',
      warmTimer: null,
      cpuPercent: 0,
      memoryMB: 0,
    };
    this.runtimes.set(id, rt);

    const wc = view.webContents;
    wc.setAudioMuted(this.isMuted(slot));
    wc.setZoomFactor(slot.zoomFactor || 1);

    wc.setWindowOpenHandler(({ url }) => {
      if (!isHttpUrl(url)) return { action: 'deny' };
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          title: 'Midgard',
          icon: getWindowIcon(),
          autoHideMenuBar: true,
          backgroundColor: VIEW_BACKGROUND,
          webPreferences: {
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            webviewTag: false,
          },
        },
      };
    });

    wc.on('will-navigate', (event, url) => {
      if (!isHttpUrl(url)) event.preventDefault();
    });

    const coolDown = () => {
      if (rt.warmTimer) clearTimeout(rt.warmTimer);
      rt.warmTimer = setTimeout(() => {
        rt.warming = false;
        this.applyEco(id);
        this.onChange();
      }, WARMUP_MS);
    };

    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      if (rt.warmTimer) clearTimeout(rt.warmTimer);
      rt.warming = true;
      this.applyEco(id);
    });
    wc.on('did-finish-load', coolDown);
    wc.on('did-fail-load', (_event, _code, _text, _url, isMainFrame) => {
      if (isMainFrame) coolDown();
    });

    wc.on('did-start-loading', () => {
      if (this.runtimes.get(id) !== rt) return;
      rt.loading = true;
      this.onChange();
    });
    wc.on('focus', () => {
      if (this.runtimes.get(id) === rt && rt.visible) {
        this.onFocus?.(id);
      }
    });
    wc.on('did-stop-loading', () => {
      if (this.runtimes.get(id) !== rt) return;
      rt.loading = false;
      rt.crashed = false;
      this.onChange();
      this.scheduleInitialSnapshot(id, rt);
    });
    wc.on('render-process-gone', () => {
      if (this.runtimes.get(id) !== rt) return;
      rt.loading = false;
      rt.crashed = true;
      this.onLog('crash', slot.name, 'Processo travou; recarregando automaticamente');
      this.onChange();
      setTimeout(() => {
        if (this.runtimes.get(id) === rt && !wc.isDestroyed()) {
          wc.reload();
        }
      }, 2500);
    });

    wc.loadURL(slot.url).catch(() => {});
    this.syncStream(id);
    this.onLog('start', slot.name, 'Conta iniciada');
    this.refresh();
    this.onChange();
  }

  stop(id: string): void {
    const rt = this.runtimes.get(id);
    if (!rt) return;
    const slot = this.getSlot(id);
    if (rt.warmTimer) clearTimeout(rt.warmTimer);
    this.runtimes.delete(id);
    this.rects.delete(id);
    if (this.snapshots.delete(id)) this.emitSnapshots();
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(rt.view);
    if (!rt.view.webContents.isDestroyed()) rt.view.webContents.close();
    this.closeStream(`${id}:twitch`);
    this.closeStream(`${id}:kick`);
    this.ensureStreamCheckTimer();
    if (slot) this.onLog('stop', slot.name, 'Conta parada (0% CPU/RAM)');
    this.syncEcoTimer();
    this.onChange();
  }

  stopAll(): void {
    if (this.ecoTimer) {
      clearInterval(this.ecoTimer);
      this.ecoTimer = null;
    }
    if (this.streamCheckTimer) {
      clearInterval(this.streamCheckTimer);
      this.streamCheckTimer = null;
    }
    for (const id of [...this.runtimes.keys()]) this.stop(id);
    for (const id of [...this.streamWindows.keys()]) this.closeStream(id);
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
    const settings = this.getSettings();
    const list = (platform === 'twitch' ? settings.twitchChannels : settings.kickChannels)
      .map((entry) => this.normalizeChannelUrl(platform, entry))
      .filter((u): u is string => Boolean(u));
    if (list.length === 0) return null;

    const cacheKey = list.join('|');
    const cached = this.liveChannelCache.get(platform);
    if (cached && cached.key === cacheKey && Date.now() - cached.at < 60_000) {
      return cached.url;
    }

    let chosen: string = list[0];
    for (const candidate of list) {
      if (await this.isChannelLive(platform, candidate)) {
        chosen = candidate;
        break;
      }
    }
    this.liveChannelCache.set(platform, { key: cacheKey, url: chosen, at: Date.now() });
    return chosen;
  }

  private ensureStreamCheckTimer(): void {
    const hasActive = [...this.runtimes.keys()].some((id) => {
      const s = this.getSlot(id);
      return Boolean(s && (s.twitchEnabled || s.kickEnabled));
    });
    if (!hasActive) {
      if (this.streamCheckTimer) {
        clearInterval(this.streamCheckTimer);
        this.streamCheckTimer = null;
      }
      return;
    }
    if (this.streamCheckTimer) return;
    this.streamCheckTimer = setInterval(() => {
      this.syncAllStreams();
    }, 120_000);
  }

  syncAllStreams(): void {
    for (const id of this.runtimes.keys()) {
      this.syncStream(id);
    }
  }

  private closeStream(key: string): void {
    const streamWin = this.streamWindows.get(key);
    if (!streamWin) return;
    this.streamWindows.delete(key);
    if (!streamWin.isDestroyed()) streamWin.destroy();
  }

  private createStreamWindow(
    id: string,
    platform: 'twitch' | 'kick',
    slotName: string,
    url: string,
    show: boolean,
  ): BrowserWindow {
    const key = `${id}:${platform}`;
    const partition = partitionOf(id);
    this.prepareSession(id, partition);
    const label = platform === 'twitch' ? 'Twitch' : 'Kick';
    const created = new BrowserWindow({
      title: `Midgard · ${label} · ${slotName}`,
      icon: getWindowIcon(),
      width: 960,
      height: 580,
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
    created.on('page-title-updated', (e) => e.preventDefault());
    created.on('close', (e) => {
      const latest = this.getSlot(id);
      const keepAlive =
        !this.win.isDestroyed() &&
        this.runtimes.has(id) &&
        Boolean(latest && (platform === 'twitch' ? latest.twitchEnabled : latest.kickEnabled));
      if (keepAlive) {
        e.preventDefault();
        created.hide();
      } else {
        this.streamWindows.delete(key);
      }
    });
    this.streamWindows.set(key, created);
    void created.loadURL(url).catch(() => {});
    return created;
  }

  private async syncPlatformStream(id: string, platform: 'twitch' | 'kick', enabled?: boolean): Promise<void> {
    const slot = this.getSlot(id);
    const key = `${id}:${platform}`;
    const seq = (this.streamSyncSeq.get(key) ?? 0) + 1;
    this.streamSyncSeq.set(key, seq);

    if (!slot || !enabled || !this.runtimes.has(id)) {
      this.closeStream(key);
      return;
    }
    const url = await this.resolveStreamUrl(slot, platform);
    if (this.streamSyncSeq.get(key) !== seq) return;
    if (!url || !this.runtimes.has(id)) {
      this.closeStream(key);
      return;
    }
    const currentSlot = this.getSlot(id);
    if (!currentSlot || !(platform === 'twitch' ? currentSlot.twitchEnabled : currentSlot.kickEnabled)) {
      this.closeStream(key);
      return;
    }
    const existing = this.streamWindows.get(key);
    if (existing && !existing.isDestroyed()) {
      if (existing.webContents.getURL() !== url) {
        void existing.loadURL(url).catch(() => {});
      }
      return;
    }
    this.createStreamWindow(id, platform, currentSlot.name, url, false);
  }

  syncStream(id: string): void {
    const slot = this.getSlot(id);
    if (!slot || !this.runtimes.has(id)) {
      this.closeStream(`${id}:twitch`);
      this.closeStream(`${id}:kick`);
      this.ensureStreamCheckTimer();
      return;
    }
    void this.syncPlatformStream(id, 'twitch', slot.twitchEnabled);
    void this.syncPlatformStream(id, 'kick', slot.kickEnabled);
    this.ensureStreamCheckTimer();
  }

  openStreamWindow(id: string, platform: 'twitch' | 'kick', overrideUrl?: string): void {
    const slot = this.getSlot(id);
    if (!slot) return;
    const fallbackUrl = platform === 'twitch' ? 'https://www.twitch.tv' : 'https://kick.com';
    const settings = this.getSettings();
    const firstGlobal = (platform === 'twitch' ? settings.twitchChannels : settings.kickChannels)[0];
    const resolvedGlobal = firstGlobal ? this.normalizeChannelUrl(platform, firstGlobal) : null;
    const url = overrideUrl || (platform === 'twitch' ? slot.twitchUrl : slot.kickUrl) || resolvedGlobal || fallbackUrl;
    const key = `${id}:${platform}`;
    const existing = this.streamWindows.get(key);
    if (!existing || existing.isDestroyed()) {
      this.createStreamWindow(id, platform, slot.name, url, true);
    } else {
      existing.show();
      existing.focus();
    }
  }

  reload(id: string, reason = 'Recarregada manualmente'): void {
    const rt = this.runtimes.get(id);
    const slot = this.getSlot(id);
    if (rt && !rt.view.webContents.isDestroyed()) {
      rt.view.webContents.reload();
      if (slot) this.onLog('reload', slot.name, reason);
    }
  }

  navigate(id: string): void {
    const rt = this.runtimes.get(id);
    const slot = this.getSlot(id);
    if (rt && slot && !rt.view.webContents.isDestroyed()) {
      rt.view.webContents.loadURL(slot.url).catch(() => {});
    }
  }

  applyMute(id?: string): void {
    const ids = id ? [id] : [...this.runtimes.keys()];
    for (const one of ids) {
      const rt = this.runtimes.get(one);
      const slot = this.getSlot(one);
      if (rt && slot && !rt.view.webContents.isDestroyed()) {
        rt.view.webContents.setAudioMuted(this.isMuted(slot));
      }
    }
  }

  notifyInteractionByWebContents(sender: WebContents): void {
    for (const [id, rt] of this.runtimes) {
      if (rt.view.webContents === sender && rt.visible) {
        this.onFocus?.(id);
        return;
      }
    }
  }

  applyZoom(id: string): void {
    const rt = this.runtimes.get(id);
    const slot = this.getSlot(id);
    if (rt && slot && !rt.view.webContents.isDestroyed()) {
      rt.view.webContents.setZoomFactor(slot.zoomFactor || 1);
    }
  }

  applyEco(id?: string): void {
    const ids = id ? [id] : [...this.runtimes.keys()];
    for (const one of ids) {
      const rt = this.runtimes.get(one);
      const slot = this.getSlot(one);
      if (!rt || !slot || rt.view.webContents.isDestroyed()) continue;
      const shouldThrottle = slot.ecoMode !== 'normal' && !rt.warming;
      rt.view.webContents.setBackgroundThrottling(shouldThrottle);
      this.applyMute(one);
    }
  }

  private emitSnapshots(): void {
    this.onSnapshots?.(Object.fromEntries(this.snapshots));
  }

  private async captureViewImage(id: string, rt: RuntimeEntry, targetWidth: number): Promise<void> {
    if (rt.view.webContents.isDestroyed() || rt.loading) return;
    try {
      const img = await rt.view.webContents.capturePage();
      if (img.isEmpty()) return;
      const size = img.getSize();
      const maxWidth = Math.max(320, Math.min(960, targetWidth));
      const scaled = size.width > maxWidth ? img.resize({ width: maxWidth }) : img;
      const dataUrl = `data:image/jpeg;base64,${scaled.toJPEG(75).toString('base64')}`;
      if (this.runtimes.get(id) === rt) {
        this.snapshots.set(id, dataUrl);
        this.emitSnapshots();
      }
    } catch {
      // Ignore transient capture errors during reload/navigation.
    }
  }

  private syncEcoTimer(): void {
    const hasPausedEco =
      this.hostVisible && [...this.rects.values()].some((r) => r.ecoPaused && this.runtimes.has(r.id));
    if (!hasPausedEco) {
      if (this.ecoTimer) {
        clearInterval(this.ecoTimer);
        this.ecoTimer = null;
      }
      return;
    }
    if (this.ecoTimer) return;
    this.ecoTimer = setInterval(() => {
      void this.refreshEcoSnapshots();
    }, ECO_SNAPSHOT_INTERVAL_MS);
  }

  private async refreshEcoSnapshots(): Promise<void> {
    if (this.capturingEco || !this.hostVisible) return;
    this.capturingEco = true;
    try {
      const entries = [...this.rects.entries()].filter(([, r]) => r.ecoPaused);
      for (const [id] of entries) {
        if (!this.hostVisible) break;
        const rt = this.runtimes.get(id);
        const current = this.rects.get(id);
        if (!rt || !current || !current.ecoPaused || rt.loading || rt.view.webContents.isDestroyed()) continue;

        rt.view.webContents.setBackgroundThrottling(false);
        const nextKey = `${current.x},${current.y},${current.width},${current.height}`;
        if (rt.boundsKey !== nextKey) {
          rt.boundsKey = nextKey;
          rt.view.setBounds({ x: current.x, y: current.y, width: current.width, height: current.height });
        }
        rt.view.setVisible(true);
        await new Promise((r) => setTimeout(r, 250));
        await this.captureViewImage(id, rt, current.width);

        const after = this.rects.get(id);
        if (!this.hostVisible || !after || after.ecoPaused) {
          rt.visible = false;
          rt.view.setVisible(false);
          this.applyEco(id);
        } else {
          rt.visible = true;
        }
      }
    } finally {
      this.capturingEco = false;
    }
  }

  setLayout(list: LayoutRect[]): void {
    const next = new Map<string, LayoutRect>();
    for (const item of Array.isArray(list) ? list.slice(0, 64) : []) {
      if (!item || !this.runtimes.has(item.id)) continue;
      const x = Math.round(Number(item.x));
      const y = Math.round(Number(item.y));
      const width = Math.round(Number(item.width));
      const height = Math.round(Number(item.height));
      if (![x, y, width, height].every(Number.isFinite) || width < 1 || height < 1) continue;
      next.set(item.id, { id: item.id, x, y, height, width, ecoPaused: Boolean(item.ecoPaused) });
    }
    this.rects = next;
    this.refresh();
    this.syncEcoTimer();
  }

  private scheduleInitialSnapshot(id: string, rt: RuntimeEntry): void {
    if (rt.initialSnapPending || rt.loading || !this.hostVisible || this.snapshots.has(id)) return;
    const rect = this.rects.get(id);
    if (!rect?.ecoPaused) return;
    rt.initialSnapPending = true;
    setTimeout(() => {
      const latest = this.rects.get(id);
      if (this.runtimes.get(id) !== rt || rt.loading || !this.hostVisible || !latest?.ecoPaused || this.snapshots.has(id)) {
        rt.initialSnapPending = false;
        return;
      }
      rt.view.webContents.setBackgroundThrottling(false);
      const nextKey = `${latest.x},${latest.y},${latest.width},${latest.height}`;
      if (rt.boundsKey !== nextKey) {
        rt.boundsKey = nextKey;
        rt.view.setBounds({ x: latest.x, y: latest.y, width: latest.width, height: latest.height });
      }
      rt.view.setVisible(true);
      setTimeout(() => {
        void this.captureViewImage(id, rt, latest.width).finally(() => {
          rt.initialSnapPending = false;
          const after = this.rects.get(id);
          if (!this.hostVisible || !after || after.ecoPaused) {
            rt.visible = false;
            rt.view.setVisible(false);
            this.applyEco(id);
          }
        });
      }, 260);
    }, INITIAL_SNAP_DELAY_MS);
  }

  setHostVisible(visible: boolean): void {
    this.hostVisible = Boolean(visible);
    this.refresh();
    this.syncEcoTimer();
  }

  refresh(): void {
    for (const [id, rt] of this.runtimes) {
      const rect = this.hostVisible ? this.rects.get(id) : undefined;
      if (rect && !rect.ecoPaused) {
        const nextKey = `${rect.x},${rect.y},${rect.width},${rect.height}`;
        if (rt.boundsKey !== nextKey) {
          rt.boundsKey = nextKey;
          rt.view.setBounds({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
        }
        if (!rt.visible) {
          rt.visible = true;
          rt.view.setVisible(true);
          this.applyMute(id);
        }
      } else if (rect && rect.ecoPaused) {
        if (rt.visible) {
          rt.visible = false;
          void this.captureViewImage(id, rt, rect.width).finally(() => {
            const latest = this.rects.get(id);
            if (!this.hostVisible || !latest || latest.ecoPaused) {
              rt.view.setVisible(false);
            }
          });
        } else {
          this.scheduleInitialSnapshot(id, rt);
        }
      } else if (rt.visible) {
        rt.visible = false;
        this.applyMute(id);
        const width = rt.view.getBounds().width || 640;
        void this.captureViewImage(id, rt, width).finally(() => {
          const latest = this.rects.get(id);
          if (!this.hostVisible || !latest || latest.ecoPaused) {
            rt.view.setVisible(false);
          }
        });
      }
    }
  }
}
