import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  app,
  type BrowserWindow,
  type NativeImage,
  nativeImage,
  net,
  screen,
  session,
  type WebContents,
  WebContentsView,
  webFrameMain,
} from 'electron';
import { isGameReadyForEco, isPokeIdleUrl, normalizeGameReadiness } from '../../shared/gameReadiness';
import { OFFICIAL_STREAMS_WS_TAP } from '../../shared/gameStreamTap';
import { isSameOverview } from '../../shared/overview';
import type {
  ActivityLogItem,
  ConnectionAuthStatus,
  EcoSnapshotChanges,
  EcoSnapshotFrame,
  LayoutRect,
  OfficialStreamChannel,
  Settings,
  Slot,
  SlotGameReadiness,
  SlotOverviewInfo,
  SlotRuntime,
  SlotStreamStatus,
  StreamConnection,
  StreamHubControlAction,
  StreamHubSelection,
  StreamItemStatus,
  StreamPlatform,
  ViewMode,
} from '../../shared/types';
import { recoverWebStoreExtensionPath } from '../extensions/extensions';
import { allowedPopup, allowedStorageOrigin, streamOrigin } from './origins';
import { isRuntimeGeometrySettled, isRuntimeViewSettled, normalizeLayoutBounds } from './slotGeometry';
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
    cachedWindowIcon = nativeImage.createFromPath(path.resolve(__dirname, '../../assets/brand/avatar.png'));
  }
  return cachedWindowIcon;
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
const ECO_DEFOCUS_COOLDOWN_MS = 12_000;
const ECO_READINESS_STALE_MS = 5_000;
const ECO_CAPTURE_RETRY_MS = 2_000;
const ECO_CAPTURE_MAX_RETRIES = 3;
const ECO_RESTORE_MAX_ATTEMPTS = 5;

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

function resolveSlotUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    if ((url.hostname === 'pokeidle.io' || url.hostname === 'www.pokeidle.io') && url.pathname === '/') {
      url.pathname = '/multi';
      return url.toString();
    }
  } catch {
    return rawUrl;
  }
  return rawUrl;
}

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
  captureInFlight?: { key: string; promise: Promise<NativeImage | null> };
  ecoPauseTimer?: ReturnType<typeof setTimeout>;
  gameReadinessTimer?: ReturnType<typeof setTimeout>;
  gameReadiness: SlotGameReadiness | null;
  gameReadinessAt: number;
  ecoReadinessActive: boolean;
  restoreRetryCount?: number;
  ecoGeneration: number;
  ecoState: 'live' | 'settling' | 'capturing' | 'snapshot' | 'restoring' | 'failed';
  ecoRetryCount: number;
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
  snapHash?: string;
  zoomChangedAt: number;
  boundsChangedAt: number;
  cpuPercent: number;
  memoryMB: number;
}

interface SlotsOptions {
  win: BrowserWindow;
  userDataDir?: string;
  getSlot: (id: string) => Slot | null;
  getConnections?: () => StreamConnection[];
  getSettings: () => Settings;
  getViewMode: () => ViewMode;
  isMuted: (slot: Slot) => boolean;
  onChange: () => void;
  onFocus?: (id: string) => void;
  onSnapshots?: (snapshots: EcoSnapshotChanges) => void;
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
  private readonly onSnapshots?: (snapshots: EcoSnapshotChanges) => void;
  private readonly onOpenStreamFromGame?: (slotId: string, platform: StreamPlatform, url: string) => void;
  private readonly onLog: SlotsOptions['onLog'];
  private readonly onProcessCrash?: SlotsOptions['onProcessCrash'];

  private readonly runtimes = new Map<string, RuntimeEntry>();
  private readonly streams: StreamManager;
  private reconnectCheckTimer: ReturnType<typeof setInterval> | null = null;
  private checkingConnections = false;
  private readonly reloadQueue: Array<{ id: string; reason: string }> = [];
  private reloadQueueTimer: ReturnType<typeof setTimeout> | null = null;
  private lastQueuedReloadAt = 0;
  private rects = new Map<string, LayoutRect>();
  private readonly snapshotChanges = new Map<string, EcoSnapshotFrame | null>();
  private readonly snapshots = new Map<string, EcoSnapshotFrame>();
  private snapshotRevision = 0;
  private readonly overviewData = new Map<string, SlotOverviewInfo>();
  private overviewActive = false;
  private overviewPageActive = false;
  private readonly loadedExtensions = new Map<string, Map<string, string>>();
  private readonly extensionSyncLocks = new Map<string, Promise<void>>();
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
      getConnections: opts.getConnections,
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

  getConnectionStatusSnapshot(connections: StreamConnection[]): Record<string, StreamItemStatus> {
    return this.streams.getConnectionStatusSnapshot(connections);
  }

  getConnectionChannelStatusSnapshot(
    connections: StreamConnection[],
  ): Record<string, Record<string, StreamItemStatus>> {
    return this.streams.getConnectionChannelStatusSnapshot(connections);
  }

  getOfficialStreams(): { twitch: OfficialStreamChannel[]; kick: OfficialStreamChannel[] } {
    return this.streams.getOfficialStreams();
  }

  getGameBonus() {
    return this.streams.getGameBonus();
  }

  getConnectionPointsSnapshot() {
    return this.streams.getConnectionPointsSnapshot();
  }

  handleOfficialStreams(sender: WebContents, data: unknown): void {
    const url = typeof sender.getURL === 'function' ? sender.getURL() : '';
    if (!this.findSlotIdByWebContents(sender) || !isPokeIdleUrl(url)) return;
    this.streams.updateOfficialStreams(data);
  }

  handleGameBonus(sender: WebContents, data: unknown): void {
    const url = typeof sender.getURL === 'function' ? sender.getURL() : '';
    const id = this.findSlotIdByWebContents(sender);
    if (!id || !isPokeIdleUrl(url)) return;
    this.streams.updateGameBonus(data, id);
  }

  getConnectionAuthSnapshot(connections: StreamConnection[]): Record<string, ConnectionAuthStatus> {
    return this.streams.getConnectionAuthSnapshot(connections);
  }

  refreshConnectionsAuth(connections: StreamConnection[]): void {
    this.streams.refreshConnectionsAuth(connections);
  }

  refreshStreamAuth(id: string): Promise<void> {
    return this.streams.refreshAuth(id).then(() => {});
  }

  clearSlotStreamAuth(id: string): void {
    this.streams.clearAuthCache(id);
  }

  disposeSlotSession(id: string): void {
    if (this.runtimes.has(id)) return;
    this.disposePartition(partitionOf(id));
  }

  private disposePartition(partition: string): void {
    if (!this.preparedPartitions.delete(partition)) return;
    const ses = session.fromPartition(partition);
    ses.webRequest.onBeforeRequest(null);
    ses.setPermissionRequestHandler(null);
    ses.setPermissionCheckHandler(null);
  }

  removeStreamConnection(connectionId: string): void {
    const partition = this.streams.removeConnection(connectionId);
    this.disposePartition(partition);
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
        focused: Boolean(this.liveWc(rt)?.isFocused()),
        crashed: rt.crashed,
        warming: rt.warming,
        cpuPercent: rt.cpuPercent,
        memoryMB: rt.memoryMB,
      };
    }
    return out;
  }

  setOverviewActive(active: boolean): void {
    this.overviewPageActive = active;
    const enabled = active && this.hostVisible;
    if (this.overviewActive === enabled) return;
    this.overviewActive = enabled;
    for (const rt of this.runtimes.values()) {
      const wc = this.liveWc(rt);
      if (wc) wc.send('midgard:overviewActive', enabled);
    }
  }

  getOverviewMap(): Record<string, SlotOverviewInfo> {
    const result: Record<string, SlotOverviewInfo> = {};
    for (const id of this.runtimes.keys()) {
      const data = this.overviewData.get(id);
      if (data) result[id] = data;
    }
    return result;
  }

  handleOverviewTelemetry(sender: WebContents, raw: unknown): void {
    const slotId = this.findSlotIdByWebContents(sender);
    if (!slotId || !raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const value = raw as Record<string, unknown>;
    if (!Array.isArray(value.accounts)) return;

    const seen = new Set<number>();
    const accounts: SlotOverviewInfo['accounts'] = [];
    for (const rawAccount of value.accounts.slice(0, 4)) {
      if (!rawAccount || typeof rawAccount !== 'object' || Array.isArray(rawAccount)) continue;
      const account = rawAccount as Record<string, unknown>;
      const index = account.index;
      if (
        typeof index !== 'number' ||
        !Number.isSafeInteger(index) ||
        index < 1 ||
        index > 4 ||
        seen.has(index)
      ) {
        continue;
      }
      seen.add(index);

      const rawSprite = typeof account.pokemonSprite === 'string' ? account.pokemonSprite : '';
      const pokemonSprite =
        rawSprite.startsWith('data:image/png;base64,') && rawSprite.length <= 16_000 ? rawSprite : undefined;
      const text = (key: string, maxLength = 40) =>
        typeof account[key] === 'string'
          ? (account[key] as string).trim().slice(0, maxLength) || undefined
          : undefined;
      const percent = (key: string) =>
        typeof account[key] === 'number' && Number.isFinite(account[key])
          ? Math.max(0, Math.min(100, account[key] as number))
          : undefined;
      accounts.push({
        index,
        loading: account.loading === true,
        pokemonName: text('pokemonName', 48),
        pokemonLevel:
          typeof account.pokemonLevel === 'number' &&
          Number.isSafeInteger(account.pokemonLevel) &&
          account.pokemonLevel > 0
            ? account.pokemonLevel
            : undefined,
        pokemonSprite,
        pokemonTypes: Array.isArray(account.pokemonTypes)
          ? account.pokemonTypes
              .filter((item): item is string => typeof item === 'string')
              .slice(0, 4)
              .map((item) => item.slice(0, 12))
          : undefined,
        pokemonPower: text('pokemonPower', 16),
        pokemonPotential: text('pokemonPotential', 16),
        pokemonIv: text('pokemonIv', 16),
        pokemonQuality: text('pokemonQuality', 16),
        pokemonGrade: text('pokemonGrade', 16),
        pokemonXpText: text('pokemonXpText', 48),
        pokemonXpPercent: percent('pokemonXpPercent'),
        trainerName: text('trainerName', 48),
        trainerSprite:
          typeof account.trainerSprite === 'string' &&
          account.trainerSprite.startsWith('data:image/png;base64,') &&
          account.trainerSprite.length <= 16_000
            ? account.trainerSprite
            : undefined,
        trainerLevel:
          typeof account.trainerLevel === 'number' &&
          Number.isSafeInteger(account.trainerLevel) &&
          account.trainerLevel > 0
            ? account.trainerLevel
            : undefined,
        xpPercent: percent('xpPercent'),
        trainerXpText: text('trainerXpText', 24),
        trainerXpTooltip: text('trainerXpTooltip', 140),
        xpPerHour: text('xpPerHour', 28),
        goldPerHour: text('goldPerHour', 28),
        killsPerHour: text('killsPerHour', 28),
        capturesPerHour: text('capturesPerHour', 28),
      });
    }

    accounts.sort((a, b) => a.index - b.index);
    const next: SlotOverviewInfo = { isMulti: value.isMulti === true, accounts };
    const previous = this.overviewData.get(slotId);
    if (previous && isSameOverview(previous, next)) return;
    this.overviewData.set(slotId, next);
    this.onChange();
  }

  handleGameReadiness(sender: WebContents, raw: unknown): void {
    const slotId = this.findSlotIdByWebContents(sender);
    const rt = slotId ? this.runtimes.get(slotId) : undefined;
    const wc = this.liveWc(rt);
    if (!slotId || !rt || !wc || !isPokeIdleUrl(wc.getURL())) return;
    const readiness = normalizeGameReadiness(raw);
    if (!readiness) return;

    const changed =
      rt.gameReadiness?.state !== readiness.state ||
      rt.gameReadiness?.occupied !== readiness.occupied ||
      rt.gameReadiness?.ready !== readiness.ready;
    rt.gameReadiness = readiness;
    rt.gameReadinessAt = Date.now();
    if (rt.gameReadinessTimer) clearTimeout(rt.gameReadinessTimer);
    rt.gameReadinessTimer = setTimeout(() => {
      rt.gameReadinessTimer = undefined;
      if (this.runtimes.get(slotId) !== rt) return;
      rt.gameReadiness = { state: 'unknown', occupied: 0, ready: 0 };
      rt.gameReadinessAt = 0;
      this.applyEco(slotId);
      this.refresh();
      this.onChange();
    }, ECO_READINESS_STALE_MS);

    if (!changed) return;
    this.applyEco(slotId);
    this.refresh();
    this.onChange();
  }

  getPids(): Map<string, number> {
    const out = new Map<string, number>();
    for (const [id, rt] of this.runtimes) {
      const wc = this.liveWc(rt);
      if (wc) out.set(id, wc.getOSProcessId());
    }
    return out;
  }

  getStreamPids(): number[] {
    return this.streams.getPids();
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
    if (
      slotId &&
      typeof ses.registerPreloadScript === 'function' &&
      !ses.getPreloadScripts?.().some((script) => script.id === 'midgard-game-frame')
    ) {
      ses.registerPreloadScript({
        id: 'midgard-game-frame',
        type: 'frame',
        filePath: path.resolve(__dirname, '../preload/game.js'),
      });
    }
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
        this.streams.shouldBlockRequest(details.webContentsId, details.resourceType, lowerUrl)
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
        await recoverWebStoreExtensionPath(ext.path, path.join(app.getPath('userData'), 'extensions'));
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
      gameReadiness: null,
      gameReadinessAt: 0,
      ecoReadinessActive: false,
      layoutGeneration: 0,
      boundsKey: '',
      warmTimer: null,
      ecoGeneration: 0,
      ecoState: 'live',
      ecoRetryCount: 0,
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
    wc.setBackgroundThrottling(false);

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
      delete rt.captureInFlight;
      this.streams.clearGameBonus(id);
      this.clearGameReadiness(rt);
      rt.ecoReadinessActive = false;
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
      if (rt.ecoPauseTimer) {
        clearTimeout(rt.ecoPauseTimer);
        rt.ecoPauseTimer = undefined;
      }
      rt.ecoGeneration++;
      rt.ecoState = 'live';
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
    wc.on('did-frame-navigate', (_event, url, _httpCode, _statusText, isMainFrame, processId, routingId) => {
      if (this.runtimes.get(id) !== rt || wc.isDestroyed()) return;
      if (!isMainFrame && isPokeIdleUrl(url)) {
        const frame = webFrameMain.fromId(processId, routingId);
        if (frame) void frame.executeJavaScript(OFFICIAL_STREAMS_WS_TAP).catch(() => {});
      }
    });
    wc.on('dom-ready', () => {
      if (this.runtimes.get(id) !== rt || wc.isDestroyed()) return;
      this.applyZoom(id);
      if (isPokeIdleUrl(wc.getURL())) {
        void wc.insertCSS(POKEIDLE_DARK_BG_CSS).catch(() => {});
      }
      this.injectScripts(id, rt, wc);
    });
    wc.on('did-finish-load', () => {
      if (this.runtimes.get(id) !== rt || wc.isDestroyed()) return;
      if (this.overviewActive) wc.send('midgard:overviewActive', true);
      this.applyZoom(id);
      if (!wc.getURL().startsWith('chrome-error://')) {
        rt.reconnectAttempts = 0;
      }
      this.applyEco(id);
      this.syncEcoReadinessSubscription(id, rt, true);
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
      if (this.runtimes.get(id) !== rt) return;
      if (rt.visible) this.onFocus?.(id);
      this.refresh();
      this.onChange();
    });
    wc.on('blur', () => {
      if (this.runtimes.get(id) !== rt) return;
      this.refresh();
      this.onChange();
    });
    wc.on('did-stop-loading', () => {
      if (this.runtimes.get(id) !== rt) return;
      rt.loading = false;
      rt.crashed = false;
      this.setPhase(id, rt, 'running');
      this.onChange();
      this.refresh();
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
      this.clearGameReadiness(rt);
      rt.ecoReadinessActive = false;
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
        wc.loadURL(resolveSlotUrl(slot.url)).catch(() => {});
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
      this.streams.closeSlot(id);
      return;
    }
    this.setPhase(id, rt, 'stopping');
    const slot = this.getSlot(id);
    if (rt.warmTimer) clearTimeout(rt.warmTimer);
    if (rt.ecoPauseTimer) clearTimeout(rt.ecoPauseTimer);
    if (rt.gameReadinessTimer) clearTimeout(rt.gameReadinessTimer);
    if (rt.reconnectTimer) clearTimeout(rt.reconnectTimer);
    if (rt.crashReloadTimer) clearTimeout(rt.crashReloadTimer);
    if (rt.unresponsiveTimer) clearTimeout(rt.unresponsiveTimer);
    for (let i = this.reloadQueue.length - 1; i >= 0; i -= 1) {
      if (this.reloadQueue[i]?.id === id) this.reloadQueue.splice(i, 1);
    }
    this.runtimes.delete(id);
    this.rects.delete(id);
    this.overviewData.delete(id);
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
      if (!wc.isDestroyed()) (wc as { destroy?: () => void }).destroy?.();
    }
    this.streams.closeSlot(id);
    this.streams.ensureCheckTimer();
    this.syncReconnectTimer();
    if (slot) this.onLog('stop', slot.name, 'Conta parada');
    this.onChange();
  }

  stopAll(): void {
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
    for (const partition of this.preparedPartitions) this.disposePartition(partition);
  }

  syncAllStreams(): void {
    this.streams.syncAll();
  }

  syncStreamFlags(): void {
    this.streams.syncFlags();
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

  controlStreamHubView(slotId: string, selection: StreamHubSelection, action: StreamHubControlAction): void {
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
    if (this.checkingConnections || !this.getSettings().autoReconnect || !net.isOnline()) return;
    this.checkingConnections = true;
    try {
      await this.scanDisconnectedSlots();
    } finally {
      this.checkingConnections = false;
    }
  }

  private async scanDisconnectedSlots(): Promise<void> {
    const now = Date.now();
    for (const [id, rt] of this.runtimes) {
      if (!this.getSettings().autoReconnect || !net.isOnline()) break;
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
          2000,
        );
        if (
          disconnected &&
          this.runtimes.get(id) === rt &&
          this.liveWc(rt) === wc &&
          !rt.loading &&
          !rt.reconnectTimer &&
          !rt.warming &&
          wc.getURL() === url &&
          this.getSettings().autoReconnect &&
          net.isOnline()
        ) {
          rt.lastReconnectAt = Date.now();
          this.enqueueReload(id, 'Reconexão automática (queda detectada)');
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
      wc.reloadIgnoringCache();
      if (slot) this.onLog('reload', slot.name, reason);
    }
  }

  navigate(id: string): void {
    const rt = this.runtimes.get(id);
    const slot = this.getSlot(id);
    const wc = this.liveWc(rt);
    if (rt && slot && wc) {
      wc.loadURL(resolveSlotUrl(slot.url)).catch(() => {});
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

  focusSlot(id: string): void {
    const rt = this.runtimes.get(id);
    const wc = this.liveWc(rt);
    if (!rt || !wc || !this.hostVisible) return;
    rt.ecoGeneration++;
    rt.ecoRetryCount = 0;
    rt.restoreRetryCount = 0;
    if (rt.ecoPauseTimer) clearTimeout(rt.ecoPauseTimer);
    delete rt.ecoPauseTimer;
    rt.ecoState = this.snapshots.has(id) ? 'snapshot' : 'live';
    rt.visible = true;
    rt.visibleSince = Date.now();
    rt.view.setVisible(true);
    wc.focus();
    if (wc.isFocused()) {
      const rect = this.rects.get(id);
      if (rect?.ecoPaused) this.rects.set(id, { ...rect, ecoPaused: false });
      this.refresh();
    }
  }

  private findSlotIdByWebContents(sender: WebContents): string | null {
    for (const [id, rt] of this.runtimes) {
      if (rt.view.webContents === sender) return id;
    }
    return null;
  }

  private isEcoPauseRequested(id: string, rt: RuntimeEntry): boolean {
    const slot = this.getSlot(id);
    const rect = this.hostVisible ? this.rects.get(id) : undefined;
    const wc = this.liveWc(rt);
    return Boolean(
      slot &&
        wc &&
        rect &&
        slot.ecoMode !== 'normal' &&
        !rt.warming &&
        this.gameReadyForEco(rt) &&
        (rect.ecoPaused || !wc.isFocused()),
    );
  }

  private scheduleEcoModeSnapshot(id: string, rt: RuntimeEntry): void {
    if (rt.ecoState !== 'live' || rt.ecoPauseTimer) return;
    const slot = this.getSlot(id);
    if (!slot || slot.ecoMode === 'normal' || !this.isEcoPauseRequested(id, rt)) return;

    rt.ecoState = 'settling';
    const generation = rt.ecoGeneration;
    rt.ecoPauseTimer = setTimeout(() => {
      delete rt.ecoPauseTimer;
      if (
        this.runtimes.get(id) !== rt ||
        rt.ecoGeneration !== generation ||
        !this.hostVisible ||
        !this.isEcoPauseRequested(id, rt) ||
        this.getSlot(id)?.ecoMode === 'normal'
      ) {
        if (this.runtimes.get(id) === rt && rt.ecoGeneration === generation) rt.ecoState = 'live';
        return;
      }
      this.pauseView(id, rt);
    }, ECO_DEFOCUS_COOLDOWN_MS);
  }

  syncEcoMode(id?: string): void {
    let cleared = false;
    const ids = id ? [id] : [...this.runtimes.keys()];
    for (const one of ids) {
      const rt = this.runtimes.get(one);
      const slot = this.getSlot(one);
      if (!rt || !slot) continue;
      rt.ecoGeneration++;
      rt.ecoRetryCount = 0;
      if (rt.ecoPauseTimer) clearTimeout(rt.ecoPauseTimer);
      delete rt.ecoPauseTimer;
      rt.restoreRetryCount = 0;
      rt.ecoState = 'live';
      if (slot.ecoMode === 'normal' && this.snapshots.delete(one)) {
        this.snapshotChanges.set(one, null);
        cleared = true;
      }
      this.applyEco(one);
    }
    if (cleared) this.emitSnapshots();
    this.refresh();
  }

  notifyGameReady(sender: WebContents): void {
    const slotId = this.findSlotIdByWebContents(sender);
    if (!slotId) return;
    if (this.overviewActive) sender.send('midgard:overviewActive', true);
    const rt = this.runtimes.get(slotId);
    if (!rt?.warming || rt.loading) return;
    this.startWarmupTimer(slotId, rt, GAME_READY_SETTLE_MS);
  }

  private clearGameReadiness(rt: RuntimeEntry): void {
    if (rt.gameReadinessTimer) clearTimeout(rt.gameReadinessTimer);
    rt.gameReadinessTimer = undefined;
    rt.gameReadiness = null;
    rt.gameReadinessAt = 0;
  }

  private syncEcoReadinessSubscription(id: string, rt: RuntimeEntry, force = false): void {
    const slot = this.getSlot(id);
    const wc = this.liveWc(rt);
    const active = Boolean(
      slot?.ecoMode === 'eco' && wc && typeof wc.getURL === 'function' && isPokeIdleUrl(wc.getURL()),
    );
    if (!wc || wc.isDestroyed() || (!force && active === rt.ecoReadinessActive)) return;
    rt.ecoReadinessActive = active;
    wc.send('midgard:ecoReadinessActive', active);
  }

  private gameReadyForEco(rt: RuntimeEntry): boolean {
    const wc = this.liveWc(rt);
    const currentUrl = wc && typeof wc.getURL === 'function' ? wc.getURL() : '';
    return Boolean(
      wc &&
        (!isPokeIdleUrl(currentUrl) ||
          isGameReadyForEco(rt.gameReadiness, rt.gameReadinessAt, Date.now(), ECO_READINESS_STALE_MS)),
    );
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
    if (this.rects.get(id)?.ecoPaused) this.refresh();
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
      const wc = this.liveWc(rt);
      if (!rt || !slot || !wc) continue;
      this.syncEcoReadinessSubscription(one, rt);
      const ecoEnabled = slot.ecoMode !== 'normal';
      const ecoReady = ecoEnabled && !rt.warming && this.gameReadyForEco(rt);
      const rafIntervalMs = ecoReady
        ? rt.visible
          ? ECO_RAF_VISIBLE_INTERVAL_MS
          : ECO_RAF_HIDDEN_INTERVAL_MS
        : 0;
      this.syncEcoPageOptimizations(one, rt, rafIntervalMs, ecoReady && !rt.visible);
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

  private captureViewImage(
    id: string,
    rt: RuntimeEntry,
    emit = true,
    mode: 'live' | 'minimize' = 'live',
  ): Promise<boolean> {
    return this.captureViewImageOnce(id, rt, emit, mode);
  }

  private async captureViewImageOnce(
    id: string,
    rt: RuntimeEntry,
    emit = true,
    mode: 'live' | 'minimize' = 'live',
  ): Promise<boolean> {
    const generation = this.restoreGeneration;
    const ecoGeneration = rt.ecoGeneration;
    const layout = rt.layoutGeneration;
    const wc = this.liveWc(rt);
    const slot = this.getSlot(id);
    if (
      !wc ||
      !slot ||
      slot.ecoMode === 'normal' ||
      rt.loading ||
      (!this.hostVisible && mode !== 'minimize')
    ) {
      return false;
    }
    const expectedZoom = this.getEffectiveZoom(slot);
    if (Math.abs(wc.getZoomFactor() - expectedZoom) > 0.001) {
      this.applyZoom(id);
      return false;
    }
    if (!isRuntimeGeometrySettled(rt)) return false;

    try {
      const bounds = rt.view.getBounds();
      if (bounds.width < 2 || bounds.height < 2) return false;
      const key = [generation, ecoGeneration, layout, mode].join(':');
      if (rt.captureInFlight?.key !== key) {
        const capture =
          mode === 'minimize' ? wc.capturePage(undefined, { stayHidden: true }) : wc.capturePage();
        const pending = withCaptureDeadline(capture, 2_000).finally(() => {
          if (rt.captureInFlight?.promise === pending) delete rt.captureInFlight;
        });
        rt.captureInFlight = { key, promise: pending };
      }
      const img = await rt.captureInFlight.promise;
      if (
        !img ||
        this.runtimes.get(id) !== rt ||
        rt.ecoGeneration !== ecoGeneration ||
        layout !== rt.layoutGeneration ||
        generation !== this.restoreGeneration ||
        (!this.hostVisible && mode !== 'minimize') ||
        this.getSlot(id)?.ecoMode === 'normal' ||
        rt.loading ||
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
      if (Math.abs(dipW - bounds.width) > 4 || Math.abs(dipH - bounds.height) > 4) return false;

      const bitmap = img.toBitmap();
      const hash = createHash('sha256').update(bitmap).digest('hex');
      const sameFrame =
        rt.snapW === bounds.width &&
        rt.snapH === bounds.height &&
        rt.snapHash === hash &&
        this.snapshots.has(id);
      rt.snapW = bounds.width;
      rt.snapH = bounds.height;
      if (!sameFrame) {
        rt.snapHash = hash;
        const dataUrl = `data:image/png;base64,${img.toPNG().toString('base64')}`;
        if (this.snapshots.get(id)?.dataUrl !== dataUrl) {
          const frame = { dataUrl, revision: ++this.snapshotRevision };
          this.snapshots.set(id, frame);
          this.snapshotChanges.set(id, frame);
          if (emit) this.emitSnapshots();
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  private syncViewBounds(rt: RuntimeEntry, rect: Pick<LayoutRect, 'x' | 'y' | 'width' | 'height'>): void {
    const nextKey = `${rect.x},${rect.y},${rect.width},${rect.height}`;
    if (rt.boundsKey === nextKey) return;
    rt.layoutGeneration++;
    rt.boundsKey = nextKey;
    rt.snapW = 0;
    rt.snapH = 0;
    rt.boundsChangedAt = Date.now();
    rt.view.setBounds({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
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
    this.rects = next;
    this.refresh();
  }

  prepareHostHide(): void {
    if (!this.hostVisible || this.preparingHide) return;
    this.preparingHide = true;
    const hideGeneration = this.restoreGeneration;
    for (const [id, rt] of this.runtimes) {
      if (
        rt.visible &&
        this.getSlot(id)?.ecoMode !== 'normal' &&
        !rt.loading &&
        isRuntimeGeometrySettled(rt)
      ) {
        void (async () => {
          for (let attempt = 0; attempt <= ECO_CAPTURE_MAX_RETRIES; attempt++) {
            const captured = await this.captureViewImage(id, rt, true, 'minimize');
            if (hideGeneration !== this.restoreGeneration) return;
            if (captured && this.runtimes.get(id) === rt && this.getSlot(id)?.ecoMode !== 'normal') {
              rt.ecoState = 'snapshot';
              rt.ecoRetryCount = 0;
              rt.restoreRetryCount = 0;
              if (this.hostVisible && this.rects.has(id)) {
                rt.visible = false;
                rt.view.setVisible(false);
                this.applyEco(id);
                if (!this.isEcoPauseRequested(id, rt)) void this.revealAfterRestore(id, rt);
              }
              return;
            }
            if (attempt < ECO_CAPTURE_MAX_RETRIES) {
              await new Promise((resolve) => setTimeout(resolve, ECO_CAPTURE_RETRY_MS));
            }
          }
        })();
      }
    }
  }

  private async revealAfterRestore(id: string, rt: RuntimeEntry): Promise<void> {
    if (rt.ecoState === 'restoring' || (rt.restoreRetryCount ?? 0) >= ECO_RESTORE_MAX_ATTEMPTS) return;
    const generation = rt.ecoGeneration;
    const current = () =>
      this.hostVisible &&
      generation === rt.ecoGeneration &&
      this.runtimes.get(id) === rt &&
      this.getSlot(id)?.ecoMode !== 'normal' &&
      this.rects.has(id) &&
      !this.isEcoPauseRequested(id, rt) &&
      !rt.loading &&
      Boolean(this.liveWc(rt));
    const wc = this.liveWc(rt);
    if (!wc || !current()) return;

    rt.ecoState = 'restoring';
    rt.visible = true;
    rt.visibleSince = Date.now();
    rt.view.setVisible(true);
    this.applyEco(id);
    for (let attempt = 0; attempt < ECO_RESTORE_MAX_ATTEMPTS && current(); attempt++) {
      if (attempt > 0) {
        await new Promise((resolve) => setTimeout(resolve, 150 * attempt));
        if (!current()) return;
      }
      try {
        wc.invalidate();
        const frame = await withCaptureDeadline(wc.capturePage(), 700);
        rt.restoreRetryCount = (rt.restoreRetryCount ?? 0) + 1;
        if (frame && current() && hasGameFrame(frame)) {
          rt.ecoState = 'live';
          rt.restoreRetryCount = 0;
          rt.visible = true;
          rt.visibleSince = Date.now();
          rt.view.setVisible(true);
          if (this.snapshots.delete(id)) {
            this.snapshotChanges.set(id, null);
            this.emitSnapshots();
          }
          this.applyEco(id);
          return;
        }
      } catch {
        rt.restoreRetryCount = (rt.restoreRetryCount ?? 0) + 1;
      }
    }

    if (current()) {
      rt.ecoState = 'snapshot';
      rt.visible = false;
      rt.view.setVisible(false);
      this.applyEco(id);
    }
  }

  private finalizeEcoSnapshot(id: string, rt: RuntimeEntry): void {
    rt.ecoState = 'snapshot';
    rt.ecoRetryCount = 0;
    rt.restoreRetryCount = 0;
    rt.visible = false;
    rt.view.setVisible(false);
    this.applyEco(id);
  }

  acknowledgeSnapshot(id: string, revision: number): void {
    const rt = this.runtimes.get(id);
    const frame = this.snapshots.get(id);
    if (
      !rt ||
      !frame ||
      frame.revision !== revision ||
      rt.ecoState !== 'capturing' ||
      !this.hostVisible ||
      !this.rects.has(id) ||
      !this.isEcoPauseRequested(id, rt)
    ) {
      return;
    }
    this.finalizeEcoSnapshot(id, rt);
  }

  setHostVisible(visible: boolean): boolean {
    const next = Boolean(visible);
    if (this.hostVisible === next) return false;
    if (!next) {
      this.prepareHostHide();
    } else {
      this.preparingHide = false;
      this.restoreGeneration++;
      for (const rt of this.runtimes.values()) rt.restoreRetryCount = 0;
    }
    this.hostVisible = next;
    this.setOverviewActive(this.overviewPageActive);
    this.refresh();
    return true;
  }

  private pauseView(id: string, rt: RuntimeEntry): void {
    if (rt.ecoState === 'capturing' || rt.ecoState === 'snapshot' || rt.ecoState === 'failed') return;
    if (!this.isEcoPauseRequested(id, rt)) return;
    if (!isRuntimeViewSettled(rt)) {
      rt.ecoState = 'settling';
      rt.ecoPauseTimer = setTimeout(() => {
        delete rt.ecoPauseTimer;
        this.pauseView(id, rt);
      }, ECO_CAPTURE_RETRY_MS);
      return;
    }

    rt.ecoState = 'capturing';
    const generation = rt.ecoGeneration;
    const prevRevision = this.snapshots.get(id)?.revision ?? 0;
    void this.captureViewImage(id, rt, true, 'live').then((captured) => {
      if (this.runtimes.get(id) !== rt || rt.ecoGeneration !== generation) return;
      const stillPaused = this.isEcoPauseRequested(id, rt);
      if (captured && stillPaused) {
        if ((this.snapshots.get(id)?.revision ?? 0) === prevRevision) {
          this.finalizeEcoSnapshot(id, rt);
          return;
        }
        rt.ecoRetryCount = 0;
        rt.restoreRetryCount = 0;
        return;
      }
      if (!stillPaused) {
        rt.ecoState = 'live';
        rt.ecoRetryCount = 0;
        return;
      }
      rt.ecoRetryCount++;
      if (rt.ecoRetryCount <= ECO_CAPTURE_MAX_RETRIES) {
        rt.ecoState = 'settling';
        rt.ecoPauseTimer = setTimeout(() => {
          delete rt.ecoPauseTimer;
          this.pauseView(id, rt);
        }, ECO_CAPTURE_RETRY_MS);
      } else {
        rt.ecoState = 'failed';
        rt.visible = true;
        rt.view.setVisible(true);
        this.applyEco(id);
      }
    });
  }

  refresh(): void {
    for (const [id, rt] of this.runtimes) {
      const rect = this.hostVisible ? this.rects.get(id) : undefined;
      const slot = this.getSlot(id);
      const wc = this.liveWc(rt);
      if (rect) {
        this.syncViewBounds(rt, rect);
        this.applyZoom(id);
      }

      if (!rect || !slot || !wc) {
        if (rt.ecoPauseTimer) {
          clearTimeout(rt.ecoPauseTimer);
          rt.ecoGeneration++;
          if (rt.ecoState === 'settling') rt.ecoState = 'live';
        }
        if (rt.ecoState === 'restoring') {
          rt.ecoGeneration++;
          rt.ecoState = this.snapshots.has(id) ? 'snapshot' : 'live';
        }
        // The renderer can no longer acknowledge this frame, so a later pause must capture again.
        if (rt.ecoState === 'capturing') {
          rt.ecoGeneration++;
          rt.ecoState = 'live';
        }
        delete rt.ecoPauseTimer;
        if (rt.visible) {
          rt.visible = false;
          rt.view.setVisible(false);
          this.applyEco(id);
        }
        continue;
      }

      const shouldPauseEco = this.isEcoPauseRequested(id, rt);
      if (shouldPauseEco) {
        if (rt.ecoState === 'restoring') {
          rt.ecoGeneration++;
          rt.ecoState = this.snapshots.has(id) ? 'snapshot' : 'live';
        }
        if (rt.ecoState === 'snapshot') {
          if (rt.snapW !== rect.width || rt.snapH !== rect.height) {
            rt.ecoState = 'live';
            if (this.snapshots.delete(id)) {
              this.snapshotChanges.set(id, null);
              this.emitSnapshots();
            }
          } else {
            rt.restoreRetryCount = 0;
            rt.visible = false;
            rt.view.setVisible(false);
            this.applyEco(id);
            continue;
          }
        }
        if (rt.ecoState === 'failed') {
          rt.visible = true;
          rt.view.setVisible(true);
          this.applyEco(id);
          continue;
        }
        if (!rt.visible) {
          rt.visible = true;
          rt.visibleSince = Date.now();
          rt.view.setVisible(true);
        }
        this.applyEco(id);
        this.scheduleEcoModeSnapshot(id, rt);
        continue;
      }

      if (rt.ecoPauseTimer) clearTimeout(rt.ecoPauseTimer);
      delete rt.ecoPauseTimer;
      if (rt.ecoState === 'settling' || rt.ecoState === 'capturing' || rt.ecoState === 'failed') {
        rt.ecoGeneration++;
        rt.ecoState = 'live';
        rt.ecoRetryCount = 0;
      }
      if (this.snapshots.has(id) && slot.ecoMode !== 'normal') {
        void this.revealAfterRestore(id, rt);
        continue;
      }
      if (!rt.visible) {
        rt.visibleSince = Date.now();
        if (this.snapshots.has(id) && slot.ecoMode !== 'normal') {
          void this.revealAfterRestore(id, rt);
        } else {
          rt.ecoState = 'live';
          rt.visible = true;
          rt.view.setVisible(true);
          this.applyEco(id);
        }
      } else {
        rt.ecoState = 'live';
        this.applyEco(id);
      }
    }
  }
}
