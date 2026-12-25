import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, WebContentsView, nativeImage, net, session, type NativeImage, type WebContents } from 'electron';
import type { ActivityLogItem, LayoutRect, Settings, Slot, SlotRuntime, ViewMode } from '../shared/types';

const VIEW_BACKGROUND = '#0A0A0A';

let cachedWindowIcon: NativeImage | null = null;
function getWindowIcon(): NativeImage {
  if (!cachedWindowIcon) {
    cachedWindowIcon = nativeImage.createFromPath(path.resolve(__dirname, '../../assets/avatar.png'));
  }
  return cachedWindowIcon;
}
// Warmup prevents anti-bot/login timers from failing right after initial load.
const WARMUP_MS = 60_000;
const RECONNECT_BACKOFF_MS = [15_000, 30_000, 60_000];
const RECONNECT_CHECK_INTERVAL_MS = 60_000;
const RECONNECT_COOLDOWN_MS = 60_000;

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
const STREAM_BLOCKED_DOMAINS = [
  'irc-ws.chat.twitch.tv',
  'static-cdn.jtvnw.net/emoticons',
  'static-cdn.jtvnw.net/badges',
];

const ECO_SNAPSHOT_INTERVAL_MS = 30_000;
const INITIAL_SNAP_DELAY_MS = 10_000;
const ECO_RESIZE_DEBOUNCE_MS = 300;
const ECO_RAF_INTERVAL_MS = 33; // ~30 FPS cap while Eco mode is active after warmup.
const ECO_REDUCED_MOTION_CSS =
  '*, *::before, *::after { animation-duration: 0.001ms !important; animation-iteration-count: 1 !important; transition-duration: 0.001ms !important; scroll-behavior: auto !important; }';
const POKEIDLE_DARK_BG_CSS = 'html, body { background-color: #0A0A0A !important; }';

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

// Idempotent main-world rAF throttle; uses negative synthetic IDs to avoid colliding with native IDs.
const ECO_RAF_SCRIPT = `
  (() => {
    if (!window.__midgardEco) {
      const nativeRaf = window.requestAnimationFrame.bind(window);
      const nativeCancel = window.cancelAnimationFrame.bind(window);
      const pending = new Map();
      const state = { intervalMs: 0 };
      let lastRun = 0;
      let nextId = -1;

      window.requestAnimationFrame = (cb) => {
        if (state.intervalMs <= 0) return nativeRaf(cb);
        const id = nextId--;
        const wait = Math.max(0, state.intervalMs - (performance.now() - lastRun));
        const entry = { timer: undefined, raf: undefined };
        pending.set(id, entry);
        entry.timer = window.setTimeout(() => {
          entry.timer = undefined;
          if (!pending.has(id)) return;
          entry.raf = nativeRaf((ts) => {
            pending.delete(id);
            lastRun = ts;
            cb(ts);
          });
        }, wait);
        return id;
      };

      window.cancelAnimationFrame = (id) => {
        const entry = pending.get(id);
        if (entry) {
          pending.delete(id);
          if (entry.timer !== undefined) window.clearTimeout(entry.timer);
          if (entry.raf !== undefined) nativeCancel(entry.raf);
          return;
        }
        nativeCancel(id);
      };

      window.__midgardEco = state;
    }
  })();
`;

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
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  reconnectAttempts: number;
  lastReconnectAt: number;
  ecoCssKey: string | null;
  ecoCssApplied: boolean;
  ecoCssGen: number;
  snapW: number;
  snapH: number;
  cpuPercent: number;
  memoryMB: number;
}

interface SlotsOptions {
  win: BrowserWindow;
  getSlot: (id: string) => Slot | null;
  getSettings: () => Settings;
  getViewMode: () => ViewMode;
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
  private readonly getViewMode: () => ViewMode;
  private readonly isMuted: (slot: Slot) => boolean;
  private readonly onChange: () => void;
  private readonly onFocus?: (id: string) => void;
  private readonly onSnapshots?: (snapshots: Record<string, string>) => void;
  private readonly onLog: SlotsOptions['onLog'];

  private readonly runtimes = new Map<string, RuntimeEntry>();
  private readonly streamWindows = new Map<string, BrowserWindow>();
  private readonly streamTargetUrls = new Map<string, string>();
  private readonly streamSyncSeq = new Map<string, number>();
  private readonly liveChannelCache = new Map<'twitch' | 'kick', { key: string; url: string | null; at: number }>();
  private readonly liveResolveInflight = new Map<'twitch' | 'kick', Promise<string | null>>();
  private streamCheckTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectCheckTimer: ReturnType<typeof setInterval> | null = null;
  private readonly resumeReloadTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private rects = new Map<string, LayoutRect>();
  private readonly snapshots = new Map<string, string>();
  private readonly loadedExtensions = new Map<string, Map<string, string>>();
  private readonly extensionSyncLocks = new Map<string, Promise<void>>();
  private ecoTimer: ReturnType<typeof setInterval> | null = null;
  private ecoResizeTimer: ReturnType<typeof setTimeout> | null = null;
  private ecoResizePending = false;
  private capturingEco = false;
  private hostVisible = true;
  private readonly preparedPartitions = new Set<string>();

  constructor(opts: SlotsOptions) {
    this.win = opts.win;
    this.getSlot = opts.getSlot;
    this.getSettings = opts.getSettings;
    this.getViewMode = opts.getViewMode;
    this.isMuted = opts.isMuted;
    this.onChange = opts.onChange;
    this.onFocus = opts.onFocus;
    this.onSnapshots = opts.onSnapshots;
    this.onLog = opts.onLog;
  }

  isRunning(id: string): boolean {
    return this.runtimes.has(id);
  }

  isLoading(id: string): boolean {
    return Boolean(this.runtimes.get(id)?.loading);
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
      const lowerUrl = details.url.toLowerCase();
      const slot = this.getSlot(slotId);
      if (slot && slot.ecoMode === 'eco') {
        if (ECO_TRACKER_DOMAINS.some((domain) => lowerUrl.includes(domain))) {
          return callback({ cancel: true });
        }
        const rt = this.runtimes.get(slotId);
        if (
          rt &&
          !rt.warming &&
          !rt.visible &&
          !rt.view.webContents.isDestroyed() &&
          details.webContentsId === rt.view.webContents.id &&
          ECO_BLOCKED_TYPES.has(details.resourceType)
        ) {
          return callback({ cancel: true });
        }
      }
      if (details.webContentsId !== undefined) {
        for (const platform of ['twitch', 'kick'] as const) {
          const streamWin = this.streamWindows.get(`${slotId}:${platform}`);
          if (
            streamWin &&
            !streamWin.isDestroyed() &&
            !streamWin.isVisible() &&
            streamWin.webContents.id === details.webContentsId
          ) {
            if (
              details.resourceType === 'font' ||
              STREAM_BLOCKED_DOMAINS.some((domain) => lowerUrl.includes(domain))
            ) {
              return callback({ cancel: true });
            }
            break;
          }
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

  clearSlotExtensionsCache(id: string): void {
    this.loadedExtensions.delete(id);
  }

  async syncExtensions(id: string): Promise<void> {
    const prev = this.extensionSyncLocks.get(id) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(() => this.runSyncExtensions(id))
      .finally(() => {
        if (this.extensionSyncLocks.get(id) === next) {
          this.extensionSyncLocks.delete(id);
        }
      });
    this.extensionSyncLocks.set(id, next);
    return next;
  }

  private async runSyncExtensions(id: string): Promise<void> {
    const slot = this.getSlot(id);
    if (!slot) return;
    const ses = session.fromPartition(partitionOf(id));
    let loadedMap = this.loadedExtensions.get(id);
    if (!loadedMap) {
      loadedMap = new Map<string, string>();
      this.loadedExtensions.set(id, loadedMap);
    }

    const desiredPaths = new Set((slot.extensions ?? []).filter((e) => e.enabled).map((e) => e.path));
    for (const [extPath, extId] of [...loadedMap.entries()]) {
      if (!desiredPaths.has(extPath)) {
        try {
          ses.extensions.removeExtension(extId);
        } catch {
          // Ignore if already unloaded.
        }
        loadedMap.delete(extPath);
      }
    }

    for (const ext of slot.extensions ?? []) {
      if (!ext.enabled || loadedMap.has(ext.path)) continue;
      const existing = ses.extensions.getAllExtensions().find((item) => item.path === ext.path);
      if (existing) {
        loadedMap.set(ext.path, existing.id);
        continue;
      }
      try {
        const loaded = await ses.extensions.loadExtension(ext.path, { allowFileAccess: true });
        loadedMap.set(ext.path, loaded.id);
      } catch {
        this.onLog('crash', slot.name, `Falha ao carregar extensão "${ext.name}"`);
      }
    }
  }

  private injectScripts(id: string, wc: WebContents): void {
    const slot = this.getSlot(id);
    const enabledScripts = (slot?.scripts ?? []).filter((s) => s.enabled);
    if (enabledScripts.length === 0 || wc.isDestroyed()) return;
    for (const script of enabledScripts) {
      try {
        const code = fs.readFileSync(script.path, 'utf8');
        if (code.trim()) {
          void wc.executeJavaScript(code, true).catch(() => {});
        }
      } catch {
        if (slot) this.onLog('crash', slot.name, `Falha ao ler script "${script.name}"`);
      }
    }
  }

  start(id: string): void {
    const slot = this.getSlot(id);
    if (!slot || this.runtimes.has(id) || this.win.isDestroyed()) return;

    const partition = partitionOf(id);
    this.prepareSession(id, partition);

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
      reconnectTimer: null,
      reconnectAttempts: 0,
      lastReconnectAt: 0,
      ecoCssKey: null,
      ecoCssApplied: false,
      ecoCssGen: 0,
      snapW: 0,
      snapH: 0,
      cpuPercent: 0,
      memoryMB: 0,
    };
    this.runtimes.set(id, rt);

    const wc = view.webContents;
    wc.setAudioMuted(this.isMuted(slot));
    wc.setZoomFactor(this.getEffectiveZoom(slot));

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
      this.startWarmupTimer(id, rt);
    };

    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      if (rt.warmTimer) clearTimeout(rt.warmTimer);
      if (rt.reconnectTimer) {
        clearTimeout(rt.reconnectTimer);
        rt.reconnectTimer = null;
      }
      rt.warming = true;
      rt.ecoCssKey = null;
      rt.ecoCssApplied = false;
      rt.ecoCssGen++;
      this.applyEco(id);
    });
    wc.on('dom-ready', () => {
      if (this.runtimes.get(id) !== rt || wc.isDestroyed()) return;
      if (wc.getURL().toLowerCase().includes('pokeidle')) {
        void wc.insertCSS(POKEIDLE_DARK_BG_CSS).catch(() => {});
      }
      this.injectScripts(id, wc);
    });
    wc.on('did-finish-load', () => {
      if (!wc.getURL().startsWith('chrome-error://')) {
        rt.reconnectAttempts = 0;
      }
      this.applyEco(id);
      coolDown();
    });
    wc.on('did-fail-load', (_event, errorCode, _text, _url, isMainFrame) => {
      if (!isMainFrame) return;
      coolDown();
      if (errorCode !== -3 && this.getSettings().autoReconnect) {
        this.scheduleReconnect(id, rt, 'Falha de conexão; reconectando automaticamente');
      }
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
      if (rt.reconnectTimer) {
        clearTimeout(rt.reconnectTimer);
        rt.reconnectTimer = null;
      }
      this.onLog('crash', slot.name, 'Processo travou; recarregando automaticamente');
      this.onChange();
      setTimeout(() => {
        if (this.runtimes.get(id) === rt && !wc.isDestroyed()) {
          this.reload(id, 'Recarregando após crash');
        }
      }, 2500);
    });

    void Promise.all([this.applyProxy(id), this.syncExtensions(id)]).finally(() => {
      if (this.runtimes.get(id) === rt && !wc.isDestroyed()) {
        wc.loadURL(slot.url).catch(() => {});
      }
    });
    this.syncStream(id);
    this.syncReconnectTimer();
    this.onLog('start', slot.name, 'Conta iniciada');
    this.refresh();
    this.onChange();
  }

  stop(id: string): void {
    const rt = this.runtimes.get(id);
    if (!rt) return;
    const slot = this.getSlot(id);
    if (rt.warmTimer) clearTimeout(rt.warmTimer);
    if (rt.reconnectTimer) clearTimeout(rt.reconnectTimer);
    const resumeTimer = this.resumeReloadTimers.get(id);
    if (resumeTimer) {
      clearTimeout(resumeTimer);
      this.resumeReloadTimers.delete(id);
    }
    this.runtimes.delete(id);
    this.rects.delete(id);
    if (this.snapshots.delete(id)) this.emitSnapshots();
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(rt.view);
    if (!rt.view.webContents.isDestroyed()) rt.view.webContents.close();
    this.closeStream(`${id}:twitch`);
    this.closeStream(`${id}:kick`);
    this.ensureStreamCheckTimer();
    this.syncReconnectTimer();
    if (slot) this.onLog('stop', slot.name, 'Conta parada (0% CPU/RAM)');
    this.syncEcoTimer();
    this.onChange();
  }

  stopAll(): void {
    if (this.ecoTimer) {
      clearInterval(this.ecoTimer);
      this.ecoTimer = null;
    }
    if (this.ecoResizeTimer) {
      clearTimeout(this.ecoResizeTimer);
      this.ecoResizeTimer = null;
    }
    this.ecoResizePending = false;
    if (this.streamCheckTimer) {
      clearInterval(this.streamCheckTimer);
      this.streamCheckTimer = null;
    }
    if (this.reconnectCheckTimer) {
      clearInterval(this.reconnectCheckTimer);
      this.reconnectCheckTimer = null;
    }
    for (const timer of this.resumeReloadTimers.values()) clearTimeout(timer);
    this.resumeReloadTimers.clear();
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
    const inflight = this.liveResolveInflight.get(platform);
    if (inflight) return inflight;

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
    this.streamTargetUrls.delete(key);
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
      title: `${label} - ${slotName}`,
      icon: getWindowIcon(),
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
          .then((key) => {
            if (created.isDestroyed() || created.webContents.isDestroyed()) return;
            if (gen === hiddenCssGen && !created.isVisible()) {
              hiddenCssKey = key;
            } else {
              void created.webContents.removeInsertedCSS(key).catch(() => {});
            }
          })
          .catch(() => {});
      } else {
        hiddenCssGen++;
        if (hiddenCssKey) {
          const key = hiddenCssKey;
          hiddenCssKey = null;
          void created.webContents.removeInsertedCSS(key).catch(() => {});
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
        this.streamTargetUrls.delete(key);
      }
    });
    this.streamWindows.set(key, created);
    this.streamTargetUrls.set(key, url);
    void this.applyProxy(id).finally(() => {
      if (!created.isDestroyed()) {
        void created.loadURL(url).catch(() => {});
      }
    });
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
      if (this.streamTargetUrls.get(key) !== url && !existing.isVisible()) {
        this.streamTargetUrls.set(key, url);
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
      const bounds = existing.getBounds();
      if (bounds.width < 800 || bounds.height < 500) {
        existing.setSize(960, 580);
      }
      existing.show();
      existing.focus();
    }
  }

  private scheduleReconnect(id: string, rt: RuntimeEntry, reason: string): void {
    if (rt.reconnectTimer || this.runtimes.get(id) !== rt) return;
    const delay = RECONNECT_BACKOFF_MS[Math.min(rt.reconnectAttempts, RECONNECT_BACKOFF_MS.length - 1)];
    rt.reconnectAttempts += 1;
    rt.reconnectTimer = setTimeout(() => {
      rt.reconnectTimer = null;
      if (this.runtimes.get(id) !== rt || rt.view.webContents.isDestroyed()) return;
      if (!this.getSettings().autoReconnect) return;
      if (!net.isOnline()) {
        this.scheduleReconnect(id, rt, reason);
        return;
      }
      rt.lastReconnectAt = Date.now();
      this.reload(id, reason);
    }, delay);
  }

  syncReconnectTimer(): void {
    const active = this.getSettings().autoReconnect && this.runtimes.size > 0;
    if (!active) {
      if (this.reconnectCheckTimer) {
        clearInterval(this.reconnectCheckTimer);
        this.reconnectCheckTimer = null;
      }
      return;
    }
    if (this.reconnectCheckTimer) return;
    this.reconnectCheckTimer = setInterval(() => {
      void this.checkDisconnectedSlots();
    }, RECONNECT_CHECK_INTERVAL_MS);
  }

  private async checkDisconnectedSlots(): Promise<void> {
    if (!this.getSettings().autoReconnect || !net.isOnline()) return;
    const now = Date.now();
    for (const [id, rt] of this.runtimes) {
      if (rt.loading || rt.reconnectTimer) continue;
      if (now - rt.lastReconnectAt < RECONNECT_COOLDOWN_MS) continue;
      const wc = rt.view.webContents;
      if (wc.isDestroyed()) continue;
      if (wc.getURL().startsWith('chrome-error://')) {
        rt.lastReconnectAt = now;
        this.reload(id, 'Reconexão automática (página em erro)');
        continue;
      }
      if (rt.warming) continue;
      try {
        const disconnected = (await wc.executeJavaScript(
          `(() => {
            const modal = document.querySelector('[role="dialog"], .modal, .swal2-popup');
            const text = (modal ? modal.innerText : '') || '';
            if (/desconectad[oa]|conex[aã]o perdida|connection lost|disconnected/i.test(text)) return true;
            return false;
          })()`,
          true,
        )) as boolean;
        if (disconnected && this.runtimes.get(id) === rt && !rt.loading) {
          rt.lastReconnectAt = Date.now();
          this.reload(id, 'Reconexão automática (queda detectada)');
        }
      } catch {
        // Ignore transient script errors during navigation.
      }
    }
  }

  reloadAllStaggered(reason: string, delayMs = 3000): void {
    for (const timer of this.resumeReloadTimers.values()) clearTimeout(timer);
    this.resumeReloadTimers.clear();
    const ids = [...this.runtimes.keys()];
    ids.forEach((id, index) => {
      const run = () => {
        this.resumeReloadTimers.delete(id);
        const rt = this.runtimes.get(id);
        if (!rt || rt.view.webContents.isDestroyed()) return;
        rt.lastReconnectAt = Date.now();
        this.reload(id, reason);
      };
      if (index === 0) {
        run();
        return;
      }
      this.resumeReloadTimers.set(id, setTimeout(run, index * delayMs));
    });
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

  private getEffectiveZoom(slot: Slot): number {
    return this.getViewMode() === 'focus' ? (slot.focusZoomFactor || 1) : (slot.zoomFactor || 1);
  }

  applyZoom(id?: string): void {
    const ids = id ? [id] : [...this.runtimes.keys()];
    for (const one of ids) {
      const rt = this.runtimes.get(one);
      const slot = this.getSlot(one);
      if (rt && slot && !rt.view.webContents.isDestroyed()) {
        rt.view.webContents.setZoomFactor(this.getEffectiveZoom(slot));
      }
    }
  }

  private syncEcoPageOptimizations(id: string, rt: RuntimeEntry, rafActive: boolean, cssActive: boolean): void {
    const wc = rt.view.webContents;
    if (wc.isDestroyed()) return;

    const intervalMs = rafActive ? ECO_RAF_INTERVAL_MS : 0;
    void wc
      .executeJavaScript(`${ECO_RAF_SCRIPT} if (window.__midgardEco) window.__midgardEco.intervalMs = ${intervalMs};`, true)
      .catch(() => {});

    if (cssActive && !rt.ecoCssApplied) {
      rt.ecoCssApplied = true;
      const gen = ++rt.ecoCssGen;
      void wc
        .insertCSS(ECO_REDUCED_MOTION_CSS)
        .then((key) => {
          if (this.runtimes.get(id) === rt && gen === rt.ecoCssGen && rt.ecoCssApplied && !wc.isDestroyed()) {
            rt.ecoCssKey = key;
          } else if (!wc.isDestroyed()) {
            void wc.removeInsertedCSS(key).catch(() => {});
          }
        })
        .catch(() => {
          if (this.runtimes.get(id) === rt && gen === rt.ecoCssGen) {
            rt.ecoCssApplied = false;
          }
        });
    } else if (!cssActive && rt.ecoCssApplied) {
      rt.ecoCssApplied = false;
      rt.ecoCssGen++;
      const key = rt.ecoCssKey;
      rt.ecoCssKey = null;
      if (key) void wc.removeInsertedCSS(key).catch(() => {});
    }
  }

  private startWarmupTimer(id: string, rt: RuntimeEntry, ms = WARMUP_MS): void {
    if (rt.warmTimer) clearTimeout(rt.warmTimer);
    rt.warmTimer = setTimeout(() => {
      rt.warmTimer = null;
      if (this.runtimes.get(id) !== rt) return;
      rt.warming = false;
      this.refresh();
      this.applyEco(id);
      this.onChange();
    }, ms);
  }

  warmAll(ms = WARMUP_MS): void {
    for (const [id, rt] of this.runtimes) {
      rt.warming = true;
      this.applyEco(id);
      this.startWarmupTimer(id, rt, ms);
    }
    this.refresh();
    this.onChange();
  }

  applyEco(id?: string): void {
    const ids = id ? [id] : [...this.runtimes.keys()];
    for (const one of ids) {
      const rt = this.runtimes.get(one);
      const slot = this.getSlot(one);
      if (!rt || !slot || rt.view.webContents.isDestroyed()) continue;
      const shouldThrottle = slot.ecoMode !== 'normal' && !rt.warming;
      rt.view.webContents.setBackgroundThrottling(shouldThrottle);
      this.syncEcoPageOptimizations(one, rt, shouldThrottle, shouldThrottle && !rt.visible);
      this.applyMute(one);
    }
  }

  private emitSnapshots(): void {
    this.onSnapshots?.(Object.fromEntries(this.snapshots));
  }

  private async captureViewImage(id: string, rt: RuntimeEntry, targetWidth: number, emit = true): Promise<boolean> {
    if (rt.view.webContents.isDestroyed() || rt.loading) return false;
    try {
      const img = await rt.view.webContents.capturePage();
      if (img.isEmpty()) return false;
      const size = img.getSize();
      const maxWidth = Math.max(320, Math.min(960, targetWidth));
      const scaled = size.width > maxWidth ? img.resize({ width: maxWidth }) : img;
      const dataUrl = `data:image/jpeg;base64,${scaled.toJPEG(75).toString('base64')}`;
      if (this.runtimes.get(id) === rt) {
        const bounds = rt.view.getBounds();
        rt.snapW = bounds.width;
        rt.snapH = bounds.height;
        this.snapshots.set(id, dataUrl);
        if (emit) this.emitSnapshots();
        return true;
      }
      return false;
    } catch {
      // Ignore transient capture errors during reload/navigation.
      return false;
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

  private getStaleEcoSnapshotIds(): Set<string> {
    const stale = new Set<string>();
    for (const [id, r] of this.rects.entries()) {
      if (!r.ecoPaused) continue;
      const rt = this.runtimes.get(id);
      if (
        rt &&
        !rt.loading &&
        !rt.warming &&
        this.snapshots.has(id) &&
        (Math.abs(r.width - rt.snapW) > 8 || Math.abs(r.height - rt.snapH) > 8)
      ) {
        stale.add(id);
      }
    }
    return stale;
  }

  private scheduleEcoResizeRefresh(): void {
    if (this.ecoResizeTimer) {
      clearTimeout(this.ecoResizeTimer);
      this.ecoResizeTimer = null;
    }
    if (!this.hostVisible) return;
    this.ecoResizeTimer = setTimeout(() => {
      this.ecoResizeTimer = null;
      if (!this.hostVisible) return;
      const stale = this.getStaleEcoSnapshotIds();
      if (stale.size > 0) void this.refreshEcoSnapshots(stale);
    }, ECO_RESIZE_DEBOUNCE_MS);
  }

  private syncViewBounds(rt: RuntimeEntry, rect: Pick<LayoutRect, 'x' | 'y' | 'width' | 'height'>): void {
    const nextKey = `${rect.x},${rect.y},${rect.width},${rect.height}`;
    if (rt.boundsKey !== nextKey) {
      rt.boundsKey = nextKey;
      rt.view.setBounds({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
    }
  }

  private async refreshEcoSnapshots(onlyIds?: Set<string>): Promise<void> {
    if (this.capturingEco) {
      if (onlyIds) this.ecoResizePending = true;
      return;
    }
    if (!this.hostVisible) return;
    this.capturingEco = true;
    let updated = false;
    try {
      const entries = [...this.rects.entries()].filter(
        ([id, r]) => r.ecoPaused && (!onlyIds || onlyIds.has(id)),
      );
      for (const [id] of entries) {
        if (!this.hostVisible) break;
        const rt = this.runtimes.get(id);
        const current = this.rects.get(id);
        if (!rt || !current || !current.ecoPaused || rt.loading || rt.warming || rt.view.webContents.isDestroyed()) continue;

        rt.view.webContents.setBackgroundThrottling(false);
        this.syncViewBounds(rt, current);
        if (!this.hostVisible || !this.rects.get(id)?.ecoPaused) continue;
        rt.view.setVisible(true);
        await new Promise((r) => setTimeout(r, 250));
        if (!this.hostVisible || !this.rects.get(id)?.ecoPaused) {
          if (!this.hostVisible || !this.rects.get(id)) {
            rt.visible = false;
            rt.view.setVisible(false);
          }
          continue;
        }
        if (await this.captureViewImage(id, rt, current.width, false)) updated = true;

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
      if (updated) this.emitSnapshots();
      this.capturingEco = false;
      if (this.ecoResizePending && this.hostVisible) {
        this.ecoResizePending = false;
        this.scheduleEcoResizeRefresh();
      }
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
    if (this.hostVisible && this.getStaleEcoSnapshotIds().size > 0) {
      this.scheduleEcoResizeRefresh();
    } else if (this.rects.size === 0 && this.ecoResizeTimer) {
      clearTimeout(this.ecoResizeTimer);
      this.ecoResizeTimer = null;
    }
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
      this.syncViewBounds(rt, latest);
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
    if (!this.hostVisible) {
      if (this.ecoResizeTimer) {
        clearTimeout(this.ecoResizeTimer);
        this.ecoResizeTimer = null;
      }
      this.ecoResizePending = false;
    }
    this.refresh();
    this.syncEcoTimer();
  }

  refresh(): void {
    for (const [id, rt] of this.runtimes) {
      const rect = this.hostVisible ? this.rects.get(id) : undefined;
      const shouldPauseEco = Boolean(rect?.ecoPaused && !rt.warming);
      if (rect && !shouldPauseEco) {
        this.syncViewBounds(rt, rect);
        if (!rt.visible) {
          rt.visible = true;
          rt.view.setVisible(true);
          this.applyEco(id);
        }
      } else if (rect && shouldPauseEco) {
        if (rt.visible) {
          rt.visible = false;
          void this.captureViewImage(id, rt, rect.width).finally(() => {
            const latest = this.rects.get(id);
            if (!this.hostVisible || !latest || (latest.ecoPaused && !rt.warming)) {
              rt.view.setVisible(false);
              this.applyEco(id);
            }
          });
        } else {
          this.scheduleInitialSnapshot(id, rt);
        }
      } else if (rt.visible) {
        rt.visible = false;
        this.applyEco(id);
        const width = rt.view.getBounds().width || 640;
        void this.captureViewImage(id, rt, width).finally(() => {
          const latest = this.rects.get(id);
          if (!this.hostVisible || !latest || latest.ecoPaused) {
            rt.view.setVisible(false);
          }
        });
      } else if (this.capturingEco) {
        rt.view.setVisible(false);
      }
    }
  }
}
