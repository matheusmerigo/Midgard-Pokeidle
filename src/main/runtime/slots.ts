import fs from 'node:fs';
import path from 'node:path';
import {
  BrowserWindow,
  type NativeImage,
  nativeImage,
  net,
  powerMonitor,
  screen,
  session,
  type WebContents,
  WebContentsView,
} from 'electron';
import type {
  ActivityLogItem,
  LayoutRect,
  Settings,
  Slot,
  SlotOverviewInfo,
  SlotRuntime,
  SlotStreamStatus,
  StreamHubSelection,
  StreamPlatform,
  ViewMode,
} from '../../shared/types';
import { allowedPopup, allowedStorageOrigin, streamOrigin } from './origins';
import {
  BOUNDS_SETTLE_MS,
  isRuntimeGeometrySettled,
  isRuntimeViewSettled,
  normalizeLayoutBounds,
  VISIBLE_SETTLE_MS,
  ZOOM_SETTLE_MS,
} from './slotGeometry';
import { type HubRect, StreamManager } from './streams';

// [Types & Constants]

const VIEW_BACKGROUND = '#0A0A0A';

function hasGameFrame(image: NativeImage): boolean {
  if (image.isEmpty()) return false;
  // Chromium can return a full-size black surface while the window is being hidden.
  const pixels = image.resize({ width: 16, height: 16, quality: 'good' }).toBitmap();
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] && Math.max(pixels[i] ?? 0, pixels[i + 1] ?? 0, pixels[i + 2] ?? 0) > 12) return true;
  }
  return false;
}

// A stalled renderer must not hold the entire snapshot queue.
async function withCaptureDeadline<T>(operation: Promise<T>, timeoutMs: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

let cachedWindowIcon: NativeImage | null = null;
function getWindowIcon(): NativeImage {
  if (!cachedWindowIcon) {
    cachedWindowIcon = nativeImage.createFromPath(path.resolve(__dirname, '../../assets/avatar.png'));
  }
  return cachedWindowIcon;
}
let cachedLogoDataUrl: string | null = null;
function getLogoDataUrl(): string {
  if (cachedLogoDataUrl !== null) return cachedLogoDataUrl;
  try {
    const buf = fs.readFileSync(path.resolve(__dirname, '../../assets/logo.png'));
    cachedLogoDataUrl = `data:image/png;base64,${buf.toString('base64')}`;
  } catch {
    cachedLogoDataUrl = '';
  }
  return cachedLogoDataUrl;
}
function escapeHtml(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
// Warmup prevents anti-bot/login timers from failing right after initial load.
const WARMUP_MS = 15_000;
const GAME_READY_SETTLE_MS = 1_000;
const RECONNECT_BACKOFF_MS = [15_000, 30_000, 60_000];
const RECONNECT_CHECK_INTERVAL_MS = 60_000;
const RECONNECT_COOLDOWN_MS = 60_000;
const RECONNECT_MAX_ATTEMPTS = 10;
const CRASH_BACKOFF_MS = [2_500, 10_000, 30_000] as const;
const CRASH_WINDOW_MS = 120_000;
const CRASH_MAX_IN_WINDOW = 5;
const UNRESPONSIVE_RELOAD_MS = 15_000;
const ECO_MODE_SNAPSHOT_COOLDOWN_MS = 5_000;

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
const ECO_AFK_IDLE_SECONDS = 120;
const ECO_RESIZE_DEBOUNCE_MS = 300;
const ECO_RAF_VISIBLE_INTERVAL_MS = 33; // ~30 FPS cap while visible in Eco mode after warmup.
const ECO_RAF_HIDDEN_INTERVAL_MS = 67; // ~15 FPS cap while hidden in background in Eco mode.
const ECO_REDUCED_MOTION_CSS =
  '*, *::before, *::after { animation-duration: 0.001ms !important; animation-iteration-count: 1 !important; transition-duration: 0.001ms !important; scroll-behavior: auto !important; }';
const POKEIDLE_DARK_BG_CSS = 'html, body { background-color: #0A0A0A !important; }';

// Idempotent main-world rAF throttle sharing one timer and one native rAF per frame.
const ECO_RAF_SCRIPT = `
  (() => {
    if (!window.__midgardEco) {
      const nativeRaf = window.requestAnimationFrame.bind(window);
      const nativeCancel = window.cancelAnimationFrame.bind(window);
      const queue = new Map();
      const state = { intervalMs: 0 };
      let timerId = null;
      let rafId = null;
      let lastRun = 0;
      let nextId = -1;

      const flush = (ts) => {
        rafId = null;
        lastRun = ts;
        const ids = Array.from(queue.keys());
        for (let i = 0; i < ids.length; i++) {
          const id = ids[i];
          const cb = queue.get(id);
          if (!cb) continue;
          queue.delete(id);
          try {
            cb(ts);
          } catch (err) {
            console.error(err);
          }
        }
        if (queue.size > 0) schedule();
      };

      const schedule = () => {
        if (timerId !== null || rafId !== null || queue.size === 0) return;
        const wait = Math.max(0, state.intervalMs - (performance.now() - lastRun));
        timerId = window.setTimeout(() => {
          timerId = null;
          if (queue.size === 0) return;
          rafId = nativeRaf(flush);
        }, wait);
      };

      window.requestAnimationFrame = (cb) => {
        if (state.intervalMs <= 0) return nativeRaf(cb);
        const id = nextId--;
        queue.set(id, cb);
        schedule();
        return id;
      };

      window.cancelAnimationFrame = (id) => {
        if (queue.delete(id)) {
          if (queue.size === 0) {
            if (timerId !== null) {
              window.clearTimeout(timerId);
              timerId = null;
            }
            if (rafId !== null) {
              nativeCancel(rafId);
              rafId = null;
            }
          }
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

function detectStreamPlatformUrl(rawUrl: string): { platform: StreamPlatform; url: string } | null {
  const platform = streamOrigin(rawUrl);
  return platform ? { platform, url: rawUrl } : null;
}

type SlotPhase = 'starting' | 'running' | 'reloading' | 'crash-paused' | 'stopping';

interface RuntimeEntry {
  phase: SlotPhase;
  view: WebContentsView;
  loading: boolean;
  crashed: boolean;
  warming: boolean;
  visible: boolean;
  visibleSince: number;
  boundsKey: string;
  layoutGeneration: number;
  warmTimer: ReturnType<typeof setTimeout> | null;
  previewTimer?: ReturnType<typeof setTimeout>;
  ecoModeSnapTimer?: ReturnType<typeof setTimeout>;
  ecoModeSnapPending?: boolean;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  crashReloadTimer: ReturnType<typeof setTimeout> | null;
  unresponsiveTimer: ReturnType<typeof setTimeout> | null;
  crashTimestamps: number[];
  reconnectAttempts: number;
  lastReconnectAt: number;
  ecoCssKey: string | null;
  ecoCssApplied: boolean;
  ecoCssGen: number;
  ecoAnimsPaused: boolean;
  ecoRafIntervalMs: number | null;
  snapW: number;
  snapH: number;
  snapBitmap?: Buffer;
  zoomChangedAt: number;
  boundsChangedAt: number;
  cpuPercent: number;
  memoryMB: number;
}

interface SlotsOptions {
  win: BrowserWindow;
  userDataDir?: string;
  getSlot: (id: string) => Slot | null;
  getSettings: () => Settings;
  getViewMode: () => ViewMode;
  isMuted: (slot: Slot) => boolean;
  onChange: () => void;
  onFocus?: (id: string) => void;
  onSnapshots?: (snapshots: Record<string, string | null>) => void;
  onOpenStreamFromGame?: (slotId: string, platform: StreamPlatform, url: string) => void;
  onLog: (type: ActivityLogItem['type'], slotName: string, message: string) => void;
  onProcessCrash?: (target: string, reason: string, exitCode: number) => void;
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
  private readonly onSnapshots?: (snapshots: Record<string, string | null>) => void;
  private readonly onOpenStreamFromGame?: (slotId: string, platform: StreamPlatform, url: string) => void;
  private readonly onLog: SlotsOptions['onLog'];
  private readonly onProcessCrash?: SlotsOptions['onProcessCrash'];

  private readonly runtimes = new Map<string, RuntimeEntry>();
  private readonly streams: StreamManager;
  private reconnectCheckTimer: ReturnType<typeof setInterval> | null = null;
  private readonly reloadQueue: Array<{ id: string; reason: string }> = [];
  private reloadQueueTimer: ReturnType<typeof setTimeout> | null = null;
  private lastQueuedReloadAt = 0;
  private rects = new Map<string, LayoutRect>();
  private readonly snapshotChanges = new Map<string, string | null>();
  private readonly sniperWindows = new Map<string, BrowserWindow>();
  private readonly overviewData = new Map<string, SlotOverviewInfo>();
  private readonly startedAtMap = new Map<string, number>();
  private overviewActive = false;
  private readonly snapshots = new Map<string, string>();
  private readonly loadedExtensions = new Map<string, Map<string, string>>();
  private readonly extensionSyncLocks = new Map<string, Promise<void>>();
  private ecoTimer: ReturnType<typeof setInterval> | null = null;
  private ecoResizeTimer: ReturnType<typeof setTimeout> | null = null;
  private ecoResizePending = false;
  private capturingEco = false;
  private hostVisible = true;
  private restoreGeneration = 0;
  private layoutScale = 0;
  private preparingHide = false;
  private readonly preparedPartitions = new Set<string>();

  constructor(opts: SlotsOptions) {
    this.win = opts.win;
    this.hostVisible = opts.win.isVisible() && !opts.win.isMinimized();
    this.getSlot = opts.getSlot;
    this.getSettings = opts.getSettings;
    this.getViewMode = opts.getViewMode;
    this.isMuted = opts.isMuted;
    this.onChange = opts.onChange;
    this.onFocus = opts.onFocus;
    this.onSnapshots = opts.onSnapshots;
    this.onOpenStreamFromGame = opts.onOpenStreamFromGame;
    this.onLog = opts.onLog;
    this.onProcessCrash = opts.onProcessCrash;
    this.streams = new StreamManager({
      hostWin: this.win,
      getSlot: this.getSlot,
      getSettings: this.getSettings,
      isSlotRunning: (id) => this.runtimes.has(id),
      getRunningIds: () => [...this.runtimes.keys()],
      preparePartition: (slotId, partition) => this.prepareSession(slotId, partition),
      partitionOf,
      getWindowIcon,
      onChange: this.onChange,
      onLog: this.onLog,
      onProcessCrash: this.onProcessCrash,
    });
  }

  private liveWc(rt?: RuntimeEntry): WebContents | null {
    const wc = rt?.view.webContents;
    return wc && !wc.isDestroyed() ? wc : null;
  }

  private setPhase(id: string, rt: RuntimeEntry, next: SlotPhase): boolean {
    if (this.runtimes.get(id) !== rt) return false;
    if (rt.phase === 'stopping' && next !== 'stopping') return false;
    rt.phase = next;
    return true;
  }

  getStreamStatus(allSlots: Slot[]): Record<string, SlotStreamStatus> {
    return this.streams.getStatusSnapshot(allSlots);
  }

  refreshStreamAuth(id: string): Promise<void> {
    return this.streams.refreshAuth(id).then(() => {});
  }

  clearSlotStreamAuth(id: string): void {
    this.streams.clearAuthCache(id);
  }

  resetStreamCrashState(slotId: string, streamId?: string): void {
    this.streams.resetCrashState(slotId, streamId);
  }

  isRunning(id: string): boolean {
    return this.runtimes.has(id);
  }

  getRunningCount(): number {
    return this.runtimes.size;
  }

  isLoading(id: string): boolean {
    return Boolean(this.runtimes.get(id)?.loading);
  }

  isWarming(id: string): boolean {
    return Boolean(this.runtimes.get(id)?.warming);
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
      const wc = this.liveWc(rt);
      if (wc) out.set(id, wc.getOSProcessId());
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
    const getSlotOrigin = (): string => {
      const slot = this.getSlot(slotId);
      if (!slot) return '';
      try {
        return new URL(slot.url).origin;
      } catch {
        return '';
      }
    };
    const isAllowedPermission = (permission: string, requestingUrl: string, isMainFrame = true): boolean => {
      if (!ALLOWED_PERMISSIONS.has(permission)) return false;
      let reqOrigin = '';
      try {
        const parsed = new URL(requestingUrl);
        reqOrigin = parsed.origin;
      } catch {
        return false;
      }
      const slotOrigin = getSlotOrigin();
      const isSlotOrigin = Boolean(slotOrigin && reqOrigin === slotOrigin);
      const isStreamHost = !!streamOrigin(requestingUrl);

      if (permission === 'notifications') {
        return isMainFrame !== false && isSlotOrigin;
      }
      if (
        permission === 'pointerLock' ||
        permission === 'clipboard-sanitized-write' ||
        permission === 'fullscreen'
      ) {
        return isSlotOrigin || isStreamHost;
      }
      if (permission === 'storage-access' || permission === 'top-level-storage-access') {
        return isSlotOrigin || isStreamHost || allowedStorageOrigin(reqOrigin);
      }
      return false;
    };

    ses.setPermissionRequestHandler((wc, permission, done, details) => {
      const requestingUrl = details?.requestingUrl || wc?.getURL() || '';
      const isMainFrame = details?.isMainFrame !== false;
      return done(isAllowedPermission(permission, requestingUrl, isMainFrame));
    });
    ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
      const targetUrl = requestingOrigin || details?.requestingUrl || wc?.getURL() || '';
      const isMainFrame = details?.isMainFrame !== false;
      return isAllowedPermission(permission, targetUrl, isMainFrame);
    });

    // Eco mode blocks known trackers/ads and non-essential media/fonts while hidden.
    ses.webRequest.onBeforeRequest((details, callback) => {
      const lowerUrl = details.url.toLowerCase();
      const slot = this.getSlot(slotId);
      if (slot && slot.ecoMode !== 'normal') {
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
      if (
        details.webContentsId !== undefined &&
        this.streams.shouldBlockRequest(slotId, details.webContentsId, details.resourceType, lowerUrl)
      ) {
        return callback({ cancel: true });
      }
      return callback({ cancel: false });
    });
  }

  // [Extensions & Scripts]
  async unloadSlotExtensions(id: string): Promise<void> {
    const prev = this.extensionSyncLocks.get(id) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(() => {
        const ses = session.fromPartition(partitionOf(id));
        const tracked = this.loadedExtensions.get(id);
        const idsToRemove = new Set<string>();
        if (tracked) {
          for (const extId of tracked.values()) idsToRemove.add(extId);
        }
        try {
          for (const ext of ses.extensions.getAllExtensions()) {
            idsToRemove.add(ext.id);
          }
        } catch {
          // Ignore if session extensions API is unavailable.
        }
        for (const extId of idsToRemove) {
          try {
            ses.extensions.removeExtension(extId);
          } catch {
            // Ignore already removed extension.
          }
        }
        this.loadedExtensions.delete(id);
      })
      .finally(() => {
        if (this.extensionSyncLocks.get(id) === next) {
          this.extensionSyncLocks.delete(id);
        }
      });
    this.extensionSyncLocks.set(id, next);
    return next;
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
        const loaded = await ses.extensions.loadExtension(ext.path, { allowFileAccess: false });
        loadedMap.set(ext.path, loaded.id);
      } catch {
        this.onLog('crash', slot.name, `Falha ao carregar extensão "${ext.name}"`);
      }
    }
  }

  private injectScripts(id: string, rt: RuntimeEntry, wc: WebContents): void {
    const slot = this.getSlot(id);
    const enabledScripts = (slot?.scripts ?? []).filter((s) => s.enabled);
    if (!slot || enabledScripts.length === 0 || wc.isDestroyed()) return;
    let allowedOrigin = '';
    try {
      allowedOrigin = new URL(slot.url).origin;
    } catch {
      return;
    }
    const matchesOrigin = () => {
      try {
        return new URL(wc.getURL()).origin === allowedOrigin;
      } catch {
        return false;
      }
    };
    if (!matchesOrigin()) return;

    for (const script of enabledScripts) {
      void fs.promises
        .readFile(script.path, 'utf8')
        .then((code) => {
          if (this.runtimes.get(id) === rt && !wc.isDestroyed() && matchesOrigin() && code.trim()) {
            void wc.executeJavaScript(code, true).catch(() => {});
          }
        })
        .catch(() => {
          this.onLog('crash', slot.name, `Falha ao ler script "${script.name}"`);
        });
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
        preload: path.resolve(__dirname, '../preload/game.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    view.setBackgroundColor(VIEW_BACKGROUND);
    view.setBorderRadius(0);
    view.setVisible(false);
    view.setBounds({ x: 0, y: 0, width: 1024, height: 640 });
    this.win.contentView.addChildView(view);

    const rt: RuntimeEntry = {
      phase: 'starting',
      view,
      loading: true,
      crashed: false,
      warming: true,
      visible: false,
      visibleSince: 0,
      layoutGeneration: 0,
      boundsKey: '',
      warmTimer: null,
      reconnectTimer: null,
      crashReloadTimer: null,
      unresponsiveTimer: null,
      crashTimestamps: [],
      reconnectAttempts: 0,
      lastReconnectAt: 0,
      ecoCssKey: null,
      ecoCssApplied: false,
      ecoCssGen: 0,
      ecoAnimsPaused: false,
      ecoRafIntervalMs: null,
      snapW: 0,
      snapH: 0,
      zoomChangedAt: 0,
      boundsChangedAt: 0,
      cpuPercent: 0,
      memoryMB: 0,
    };
    this.runtimes.set(id, rt);

    const wc = view.webContents;
    wc.setAudioMuted(this.isMuted(slot));
    wc.setZoomFactor(this.getEffectiveZoom(slot));

    wc.setWindowOpenHandler(({ url }) => {
      if (!isHttpUrl(url)) return { action: 'deny' };
      const streamMatch = detectStreamPlatformUrl(url);
      if (streamMatch && this.onOpenStreamFromGame) {
        this.onOpenStreamFromGame(id, streamMatch.platform, streamMatch.url);
        return { action: 'deny' };
      }
      const currentSlot = this.getSlot(id);
      if (!currentSlot || !allowedPopup(url, currentSlot.url)) return { action: 'deny' };
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          title: 'Midgard',
          icon: getWindowIcon(),
          autoHideMenuBar: true,
          backgroundColor: VIEW_BACKGROUND,
          webPreferences: {
            partition,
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
      if (rt.crashReloadTimer) {
        clearTimeout(rt.crashReloadTimer);
        rt.crashReloadTimer = null;
      }
      if (rt.unresponsiveTimer) {
        clearTimeout(rt.unresponsiveTimer);
        rt.unresponsiveTimer = null;
      }
      rt.warming = true;
      rt.ecoCssKey = null;
      rt.ecoCssApplied = false;
      rt.ecoCssGen++;
      rt.ecoRafIntervalMs = null;
      this.applyEco(id);
    });
    const syncZoom = () => {
      if (this.runtimes.get(id) === rt && !wc.isDestroyed()) this.applyZoom(id);
    };
    wc.on('did-navigate', syncZoom);
    wc.on('dom-ready', () => {
      if (this.runtimes.get(id) !== rt || wc.isDestroyed()) return;
      this.applyZoom(id);
      if (wc.getURL().toLowerCase().includes('pokeidle')) {
        void wc.insertCSS(POKEIDLE_DARK_BG_CSS).catch(() => {});
      }
      this.injectScripts(id, rt, wc);
    });
    wc.on('did-finish-load', () => {
      if (this.runtimes.get(id) !== rt || wc.isDestroyed()) return;
      this.applyZoom(id);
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
      this.setPhase(id, rt, 'running');
      this.onChange();
      if (!rt.warming && this.hostVisible && this.rects.get(id)?.ecoPaused) {
        this.scheduleEcoRefresh();
      }
      this.scheduleFirstPreview(id, rt);
    });
    wc.on('unresponsive', () => {
      if (this.runtimes.get(id) !== rt || rt.phase === 'stopping' || rt.unresponsiveTimer) return;
      this.onLog('crash', slot.name, 'Aba sem resposta; aguardando recuperação');
      rt.unresponsiveTimer = setTimeout(() => {
        rt.unresponsiveTimer = null;
        if (this.runtimes.get(id) === rt && this.liveWc(rt) && rt.phase !== 'stopping') {
          this.reload(id, 'Recarregando aba congelada');
        }
      }, UNRESPONSIVE_RELOAD_MS);
    });
    wc.on('responsive', () => {
      if (this.runtimes.get(id) !== rt || !rt.unresponsiveTimer) return;
      clearTimeout(rt.unresponsiveTimer);
      rt.unresponsiveTimer = null;
      this.onLog('start', slot.name, 'Aba voltou a responder');
    });
    wc.on('render-process-gone', (_event, details) => {
      if (this.runtimes.get(id) !== rt || rt.phase === 'stopping') return;
      rt.loading = false;
      rt.crashed = true;
      if (rt.reconnectTimer) {
        clearTimeout(rt.reconnectTimer);
        rt.reconnectTimer = null;
      }
      if (rt.unresponsiveTimer) {
        clearTimeout(rt.unresponsiveTimer);
        rt.unresponsiveTimer = null;
      }
      const reason = details?.reason ?? 'unknown';
      const exitCode = details?.exitCode ?? -1;
      this.onProcessCrash?.(slot.name, reason, exitCode);
      const now = Date.now();
      rt.crashTimestamps = rt.crashTimestamps.filter((ts) => now - ts < CRASH_WINDOW_MS);
      rt.crashTimestamps.push(now);
      if (rt.crashTimestamps.length >= CRASH_MAX_IN_WINDOW) {
        this.setPhase(id, rt, 'crash-paused');
        this.onLog(
          'crash',
          slot.name,
          `Múltiplas quedas seguidas (${reason}); recarregamento automático pausado`,
        );
        this.onChange();
        return;
      }
      this.setPhase(id, rt, 'reloading');
      const delay =
        CRASH_BACKOFF_MS[Math.min(rt.crashTimestamps.length - 1, CRASH_BACKOFF_MS.length - 1)] ??
        CRASH_BACKOFF_MS[0];
      this.onLog(
        'crash',
        slot.name,
        `Processo travou (${reason}); recarregando em ${Math.round(delay / 1000)}s`,
      );
      this.onChange();
      if (!rt.crashReloadTimer) {
        rt.crashReloadTimer = setTimeout(() => {
          rt.crashReloadTimer = null;
          if (this.runtimes.get(id) === rt && this.liveWc(rt) && rt.phase !== 'stopping') {
            this.reload(id, 'Recarregando após crash');
          }
        }, delay);
      }
    });

    void this.syncExtensions(id).finally(() => {
      if (this.runtimes.get(id) === rt && !wc.isDestroyed()) {
        wc.loadURL(slot.url).catch(() => {});
      }
    });
    this.syncStream(id);
    void this.streams.refreshAuth(id);
    this.syncReconnectTimer();
    this.onLog('start', slot.name, 'Conta iniciada');
    this.refresh();
    this.onChange();
  }

  stop(id: string): void {
    const rt = this.runtimes.get(id);
    if (!rt) {
      // Login views can exist before the game is started.
      this.streams.closeSlot(id);
      return;
    }
    this.setPhase(id, rt, 'stopping');
    const sniperWin = this.sniperWindows.get(id);
    if (sniperWin && !sniperWin.isDestroyed()) sniperWin.close();
    this.sniperWindows.delete(id);
    this.overviewData.delete(id);
    this.startedAtMap.delete(id);
    const slot = this.getSlot(id);
    if (rt.warmTimer) clearTimeout(rt.warmTimer);
    if (rt.previewTimer) clearTimeout(rt.previewTimer);
    if (rt.ecoModeSnapTimer) clearTimeout(rt.ecoModeSnapTimer);
    if (rt.reconnectTimer) clearTimeout(rt.reconnectTimer);
    if (rt.crashReloadTimer) {
      clearTimeout(rt.crashReloadTimer);
      rt.crashReloadTimer = null;
    }
    if (rt.unresponsiveTimer) {
      clearTimeout(rt.unresponsiveTimer);
      rt.unresponsiveTimer = null;
    }
    for (let i = this.reloadQueue.length - 1; i >= 0; i -= 1) {
      if (this.reloadQueue[i]?.id === id) this.reloadQueue.splice(i, 1);
    }
    this.runtimes.delete(id);
    this.rects.delete(id);
    if (this.snapshots.delete(id)) {
      this.snapshotChanges.set(id, null);
      this.emitSnapshots();
    }
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(rt.view);
    const wc = this.liveWc(rt) ?? rt.view.webContents;
    if (wc && !wc.isDestroyed()) {
      wc.removeAllListeners();
      wc.stop();
      (wc as { close?: (opts?: { waitForBeforeUnload?: boolean }) => void }).close?.({
        waitForBeforeUnload: false,
      });
      if (!wc.isDestroyed()) {
        (wc as { destroy?: () => void }).destroy?.();
      }
    }
    this.streams.closeSlot(id);
    this.streams.ensureCheckTimer();
    this.syncReconnectTimer();
    if (slot) this.onLog('stop', slot.name, 'Conta parada');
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
    if (this.reconnectCheckTimer) {
      clearInterval(this.reconnectCheckTimer);
      this.reconnectCheckTimer = null;
    }
    if (this.reloadQueueTimer) {
      clearTimeout(this.reloadQueueTimer);
      this.reloadQueueTimer = null;
    }
    this.reloadQueue.length = 0;
    for (const id of [...this.runtimes.keys()]) this.stop(id);
    for (const sniperWin of this.sniperWindows.values()) {
      if (!sniperWin.isDestroyed()) sniperWin.close();
    }
    this.sniperWindows.clear();
    this.streams.closeAll();
  }

  syncAllStreams(): void {
    this.streams.syncAll();
  }

  syncStream(id: string): void {
    this.streams.syncSlot(id);
    this.streams.ensureCheckTimer();
  }

  setStreamHubView(
    hubWin: BrowserWindow | null,
    slotId: string | null,
    selection: StreamHubSelection | null,
    rect: HubRect | null,
  ): void {
    this.streams.setHubView(hubWin, slotId, selection, rect);
  }

  controlStreamHubView(
    slotId: string,
    selection: StreamHubSelection,
    action: 'back' | 'reload' | 'home',
  ): void {
    this.streams.controlHubView(slotId, selection, action);
  }

  clearStreamHubView(): void {
    this.streams.clearHubView();
  }

  setConnectionsContext(visible: boolean, slotId?: string | null): void {
    this.streams.setConnectionsContext(visible, slotId);
  }

  // [Auto Reconnect]

  private scheduleReconnect(id: string, rt: RuntimeEntry, reason: string): void {
    if (rt.reconnectTimer || this.runtimes.get(id) !== rt) return;
    if (rt.reconnectAttempts >= RECONNECT_MAX_ATTEMPTS) return;
    const delay =
      RECONNECT_BACKOFF_MS[Math.min(rt.reconnectAttempts, RECONNECT_BACKOFF_MS.length - 1)] ??
      RECONNECT_COOLDOWN_MS;
    rt.reconnectAttempts += 1;
    rt.reconnectTimer = setTimeout(() => {
      rt.reconnectTimer = null;
      const wc = this.liveWc(rt);
      if (this.runtimes.get(id) !== rt || !wc) return;
      if (!this.getSettings().autoReconnect) return;
      if (!net.isOnline()) {
        this.scheduleReconnect(id, rt, reason);
        return;
      }
      rt.lastReconnectAt = Date.now();
      this.enqueueReload(id, reason);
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
      if (rt.loading || rt.reconnectTimer || rt.phase === 'crash-paused' || rt.phase === 'stopping') continue;
      if (now - rt.lastReconnectAt < RECONNECT_COOLDOWN_MS) continue;
      const wc = this.liveWc(rt);
      if (!wc) continue;
      const url = wc.getURL();
      if (url.includes('#desafio-humano')) continue;
      if (url.startsWith('chrome-error://')) {
        rt.lastReconnectAt = now;
        this.enqueueReload(id, 'Reconexão automática (página em erro)');
        continue;
      }
      if (rt.warming) continue;
      try {
        const disconnected = await withCaptureDeadline(
          wc.executeJavaScript(
            `(() => {
            const challenge = document.querySelector('#desafio-humano');
            if (challenge && !challenge.classList.contains('hidden')) return false;
            const modal = document.querySelector('[role="dialog"], .modal, .swal2-popup');
            const text = (modal ? modal.innerText : '') || '';
            if (/outra sess[aã]o|sess[aã]o.*outro|conectad[oa] em outro|another (session|device|location)|logged in elsewhere/i.test(text)) {
              return false;
            }
            if (/desconectad[oa]|conex[aã]o perdida|connection lost|disconnected/i.test(text)) return true;
            return false;
          })()`,
            true,
          ) as Promise<boolean>,
          3000,
        );
        if (disconnected && this.runtimes.get(id) === rt && !rt.loading) {
          rt.lastReconnectAt = Date.now();
          this.reload(id, 'Reconexão automática (queda detectada)');
        }
      } catch {
        // Ignore transient script errors during navigation.
      }
    }
  }

  enqueueReload(id: string, reason: string, minGapMs = 2500): void {
    const rt = this.runtimes.get(id);
    if (!rt || !this.liveWc(rt) || rt.phase === 'crash-paused' || rt.phase === 'stopping') return;
    const existing = this.reloadQueue.find((item) => item.id === id);
    if (existing) {
      existing.reason = reason;
    } else {
      this.reloadQueue.push({ id, reason });
    }
    this.drainReloadQueue(minGapMs);
  }

  private drainReloadQueue(minGapMs: number): void {
    if (this.reloadQueueTimer || this.reloadQueue.length === 0) return;
    const elapsed = Date.now() - this.lastQueuedReloadAt;
    const waitMs =
      elapsed >= minGapMs ? 0 : Math.max(200, minGapMs - elapsed + Math.floor(Math.random() * 1200));

    const step = () => {
      this.reloadQueueTimer = null;
      const next = this.reloadQueue.shift();
      if (!next) return;
      const rt = this.runtimes.get(next.id);
      if (rt && this.liveWc(rt)) {
        rt.lastReconnectAt = Date.now();
        this.lastQueuedReloadAt = rt.lastReconnectAt;
        this.reload(next.id, next.reason);
      }
      if (this.reloadQueue.length > 0) {
        const nextDelay = Math.max(200, minGapMs + Math.floor(Math.random() * 1200));
        this.reloadQueueTimer = setTimeout(step, nextDelay);
      }
    };

    if (waitMs === 0) {
      step();
    } else {
      this.reloadQueueTimer = setTimeout(step, waitMs);
    }
  }

  reloadAllStaggered(reason: string, delayMs = 5000): void {
    if (this.reloadQueueTimer) {
      clearTimeout(this.reloadQueueTimer);
      this.reloadQueueTimer = null;
    }
    this.reloadQueue.length = 0;
    this.lastQueuedReloadAt = 0;
    for (const id of this.runtimes.keys()) {
      this.enqueueReload(id, reason, delayMs);
    }
  }

  reload(id: string, reason = 'Recarregada manualmente'): void {
    const rt = this.runtimes.get(id);
    const slot = this.getSlot(id);
    const wc = this.liveWc(rt);
    if (rt && wc && rt.phase !== 'stopping') {
      if (reason === 'Recarregada manualmente') {
        rt.crashTimestamps = [];
      } else if (rt.phase === 'crash-paused') {
        return;
      }
      this.setPhase(id, rt, 'reloading');
      wc.reload();
      if (slot) this.onLog('reload', slot.name, reason);
    }
  }

  navigate(id: string): void {
    const rt = this.runtimes.get(id);
    const slot = this.getSlot(id);
    const wc = this.liveWc(rt);
    if (rt && slot && wc) {
      wc.loadURL(slot.url).catch(() => {});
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

  private findSlotIdByWebContents(sender: WebContents): string | null {
    for (const [id, rt] of this.runtimes) {
      if (rt.view.webContents === sender) return id;
    }
    return null;
  }

  rebuyReady(sender: WebContents): void {
    const slotId = this.findSlotIdByWebContents(sender);
    if (!slotId) return;
    if (!this.startedAtMap.has(slotId)) this.startedAtMap.set(slotId, Date.now());
    if (this.overviewActive) sender.send('midgard:overviewActive', true);
    const slot = this.getSlot(slotId);
    if (slot) sender.send('midgard:setGameEcoMode', slot.ecoMode);
  }

  async openRotomSniper(slotId: string): Promise<{ ok: boolean; reason?: string }> {
    const slot = this.getSlot(slotId);
    if (!slot) return { ok: false, reason: 'slot-not-found' };
    const rotomExt = (slot.extensions ?? []).find(
      (e) =>
        e.enabled && (e.path.includes('olccbpdjdkbfgondiiaicmlifhbcggmk') || /rotom\s*sniper/i.test(e.name)),
    );
    if (!rotomExt) return { ok: false, reason: 'not-installed' };

    const existingWin = this.sniperWindows.get(slotId);
    if (existingWin && !existingWin.isDestroyed()) {
      if (existingWin.isMinimized()) existingWin.restore();
      existingWin.focus();
      return { ok: true };
    }

    await this.syncExtensions(slotId);
    const ses = session.fromPartition(partitionOf(slotId));
    const extId =
      this.loadedExtensions.get(slotId)?.get(rotomExt.path) ??
      ses.extensions.getAllExtensions().find((item) => item.path === rotomExt.path)?.id;
    if (!extId) return { ok: false, reason: 'load-failed' };

    const sniperWin = new BrowserWindow({
      width: 1160,
      height: 760,
      minWidth: 820,
      minHeight: 520,
      frame: false,
      autoHideMenuBar: true,
      backgroundColor: '#0A0A0A',
      title: `${slot.name} · Rotom Sniper`,
      icon: getWindowIcon(),
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    const sniperView = new WebContentsView({
      webPreferences: {
        partition: partitionOf(slotId),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    sniperView.setBackgroundColor(VIEW_BACKGROUND);
    sniperWin.contentView.addChildView(sniperView);

    const syncSniperBounds = () => {
      if (sniperWin.isDestroyed()) return;
      const [w = 1160, h = 760] = sniperWin.getContentSize();
      sniperView.setBounds({
        x: 8,
        y: 48,
        width: Math.max(100, w - 16),
        height: Math.max(100, h - 56),
      });
    };
    syncSniperBounds();
    sniperWin.on('resize', syncSniperBounds);

    this.sniperWindows.set(slotId, sniperWin);
    sniperWin.on('closed', () => {
      if (this.sniperWindows.get(slotId) === sniperWin) this.sniperWindows.delete(slotId);
      const viewWc = sniperView.webContents;
      if (!viewWc.isDestroyed()) {
        (viewWc as { close?: (opts?: { waitForBeforeUnload?: boolean }) => void }).close?.({
          waitForBeforeUnload: false,
        });
      }
    });
    sniperWin.webContents.on('console-message', (ev) => {
      if (sniperWin.isDestroyed()) return;
      if (ev.message === '__midgard:win:min') sniperWin.minimize();
      else if (ev.message === '__midgard:win:max') {
        if (sniperWin.isMaximized()) sniperWin.unmaximize();
        else sniperWin.maximize();
      } else if (ev.message === '__midgard:win:close') sniperWin.close();
    });

    const logoSrc = getLogoDataUrl();
    const titleHtml = escapeHtml(`${slot.name} · Rotom Sniper`);
    const barHtml = `<!doctype html><html><head><meta charset="utf-8"><style>*{box-sizing:border-box;margin:0;padding:0}body{background:#0A0A0A;color:#fff;font-family:system-ui,-apple-system,sans-serif;overflow:hidden;user-select:none}.bar{height:48px;padding:8px 8px 8px 11px;display:flex;align-items:center;justify-content:space-between;-webkit-app-region:drag}.left{display:flex;align-items:center;gap:10px;min-width:0}.left img{height:18px;width:auto;object-fit:contain}.title{font-size:12px;font-weight:500;color:rgba(255,255,255,.72);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.actions{display:flex;align-items:center;gap:6px;-webkit-app-region:no-drag}button{width:32px;height:32px;border:0;border-radius:6px;background:transparent;color:rgba(255,255,255,.6);display:flex;align-items:center;justify-content:center;cursor:pointer;transition:background .15s,color .15s}button:hover{background:rgba(255,255,255,.06);color:#fff}button.close:hover{color:#fb7185}button:active{transform:scale(.95)}</style></head><body><div class="bar"><div class="left">${logoSrc ? `<img src="${logoSrc}" alt="Midgard">` : ''}<span class="title">${titleHtml}</span></div><div class="actions"><button type="button" onclick="console.log('__midgard:win:min')" aria-label="Minimizar"><svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M5 12h14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button><button type="button" onclick="console.log('__midgard:win:max')" aria-label="Maximizar"><svg width="15" height="15" viewBox="0 0 24 24" fill="none"><rect x="4" y="4" width="16" height="16" rx="3" stroke="currentColor" stroke-width="2"/></svg></button><button type="button" class="close" onclick="console.log('__midgard:win:close')" aria-label="Fechar"><svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button></div></div></body></html>`;
    await sniperWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(barHtml)}`);
    await sniperView.webContents.loadURL(`chrome-extension://${extId}/cockpit.html`);
    return { ok: true };
  }

  private scheduleEcoModeSnapshot(id: string, rt: RuntimeEntry): void {
    const slot = this.getSlot(id);
    if (!slot || slot.ecoMode === 'normal') return;
    rt.ecoModeSnapPending = true;
    if (rt.ecoModeSnapTimer) clearTimeout(rt.ecoModeSnapTimer);
    this.refresh();
    rt.ecoModeSnapTimer = setTimeout(() => {
      delete rt.ecoModeSnapTimer;
      void (async () => {
        const latestSlot = this.getSlot(id);
        if (this.runtimes.get(id) !== rt || !latestSlot || latestSlot.ecoMode === 'normal') {
          rt.ecoModeSnapPending = false;
          return;
        }
        if (rt.visible && !rt.loading && isRuntimeGeometrySettled(rt)) {
          await this.captureViewImage(id, rt, true, 'live');
        }
        if (this.runtimes.get(id) !== rt) return;
        rt.ecoModeSnapPending = false;
        if (this.hostVisible && this.rects.get(id)?.ecoPaused) {
          this.refresh();
        } else if (this.hostVisible && this.rects.size === 0) {
          void this.refreshEcoSnapshots(new Set([id]));
        }
      })();
    }, ECO_MODE_SNAPSHOT_COOLDOWN_MS);
  }

  syncUltraMode(id?: string): void {
    const ids = id ? [id] : [...this.runtimes.keys()];
    let cleared = false;
    for (const one of ids) {
      const rt = this.runtimes.get(one);
      const slot = this.getSlot(one);
      if (!rt || !slot) continue;
      rt.snapW = 0;
      rt.snapH = 0;
      if (this.snapshots.delete(one)) {
        this.snapshotChanges.set(one, null);
        cleared = true;
      }
      if (slot.ecoMode === 'normal') {
        rt.ecoModeSnapPending = false;
        if (rt.ecoModeSnapTimer) {
          clearTimeout(rt.ecoModeSnapTimer);
          delete rt.ecoModeSnapTimer;
        }
      } else {
        this.scheduleEcoModeSnapshot(one, rt);
      }
      const wc = this.liveWc(rt);
      if (wc) wc.send('midgard:setGameEcoMode', slot.ecoMode);
    }
    if (cleared) this.emitSnapshots();
  }

  refreshEcoSnapshot(sender: WebContents): void {
    const slotId = this.findSlotIdByWebContents(sender);
    if (!slotId) return;
    const rt = this.runtimes.get(slotId);
    if (!rt) return;
    this.scheduleEcoModeSnapshot(slotId, rt);
  }

  notifyGameReady(sender: WebContents): void {
    const slotId = this.findSlotIdByWebContents(sender);
    if (!slotId) return;
    const rt = this.runtimes.get(slotId);
    if (!rt?.warming || rt.loading) return;
    this.startWarmupTimer(slotId, rt, GAME_READY_SETTLE_MS);
  }

  setOverviewActive(active: boolean): void {
    if (this.overviewActive === active) return;
    this.overviewActive = active;
    for (const rt of this.runtimes.values()) {
      const wc = this.liveWc(rt);
      if (wc) wc.send('midgard:overviewActive', active);
    }
  }

  getOverviewMap(): Record<string, SlotOverviewInfo> {
    const out: Record<string, SlotOverviewInfo> = {};
    for (const id of this.runtimes.keys()) {
      const startedAt = this.startedAtMap.get(id);
      const data = this.overviewData.get(id);
      if (data || startedAt) {
        out[id] = { ...(data ?? {}), ...(startedAt ? { startedAt } : {}) };
      }
    }
    return out;
  }

  handleOverviewTelemetry(sender: WebContents, raw: unknown): void {
    const slotId = this.findSlotIdByWebContents(sender);
    if (!slotId || !raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const r = raw as Record<string, unknown>;
    const rawSprite = typeof r.pokemonSprite === 'string' ? r.pokemonSprite : '';
    const sprite =
      rawSprite.startsWith('https://pokeidle.io/') && rawSprite.length <= 256
        ? rawSprite
        : (rawSprite.startsWith('data:image/png;base64,') ||
              rawSprite.startsWith('data:image/webp;base64,')) &&
            rawSprite.length <= 32_000
          ? rawSprite
          : undefined;
    const next: SlotOverviewInfo = {
      pokemonName: typeof r.pokemonName === 'string' ? r.pokemonName.trim().slice(0, 48) : undefined,
      pokemonLevel:
        typeof r.pokemonLevel === 'number' && Number.isFinite(r.pokemonLevel) && r.pokemonLevel > 0
          ? Math.round(r.pokemonLevel)
          : undefined,
      pokemonSprite: sprite,
      trainerLevel:
        typeof r.trainerLevel === 'number' && Number.isFinite(r.trainerLevel)
          ? Math.max(1, Math.round(r.trainerLevel))
          : undefined,
      xpPercent:
        typeof r.xpPercent === 'number' && Number.isFinite(r.xpPercent)
          ? Math.min(100, Math.max(0, Math.round(r.xpPercent)))
          : undefined,
      xpPerHour: typeof r.xpPerHour === 'string' ? r.xpPerHour.trim().slice(0, 28) : undefined,
      goldPerHour: typeof r.goldPerHour === 'string' ? r.goldPerHour.trim().slice(0, 28) : undefined,
      startedAt: this.startedAtMap.get(slotId) ?? Date.now(),
    };
    const prev = this.overviewData.get(slotId);
    if (
      prev &&
      prev.pokemonName === next.pokemonName &&
      prev.pokemonLevel === next.pokemonLevel &&
      prev.pokemonSprite === next.pokemonSprite &&
      prev.trainerLevel === next.trainerLevel &&
      prev.xpPercent === next.xpPercent &&
      prev.xpPerHour === next.xpPerHour &&
      prev.goldPerHour === next.goldPerHour
    ) {
      return;
    }
    this.overviewData.set(slotId, next);
    this.onChange();
  }

  private getEffectiveZoom(slot: Slot): number {
    return this.getViewMode() === 'focus' ? slot.focusZoomFactor || 1 : slot.zoomFactor || 1;
  }

  applyZoom(id: string): void {
    const rt = this.runtimes.get(id);
    const slot = this.getSlot(id);
    const wc = this.liveWc(rt);
    if (!rt || !slot || !wc) return;
    const zoom = this.getEffectiveZoom(slot);
    if (Math.abs(wc.getZoomFactor() - zoom) <= 0.001) return;
    wc.setZoomFactor(zoom);
    rt.snapW = 0;
    rt.snapH = 0;
    rt.layoutGeneration++;
    rt.zoomChangedAt = Date.now();
    if (this.rects.get(id)?.ecoPaused) this.scheduleEcoRefresh();
  }

  // [Eco Snapshots & Layout]
  private syncEcoPageOptimizations(
    id: string,
    rt: RuntimeEntry,
    intervalMs: number,
    cssActive: boolean,
  ): void {
    const wc = rt.view.webContents;
    if (wc.isDestroyed()) return;

    if (rt.ecoRafIntervalMs !== intervalMs) {
      rt.ecoRafIntervalMs = intervalMs;
      void wc
        .executeJavaScript(
          `${ECO_RAF_SCRIPT} if (window.__midgardEco) window.__midgardEco.intervalMs = ${intervalMs};`,
          true,
        )
        .catch(() => {
          if (this.runtimes.get(id) === rt) rt.ecoRafIntervalMs = null;
        });
    }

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

    if (cssActive !== rt.ecoAnimsPaused && typeof wc.executeJavaScript === 'function') {
      rt.ecoAnimsPaused = cssActive;
      const script = cssActive
        ? `document.getAnimations?.().forEach((a) => { if (a.playState === 'running') a.pause(); });`
        : `document.getAnimations?.().forEach((a) => { if (a.playState === 'paused') a.play(); });`;
      void wc.executeJavaScript(script, true).catch(() => {});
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

  applyEco(id?: string): void {
    const ids = id ? [id] : [...this.runtimes.keys()];
    for (const one of ids) {
      const rt = this.runtimes.get(one);
      const slot = this.getSlot(one);
      if (!rt || !slot || rt.view.webContents.isDestroyed()) continue;
      const shouldThrottle = slot.ecoMode !== 'normal' && !rt.warming;
      const rafIntervalMs = !shouldThrottle
        ? 0
        : rt.visible
          ? ECO_RAF_VISIBLE_INTERVAL_MS
          : ECO_RAF_HIDDEN_INTERVAL_MS;
      rt.view.webContents.setBackgroundThrottling(shouldThrottle);
      this.syncEcoPageOptimizations(one, rt, rafIntervalMs, shouldThrottle && !rt.visible);
      if (slot.ecoMode !== 'normal') {
        this.scheduleFirstPreview(one, rt);
        if (
          this.hostVisible &&
          this.rects.size === 0 &&
          !rt.loading &&
          !rt.warming &&
          !rt.ecoModeSnapPending &&
          !this.snapshots.has(one)
        ) {
          void this.refreshEcoSnapshots(new Set([one]));
        }
      }
      this.applyMute(one);
    }
  }

  private emitSnapshots(): void {
    if (!this.snapshotChanges.size) return;
    this.onSnapshots?.(Object.fromEntries(this.snapshotChanges));
    this.snapshotChanges.clear();
  }

  replaySnapshots(): void {
    this.onSnapshots?.(Object.fromEntries(this.snapshots));
  }

  private scheduleFirstPreview(id: string, rt: RuntimeEntry): void {
    if (
      !rt.visible ||
      rt.loading ||
      rt.previewTimer ||
      rt.ecoModeSnapPending ||
      this.snapshots.has(id) ||
      this.getSlot(id)?.ecoMode === 'normal'
    )
      return;
    rt.previewTimer = setTimeout(() => {
      delete rt.previewTimer;
      if (
        this.hostVisible &&
        !this.preparingHide &&
        this.runtimes.get(id) === rt &&
        rt.visible &&
        !rt.loading &&
        isRuntimeGeometrySettled(rt) &&
        !this.snapshots.has(id) &&
        this.getSlot(id)?.ecoMode !== 'normal'
      ) {
        void this.captureViewImage(id, rt, true, 'preview');
      }
    }, ZOOM_SETTLE_MS);
  }

  private async captureViewImage(
    id: string,
    rt: RuntimeEntry,
    emit = true,
    mode: 'live' | 'hidden' | 'minimize' | 'preview' = 'live',
  ): Promise<boolean> {
    const generation = this.restoreGeneration;
    const layout = rt.layoutGeneration;
    const wc = this.liveWc(rt);
    if (!wc || rt.loading || !this.hostVisible) return false;
    const slot = this.getSlot(id);
    const expectedZoom = slot ? this.getEffectiveZoom(slot) : 1;
    if (Math.abs(wc.getZoomFactor() - expectedZoom) > 0.001) {
      this.applyZoom(id);
      return false;
    }
    if (!isRuntimeGeometrySettled(rt)) return false;
    try {
      const bounds = rt.view.getBounds();
      if (bounds.width < 2 || bounds.height < 2) return false;
      const img = await withCaptureDeadline(
        mode === 'live' || mode === 'preview'
          ? wc.capturePage()
          : wc.capturePage(undefined, { stayHidden: true }),
        2000,
      );
      if (
        !img ||
        layout !== rt.layoutGeneration ||
        generation !== this.restoreGeneration ||
        (mode === 'preview' && (this.preparingHide || !rt.visible || this.snapshots.has(id))) ||
        (!this.hostVisible && mode !== 'minimize') ||
        rt.loading ||
        this.runtimes.get(id) !== rt ||
        wc.isDestroyed() ||
        !hasGameFrame(img)
      )
        return false;
      const currentBounds = rt.view.getBounds();
      if (
        bounds.width !== currentBounds.width ||
        bounds.height !== currentBounds.height ||
        !isRuntimeGeometrySettled(rt) ||
        Math.abs(wc.getZoomFactor() - expectedZoom) > 0.001
      )
        return false;
      const scale = screen.getDisplayMatching(this.win.getBounds()).scaleFactor || 1;
      const imgSize = img.getSize();
      const dipW =
        Math.abs(imgSize.width - bounds.width) <= 4 ? imgSize.width : Math.round(imgSize.width / scale);
      const dipH =
        Math.abs(imgSize.height - bounds.height) <= 4 ? imgSize.height : Math.round(imgSize.height / scale);
      if (Math.abs(dipW - bounds.width) > 4 || Math.abs(dipH - bounds.height) > 4) {
        return false;
      }
      if (this.runtimes.get(id) === rt) {
        const bitmap = typeof img.toBitmap === 'function' ? img.toBitmap() : undefined;
        const sameFrame =
          bitmap !== undefined &&
          rt.snapW === bounds.width &&
          rt.snapH === bounds.height &&
          rt.snapBitmap !== undefined &&
          this.snapshots.has(id) &&
          Buffer.compare(rt.snapBitmap, bitmap) === 0;
        rt.snapW = bounds.width;
        rt.snapH = bounds.height;
        if (!sameFrame) {
          rt.snapBitmap = bitmap;
          const dataUrl = `data:image/png;base64,${img.toPNG().toString('base64')}`;
          if (this.snapshots.get(id) !== dataUrl) {
            this.snapshots.set(id, dataUrl);
            this.snapshotChanges.set(id, dataUrl);
          }
          if (emit) this.emitSnapshots();
        }
        const rect = this.rects.get(id);
        if (
          this.hostVisible &&
          !this.capturingEco &&
          rect?.ecoPaused &&
          (Math.abs(rect.width - rt.snapW) > 8 || Math.abs(rect.height - rt.snapH) > 8)
        ) {
          this.scheduleEcoRefresh();
        }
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
      this.hostVisible &&
      (this.rects.size > 0
        ? [...this.rects.values()].some((r) => r.ecoPaused && this.runtimes.has(r.id))
        : [...this.runtimes.keys()].some((id) => this.getSlot(id)?.ecoMode !== 'normal'));
    if (!hasPausedEco) {
      if (this.ecoTimer) {
        clearInterval(this.ecoTimer);
        this.ecoTimer = null;
      }
      return;
    }
    if (this.ecoTimer) return;
    this.ecoTimer = setInterval(() => {
      if (powerMonitor.getSystemIdleTime() >= ECO_AFK_IDLE_SECONDS) return;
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
        !rt.ecoModeSnapPending &&
        (!this.snapshots.has(id) || Math.abs(r.width - rt.snapW) > 8 || Math.abs(r.height - rt.snapH) > 8)
      ) {
        stale.add(id);
      }
    }
    return stale;
  }

  private scheduleEcoRefresh(): void {
    if (this.ecoResizeTimer) {
      clearTimeout(this.ecoResizeTimer);
      this.ecoResizeTimer = null;
    }
    if (!this.hostVisible || this.getStaleEcoSnapshotIds().size === 0) return;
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
      rt.layoutGeneration++;
      rt.boundsKey = nextKey;
      rt.snapW = 0;
      rt.snapH = 0;
      rt.boundsChangedAt = Date.now();
      rt.view.setBounds({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
    }
  }

  private async refreshEcoSnapshots(onlyIds?: Set<string>): Promise<void> {
    if (this.capturingEco) {
      this.ecoResizePending = true;
      return;
    }
    if (!this.hostVisible) return;
    this.capturingEco = true;
    const generation = this.restoreGeneration;
    let updated = false;
    try {
      if (this.rects.size === 0) {
        const bgIds = [...this.runtimes.keys()].filter((id) => !onlyIds || onlyIds.has(id));
        for (const id of bgIds) {
          if (!this.hostVisible || generation !== this.restoreGeneration || this.rects.size > 0) break;
          const rt = this.runtimes.get(id);
          const slot = this.getSlot(id);
          if (
            !rt ||
            !slot ||
            slot.ecoMode === 'normal' ||
            rt.loading ||
            rt.warming ||
            rt.ecoModeSnapPending
          ) {
            continue;
          }
          if (await this.captureViewImage(id, rt, false, 'hidden')) updated = true;
        }
        return;
      }
      const entries = [...this.rects.entries()].filter(
        ([id, r]) => r.ecoPaused && (!onlyIds || onlyIds.has(id)),
      );
      for (const [id] of entries) {
        if (!this.hostVisible || generation !== this.restoreGeneration || this.rects.size === 0) break;
        const rt = this.runtimes.get(id);
        const current = this.rects.get(id);
        const wc = this.liveWc(rt);
        if (!rt || !current?.ecoPaused || rt.loading || rt.warming || rt.ecoModeSnapPending || !wc) continue;

        const stillCurrent = () =>
          generation === this.restoreGeneration && this.runtimes.get(id) === rt && Boolean(this.liveWc(rt));
        this.syncViewBounds(rt, current);
        if (!this.hostVisible || !this.rects.get(id)?.ecoPaused) continue;

        const needsFreshSize =
          !this.snapshots.has(id) ||
          Math.abs(current.width - rt.snapW) > 2 ||
          Math.abs(current.height - rt.snapH) > 2;
        let ok = needsFreshSize ? false : await this.captureViewImage(id, rt, false, 'hidden');
        if (!stillCurrent()) continue;

        if (!ok && this.snapshots.has(id) && this.hostVisible && this.rects.get(id)?.ecoPaused) {
          const settleMs = Math.max(
            ZOOM_SETTLE_MS - (Date.now() - rt.zoomChangedAt),
            BOUNDS_SETTLE_MS - (Date.now() - rt.boundsChangedAt),
          );
          if (settleMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, settleMs));
            if (!stillCurrent() || !this.hostVisible || !this.rects.get(id)?.ecoPaused) continue;
          }
          // Request a composited frame without placing the native view over the saved image.
          ok = await this.captureViewImage(id, rt, false);
          if (!stillCurrent()) continue;
        } else if (!ok && this.hostVisible && this.rects.get(id)?.ecoPaused) {
          wc.setBackgroundThrottling(false);
          rt.view.setVisible(true);
          const settleMs = Math.max(
            250,
            ZOOM_SETTLE_MS - (Date.now() - rt.zoomChangedAt),
            BOUNDS_SETTLE_MS - (Date.now() - rt.boundsChangedAt),
          );
          await new Promise((r) => setTimeout(r, settleMs));
          if (!stillCurrent()) continue;
          const ready =
            this.hostVisible &&
            this.rects.get(id)?.ecoPaused &&
            (await withCaptureDeadline(
              wc.executeJavaScript(
                'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))',
              ),
              750,
            ));
          if (!stillCurrent()) continue;
          if (ready && this.hostVisible && this.rects.get(id)?.ecoPaused) {
            ok = await this.captureViewImage(id, rt, false);
          }
          if (!stillCurrent()) continue;
          const after = this.rects.get(id);
          if (!this.hostVisible || !after || after.ecoPaused) {
            rt.visible = false;
            rt.view.setVisible(false);
            this.applyEco(id);
          } else {
            rt.visible = true;
          }
        }
        if (ok) updated = true;
      }
    } finally {
      if (updated) this.emitSnapshots();
      this.capturingEco = false;
      if (this.ecoResizePending && this.hostVisible) {
        this.ecoResizePending = false;
        this.scheduleEcoRefresh();
      }
    }
  }

  setLayout(list: LayoutRect[], scale?: number): void {
    if (typeof scale === 'number' && Number.isFinite(scale) && scale > 0 && scale !== this.layoutScale) {
      this.layoutScale = scale;
      for (const rt of this.runtimes.values()) {
        rt.boundsKey = '';
        rt.snapW = 0;
        rt.layoutGeneration++;
      }
    }
    const next = new Map<string, LayoutRect>();
    for (const item of Array.isArray(list) ? list.slice(0, 64) : []) {
      if (!item || !this.runtimes.has(item.id)) continue;
      const normalized = normalizeLayoutBounds(item.x, item.y, item.width, item.height);
      if (!normalized) continue;
      next.set(item.id, { id: item.id, ...normalized, ecoPaused: item.ecoPaused === true });
    }
    for (const [id, previous] of this.rects) {
      const rt = this.runtimes.get(id);
      const current = next.get(id);
      if (!rt || (current && current.ecoPaused === previous.ecoPaused)) continue;
      rt.layoutGeneration++;
      if (!current) {
        // Release ownership before any other view can occupy these coordinates.
        rt.view.setVisible(false);
        rt.visible = false;
        this.applyEco(id);
      }
    }
    this.rects = next;
    this.refresh();
    this.syncEcoTimer();
    if (this.hostVisible && this.getStaleEcoSnapshotIds().size > 0) {
      this.scheduleEcoRefresh();
    } else if (this.rects.size === 0 && this.ecoResizeTimer) {
      clearTimeout(this.ecoResizeTimer);
      this.ecoResizeTimer = null;
    }
  }

  prepareHostHide(): void {
    if (!this.hostVisible || this.preparingHide) return;
    this.preparingHide = true;
    for (const [id, rt] of this.runtimes) {
      if (
        rt.visible &&
        Date.now() - rt.visibleSince >= VISIBLE_SETTLE_MS &&
        this.getSlot(id)?.ecoMode !== 'normal' &&
        isRuntimeGeometrySettled(rt)
      ) {
        void this.captureViewImage(id, rt, true, 'minimize');
      }
    }
  }

  private async revealAfterRestore(id: string, rt: RuntimeEntry): Promise<void> {
    const generation = this.restoreGeneration;
    const current = () =>
      this.hostVisible &&
      generation === this.restoreGeneration &&
      this.runtimes.get(id) === rt &&
      rt.visible &&
      Boolean(this.liveWc(rt));
    const wc = rt.view.webContents;
    try {
      for (let attempt = 0; attempt < 2 && current(); attempt++) {
        wc.invalidate();
        const frame = await withCaptureDeadline(wc.capturePage(), 500);
        if (!frame || !current() || hasGameFrame(frame)) break;
      }
    } catch {
      // Never leave an interactive account behind a snapshot if capture is unavailable.
    } finally {
      if (current()) rt.view.setVisible(true);
    }
  }

  setHostVisible(visible: boolean): boolean {
    const next = Boolean(visible);
    if (this.hostVisible === next) return false;
    if (!next) this.prepareHostHide();
    else {
      this.preparingHide = false;
      this.restoreGeneration++;
      for (const [id, rect] of this.rects) {
        const rt = this.runtimes.get(id);
        if (rt && rect.ecoPaused) rt.snapW = 0;
      }
    }
    this.hostVisible = next;
    if (!this.hostVisible) {
      if (this.ecoResizeTimer) {
        clearTimeout(this.ecoResizeTimer);
        this.ecoResizeTimer = null;
      }
      this.ecoResizePending = false;
    }
    this.refresh(next);
    this.syncEcoTimer();
    if (this.hostVisible && this.getStaleEcoSnapshotIds().size > 0) {
      this.scheduleEcoRefresh();
    }
    return true;
  }

  private pauseView(id: string, rt: RuntimeEntry): void {
    const pending =
      !rt.ecoModeSnapPending && isRuntimeViewSettled(rt)
        ? this.captureViewImage(id, rt, true, 'hidden')
        : null;
    rt.view.setVisible(false);
    this.applyEco(id);
    if (pending) {
      void pending.then((ok) => {
        if (
          !ok &&
          !rt.ecoModeSnapPending &&
          this.runtimes.get(id) === rt &&
          this.rects.get(id)?.ecoPaused &&
          !this.snapshots.has(id)
        ) {
          this.scheduleEcoRefresh();
        }
      });
    }
  }

  refresh(restoring = false): void {
    for (const [id, rt] of this.runtimes) {
      const rect = this.hostVisible ? this.rects.get(id) : undefined;
      const shouldPauseEco = Boolean(rect?.ecoPaused && !rt.warming && !rt.ecoModeSnapPending);
      if (rect) {
        this.syncViewBounds(rt, rect);
        this.applyZoom(id);
      }
      if (rect && !shouldPauseEco) {
        if (!rt.visible) {
          rt.visible = true;
          rt.visibleSince = Date.now();
          this.applyEco(id);
          if (restoring && this.snapshots.has(id) && this.getSlot(id)?.ecoMode !== 'normal') {
            void this.revealAfterRestore(id, rt);
          } else {
            rt.view.setVisible(true);
          }
        }
      } else if (rect && shouldPauseEco) {
        if (rt.visible) {
          rt.visible = false;
          this.pauseView(id, rt);
        } else if (!this.snapshots.has(id)) {
          this.scheduleEcoRefresh();
        }
      } else if (rt.visible) {
        rt.visible = false;
        rt.view.setVisible(false);
        this.applyEco(id);
      } else if (this.capturingEco) {
        rt.view.setVisible(false);
        this.applyEco(id);
      }
    }
  }
}
