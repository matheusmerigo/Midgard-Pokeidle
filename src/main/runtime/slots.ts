import fs from 'node:fs';
import path from 'node:path';
import {
  type BrowserWindow,
  type NativeImage,
  nativeImage,
  net,
  powerMonitor,
  session,
  type WebContents,
  WebContentsView,
} from 'electron';
import type {
  ActivityLogItem,
  LayoutRect,
  Settings,
  Slot,
  SlotRuntime,
  SlotStreamStatus,
  StreamHubSelection,
  StreamPlatform,
  ViewMode,
} from '../../shared/types';
import { allowedPopup, allowedStorageOrigin, streamOrigin } from './origins';
import { type HubRect, StreamManager } from './streams';

// [Types & Constants]

const VIEW_BACKGROUND = '#0A0A0A';

let cachedWindowIcon: NativeImage | null = null;
function getWindowIcon(): NativeImage {
  if (!cachedWindowIcon) {
    cachedWindowIcon = nativeImage.createFromPath(path.resolve(__dirname, '../../assets/avatar.png'));
  }
  return cachedWindowIcon;
}
// Warmup prevents anti-bot/login timers from failing right after initial load.
const WARMUP_MS = 15_000;
const RECONNECT_BACKOFF_MS = [15_000, 30_000, 60_000];
const RECONNECT_CHECK_INTERVAL_MS = 60_000;
const RECONNECT_COOLDOWN_MS = 60_000;
const CRASH_BACKOFF_MS = [2_500, 10_000, 30_000] as const;
const CRASH_WINDOW_MS = 120_000;
const CRASH_MAX_IN_WINDOW = 5;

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
  warmTimer: ReturnType<typeof setTimeout> | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  crashReloadTimer: ReturnType<typeof setTimeout> | null;
  crashTimestamps: number[];
  reconnectAttempts: number;
  lastReconnectAt: number;
  ecoCssKey: string | null;
  ecoCssApplied: boolean;
  ecoCssGen: number;
  ecoRafIntervalMs: number | null;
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
    view.setBorderRadius(5);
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
      boundsKey: '',
      warmTimer: null,
      reconnectTimer: null,
      crashReloadTimer: null,
      crashTimestamps: [],
      reconnectAttempts: 0,
      lastReconnectAt: 0,
      ecoCssKey: null,
      ecoCssApplied: false,
      ecoCssGen: 0,
      ecoRafIntervalMs: null,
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
      rt.warming = true;
      rt.ecoCssKey = null;
      rt.ecoCssApplied = false;
      rt.ecoCssGen++;
      rt.ecoRafIntervalMs = null;
      this.applyEco(id);
    });
    wc.on('dom-ready', () => {
      if (this.runtimes.get(id) !== rt || wc.isDestroyed()) return;
      if (wc.getURL().toLowerCase().includes('pokeidle')) {
        void wc.insertCSS(POKEIDLE_DARK_BG_CSS).catch(() => {});
      }
      this.injectScripts(id, rt, wc);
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
      this.setPhase(id, rt, 'running');
      this.onChange();
      if (!rt.warming && this.hostVisible && this.rects.get(id)?.ecoPaused) {
        this.scheduleEcoRefresh();
      }
    });
    wc.on('render-process-gone', (_event, details) => {
      if (this.runtimes.get(id) !== rt || rt.phase === 'stopping') return;
      rt.loading = false;
      rt.crashed = true;
      if (rt.reconnectTimer) {
        clearTimeout(rt.reconnectTimer);
        rt.reconnectTimer = null;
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
    if (!rt) return;
    this.setPhase(id, rt, 'stopping');
    const slot = this.getSlot(id);
    if (rt.warmTimer) clearTimeout(rt.warmTimer);
    if (rt.reconnectTimer) clearTimeout(rt.reconnectTimer);
    if (rt.crashReloadTimer) {
      clearTimeout(rt.crashReloadTimer);
      rt.crashReloadTimer = null;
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
    const wc = this.liveWc(rt);
    if (wc) {
      wc.removeAllListeners();
      wc.stop();
      wc.close();
    }
    this.streams.closeSlot(id);
    this.streams.ensureCheckTimer();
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

  // [Auto Reconnect]

  private scheduleReconnect(id: string, rt: RuntimeEntry, reason: string): void {
    if (rt.reconnectTimer || this.runtimes.get(id) !== rt) return;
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
      if (wc.getURL().startsWith('chrome-error://')) {
        rt.lastReconnectAt = now;
        this.enqueueReload(id, 'Reconexão automática (página em erro)');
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

  private getEffectiveZoom(slot: Slot): number {
    return this.getViewMode() === 'focus' ? slot.focusZoomFactor || 1 : slot.zoomFactor || 1;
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
      const rafIntervalMs = !shouldThrottle
        ? 0
        : rt.visible
          ? ECO_RAF_VISIBLE_INTERVAL_MS
          : ECO_RAF_HIDDEN_INTERVAL_MS;
      rt.view.webContents.setBackgroundThrottling(shouldThrottle);
      this.syncEcoPageOptimizations(one, rt, rafIntervalMs, shouldThrottle && !rt.visible);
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

  private async captureViewImage(
    id: string,
    rt: RuntimeEntry,
    targetWidth: number,
    emit = true,
  ): Promise<boolean> {
    const wc = this.liveWc(rt);
    if (!wc || rt.loading || !this.hostVisible) return false;
    try {
      const img = await wc.capturePage();
      if (!this.hostVisible || wc.isDestroyed() || img.isEmpty()) return false;
      const size = img.getSize();
      const maxWidth = Math.max(320, Math.min(960, targetWidth));
      const scaled = size.width > maxWidth ? img.resize({ width: maxWidth, quality: 'good' }) : img;
      const dataUrl = `data:image/jpeg;base64,${scaled.toJPEG(75).toString('base64')}`;
      if (this.runtimes.get(id) === rt) {
        const bounds = rt.view.getBounds();
        rt.snapW = bounds.width;
        rt.snapH = bounds.height;
        if (this.snapshots.get(id) !== dataUrl) {
          this.snapshots.set(id, dataUrl);
          this.snapshotChanges.set(id, dataUrl);
        }
        if (emit) this.emitSnapshots();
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
      rt.boundsKey = nextKey;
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
    let updated = false;
    try {
      const entries = [...this.rects.entries()].filter(
        ([id, r]) => r.ecoPaused && (!onlyIds || onlyIds.has(id)),
      );
      for (const [id] of entries) {
        if (!this.hostVisible || this.rects.size === 0) break;
        const rt = this.runtimes.get(id);
        const current = this.rects.get(id);
        const wc = this.liveWc(rt);
        if (!rt || !current || !current.ecoPaused || rt.loading || rt.warming || !wc) continue;

        const stillCurrent = () => this.runtimes.get(id) === rt && Boolean(this.liveWc(rt));
        wc.setBackgroundThrottling(false);
        this.syncViewBounds(rt, current);
        if (!this.hostVisible || !this.rects.get(id)?.ecoPaused) {
          this.applyEco(id);
          continue;
        }
        rt.view.setVisible(true);
        await new Promise((r) => setTimeout(r, 250));
        if (!stillCurrent()) continue;
        if (!this.hostVisible || !this.rects.get(id)?.ecoPaused) {
          if (!this.hostVisible || !this.rects.get(id)) {
            rt.visible = false;
            rt.view.setVisible(false);
          }
          this.applyEco(id);
          continue;
        }
        let ok = await this.captureViewImage(id, rt, current.width, false);
        if (!stillCurrent()) continue;
        if (!ok && this.hostVisible && this.rects.get(id)?.ecoPaused) {
          await new Promise((r) => setTimeout(r, 250));
          if (!stillCurrent()) continue;
          if (this.hostVisible && this.rects.get(id)?.ecoPaused) {
            ok = await this.captureViewImage(id, rt, current.width, false);
          }
        }
        if (!stillCurrent()) continue;
        if (ok) updated = true;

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
        this.scheduleEcoRefresh();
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
      this.scheduleEcoRefresh();
    } else if (this.rects.size === 0 && this.ecoResizeTimer) {
      clearTimeout(this.ecoResizeTimer);
      this.ecoResizeTimer = null;
    }
  }

  setHostVisible(visible: boolean): boolean {
    const next = Boolean(visible);
    if (this.hostVisible === next) return false;
    this.hostVisible = next;
    if (!this.hostVisible) {
      if (this.ecoResizeTimer) {
        clearTimeout(this.ecoResizeTimer);
        this.ecoResizeTimer = null;
      }
      this.ecoResizePending = false;
    } else {
      for (const rt of this.runtimes.values()) {
        rt.snapW = 0;
        rt.snapH = 0;
      }
    }
    this.refresh();
    this.syncEcoTimer();
    if (this.hostVisible) this.scheduleEcoRefresh();
    return true;
  }

  private captureAndHideView(id: string, rt: RuntimeEntry, width: number, retryOnEmpty: boolean): void {
    if (Date.now() - rt.visibleSince < 300) {
      rt.view.setVisible(false);
      this.applyEco(id);
      if (retryOnEmpty) this.scheduleEcoRefresh();
      return;
    }
    void this.captureViewImage(id, rt, width)
      .then((ok) => {
        if (
          !ok &&
          retryOnEmpty &&
          this.hostVisible &&
          this.rects.get(id)?.ecoPaused &&
          !this.snapshots.has(id)
        ) {
          this.scheduleEcoRefresh();
        }
      })
      .finally(() => {
        if (this.runtimes.get(id) !== rt) return;
        const latest = this.rects.get(id);
        if (!this.hostVisible || !latest || (latest.ecoPaused && !rt.warming)) {
          rt.view.setVisible(false);
          this.applyEco(id);
        }
      });
  }

  refresh(): void {
    for (const [id, rt] of this.runtimes) {
      const rect = this.hostVisible ? this.rects.get(id) : undefined;
      const shouldPauseEco = Boolean(rect?.ecoPaused && !rt.warming);
      if (rect && !shouldPauseEco) {
        this.syncViewBounds(rt, rect);
        if (!rt.visible) {
          rt.visible = true;
          rt.visibleSince = Date.now();
          rt.view.setVisible(true);
          this.applyEco(id);
        }
      } else if (rect && shouldPauseEco) {
        if (rt.visible) {
          rt.visible = false;
          this.captureAndHideView(id, rt, rect.width, true);
        } else if (!this.snapshots.has(id)) {
          this.scheduleEcoRefresh();
        }
      } else if (rt.visible) {
        rt.visible = false;
        const slot = this.getSlot(id);
        if (this.hostVisible && slot?.ecoMode === 'eco') {
          const width = rt.view.getBounds().width || 640;
          this.captureAndHideView(id, rt, width, false);
        } else {
          rt.view.setVisible(false);
          this.applyEco(id);
        }
      } else if (this.capturingEco) {
        rt.view.setVisible(false);
        this.applyEco(id);
      }
    }
  }
}
