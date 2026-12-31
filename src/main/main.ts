import fs from 'node:fs';
import path from 'node:path';
import { app, type BrowserWindow, nativeImage, powerMonitor, session, Tray } from 'electron';
import {
  type ActivityLogItem,
  type AppSnapshot,
  type HubSnapshot,
  MAX_CACHE_CLEAN_MINUTES,
  type MetricsUpdate,
  type Slot,
  type SlotMetrics,
  type StreamHubSelection,
  type UpdateStatus,
} from '../shared/types';
import { registerIpc } from './ipc/registerIpc';
import { partitionOf, type Slots } from './runtime/slots';
import { VoteViewManager } from './runtime/voteViews';
import { MetricsLogger, processMemoryMB } from './storage/metricsLogger';
import { newId, Store } from './storage/store';
import { initUpdater } from './updater';
import { openConnectionsWindow } from './windows/connectionsWindow';
import { createMainWindow } from './windows/mainWindow';
import { closeTrayMenu, isTrayMenuOpen, openTrayMenu, updateTrayMenu } from './windows/trayMenu';

const IS_MAC = process.platform === 'darwin';
const START_HIDDEN = process.argv.includes('--hidden');

// Cap per-partition disk cache and V8 heap to keep multi-account RAM/disk bounded.
app?.commandLine?.appendSwitch('disk-cache-size', '67108864');
app?.commandLine?.appendSwitch('media-cache-size', '16777216');
app?.commandLine?.appendSwitch(
  'js-flags',
  '--max-old-space-size=384 --compact-code-space --concurrent-marking-max-worker-num=1 --no-parallel-scavenge',
);
app?.commandLine?.appendSwitch('v8-cache-options', 'code');
app?.commandLine?.appendSwitch('disable-accelerated-video-decode');
app?.commandLine?.appendSwitch('no-pings');
app?.commandLine?.appendSwitch('disable-background-networking');
// Keep cross-origin iframes in the owning account's renderer instead of spawning extra OOPIF processes;
// account isolation remains enforced via separate persist:slot-* BrowserContexts.
app?.commandLine?.appendSwitch('disable-site-isolation-trials');
// Keep background timers at ~1Hz instead of Chromium's 1/min intensive throttling after 5 min,
// and disable unused Chromium background features/caches to trim RAM and extra processes.
app?.commandLine?.appendSwitch(
  'disable-features',
  'IntensiveWakeUpThrottling,Translate,MediaRouter,OptimizationHints,SpareRendererForSitePerProcess,BackForwardCache',
);

const MAX_LOGS = 40;
const ECO_IDLE_DESELECT_MS = 10_000;
const STAGGER_START_MS = 5_000;
const MEMORY_GUARD_COOLDOWN_MS = 180_000;
const MEMORY_GUARD_HITS_REQUIRED = 10;
const MEMORY_GUARD_WINDOW_MS = 10 * 60_000;
const MEMORY_GUARD_MAX_RELOADS = 3;
const FATAL_RESTART_WINDOW_MS = 60 * 60_000;
const FATAL_RESTART_MAX_IN_WINDOW = 3;

let win: BrowserWindow | null = null;
let streamHubWin: BrowserWindow | null = null;
let tray: Tray | null = null;
let store: Store;
let slots: Slots;
let voteViews: VoteViewManager | undefined;
let metricsLogger: MetricsLogger | null = null;
let lastMetricsLogAt = 0;
let quitting = false;
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let metricsTimer: ReturnType<typeof setInterval> | null = null;
let cacheTrimTimer: ReturnType<typeof setInterval> | null = null;
let cacheTrimIntervalMin = 0;
let autoReloadTimer: ReturnType<typeof setInterval> | null = null;
let autoReloadIntervalMin = 0;
let manualCacheClean: Promise<{ clearedSlots: number; freedMB: number }> | null = null;
let cacheCleanInFlight: Promise<{ clearedSlots: number; freedMB: number }> | null = null;
let ecoIdleTimer: ReturnType<typeof setTimeout> | null = null;
let resumeTimer: ReturnType<typeof setTimeout> | null = null;
let totalCpu = 0;
let totalMemoryMB = 0;
let lastTrayKey = '';
const logs: ActivityLogItem[] = [];
const pendingStartTimers = new Map<string, ReturnType<typeof setTimeout>>();
const lastMemoryGuardReload = new Map<string, number>();
const memoryGuardHits = new Map<string, number>();
const memoryGuardReloadHistory = new Map<string, { count: number; firstAt: number }>();
const memoryGuardPaused = new Set<string>();

function clearMemoryGuardState(id: string): void {
  lastMemoryGuardReload.delete(id);
  memoryGuardHits.delete(id);
  memoryGuardReloadHistory.delete(id);
  memoryGuardPaused.delete(id);
}

function clearAllMemoryGuardState(): void {
  memoryGuardHits.clear();
  memoryGuardReloadHistory.clear();
  memoryGuardPaused.clear();
}

function clearPendingStart(id: string): void {
  const timer = pendingStartTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    pendingStartTimers.delete(id);
  }
}

function clearAllPendingStarts(): void {
  for (const timer of pendingStartTimers.values()) clearTimeout(timer);
  pendingStartTimers.clear();
}

async function cleanupSlotResources(id: string): Promise<void> {
  clearPendingStart(id);
  clearMemoryGuardState(id);
  slots.stop(id);
  slots.clearSlotStreamAuth(id);
  await session
    .fromPartition(partitionOf(id))
    .clearStorageData()
    .catch(() => {});
}

function startSlotsStaggered(ids: string[]): void {
  if (quitting || !win || win.isDestroyed()) return;
  ids.forEach((id, index) => {
    clearPendingStart(id);
    if (index === 0) {
      if (!slots.isRunning(id)) slots.start(id);
      return;
    }
    const timer = setTimeout(() => {
      pendingStartTimers.delete(id);
      if (quitting || !win || win.isDestroyed()) return;
      const slot = findSlot(id);
      if (slot?.running && !slots.isRunning(id)) {
        slots.start(id);
      }
      syncEcoIdleTimer();
      pushState(true);
    }, index * STAGGER_START_MS);
    pendingStartTimers.set(id, timer);
  });
}

function syncEcoIdleTimer(): void {
  if (ecoIdleTimer) {
    clearTimeout(ecoIdleTimer);
    ecoIdleTimer = null;
  }
  if (!isHostActive()) return;
  const cur = store?.get().ui;
  if (!cur || !slots || cur.activePage !== 'workspace' || cur.viewMode !== 'grid' || !cur.activeSlotId) {
    return;
  }
  const active = findSlot(cur.activeSlotId);
  if (!active || active.ecoMode === 'normal' || !slots.isRunning(active.id)) return;

  const targetId = active.id;
  ecoIdleTimer = setTimeout(() => {
    ecoIdleTimer = null;
    if (quitting || !win || win.isDestroyed()) return;
    const latest = store.get().ui;
    if (latest.activePage === 'workspace' && latest.viewMode === 'grid' && latest.activeSlotId === targetId) {
      store.updateMemory((c) => {
        c.ui.activeSlotId = null;
      });
      slots.syncEcoMode(targetId);
      pushState(true);
    }
  }, ECO_IDLE_DESELECT_MS);
}

function getAssetPath(fileName: string): string {
  return path.resolve(__dirname, '../../assets', fileName);
}

function addLog(type: ActivityLogItem['type'], slotName: string, message: string): void {
  logs.unshift({
    id: newId(),
    timestamp: Date.now(),
    type,
    slotName,
    message,
  });
  if (logs.length > MAX_LOGS) logs.length = MAX_LOGS;
}

function findSlot(id: string): Slot | null {
  return store.get().slots.find((s) => s.id === id) || null;
}

function buildSnapshot(): AppSnapshot {
  const cfg = store.get();
  return {
    groups: cfg.groups,
    slots: cfg.slots,
    ui: cfg.ui,
    settings: cfg.settings,
    connections: cfg.connections ?? [],
    voteAccounts: cfg.voteAccounts ?? [],
    connectionAuth: slots ? slots.getConnectionAuthSnapshot(cfg.connections ?? []) : {},
    connectionStatus: slots ? slots.getConnectionStatusSnapshot(cfg.connections ?? []) : {},
    connectionChannelStatus: slots ? slots.getConnectionChannelStatusSnapshot(cfg.connections ?? []) : {},
    connectionPoints: slots ? slots.getConnectionPointsSnapshot() : {},
    gameBonus: slots ? slots.getGameBonus() : undefined,
    officialStreams: slots ? slots.getOfficialStreams() : { twitch: [], kick: [] },
    runtime: slots ? slots.getSnapshot() : {},
    streamStatus: slots ? slots.getStreamStatus(cfg.slots) : {},
    overview: slots ? slots.getOverviewMap() : {},
    logs: [...logs],
    totalCpu,
    totalMemoryMB,
  };
}

function buildHubSnapshot(streamStatus?: HubSnapshot['streamStatus']): HubSnapshot {
  const cfg = store.get();
  return {
    slots: cfg.slots.map((s) => ({ id: s.id, name: s.name })),
    streamStatus: streamStatus ?? (slots ? slots.getStreamStatus(cfg.slots) : {}),
    connections: cfg.connections ?? [],
    voteAccounts: cfg.voteAccounts ?? [],
    connectionAuth: slots ? slots.getConnectionAuthSnapshot(cfg.connections ?? []) : {},
    connectionStatus: slots ? slots.getConnectionStatusSnapshot(cfg.connections ?? []) : {},
    connectionChannelStatus: slots ? slots.getConnectionChannelStatusSnapshot(cfg.connections ?? []) : {},
    connectionPoints: slots ? slots.getConnectionPointsSnapshot() : {},
    gameBonus: slots ? slots.getGameBonus() : undefined,
    officialStreams: slots ? slots.getOfficialStreams() : { twitch: [], kick: [] },
  };
}

function isHostActive(): boolean {
  return Boolean(win && !win.isDestroyed() && win.isVisible() && !win.isMinimized());
}

function isStreamHubActive(): boolean {
  return Boolean(
    streamHubWin && !streamHubWin.isDestroyed() && streamHubWin.isVisible() && !streamHubWin.isMinimized(),
  );
}

function broadcastMetrics(update: MetricsUpdate): void {
  if (isHostActive()) {
    win!.webContents.send('midgard:metrics', update);
  }
}

function broadcastState(): void {
  const sendMain = isHostActive();
  const sendHub = isStreamHubActive();
  if (!sendMain && !sendHub) return;
  const snapshot = sendMain ? buildSnapshot() : undefined;
  if (snapshot) {
    win!.webContents.send('midgard:state', snapshot);
  }
  if (sendHub) {
    streamHubWin!.webContents.send('midgard:hubState', buildHubSnapshot(snapshot?.streamStatus));
  }
}

function pushState(immediate = false): void {
  if (quitting) {
    if (pushTimer) {
      clearTimeout(pushTimer);
      pushTimer = null;
    }
    return;
  }
  if (immediate) {
    if (pushTimer) {
      clearTimeout(pushTimer);
      pushTimer = null;
    }
    broadcastState();
    refreshTray();
    return;
  }
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    broadcastState();
    refreshTray();
  }, 60);
}

function showWindow(): void {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function buildTrayMenuState() {
  const cfg = store.get();
  const runtimeSnap = slots ? slots.getSnapshot() : {};
  return {
    logoPath: getAssetPath('brand/logo.png'),
    muteAll:
      cfg.slots.length > 0 ? cfg.slots.every((s) => s.muted || cfg.settings.muteAll) : cfg.settings.muteAll,
    allEco: cfg.slots.length > 0 && cfg.slots.every((s) => s.ecoMode !== 'normal'),
    totalCpu,
    totalMemoryMB,
    slots: cfg.slots.map((s) => ({
      id: s.id,
      name: s.name,
      running: slots ? slots.isRunning(s.id) : false,
      eco: s.ecoMode !== 'normal',
      cpuPercent: runtimeSnap[s.id]?.cpuPercent ?? 0,
      memoryMB: runtimeSnap[s.id]?.memoryMB ?? 0,
    })),
  };
}

function createTray(): void {
  const icon = nativeImage.createFromPath(getAssetPath('brand/avatar.png')).resize({ width: 32, height: 32 });
  tray = new Tray(icon);
  tray.setToolTip('Midgard');
  tray.on('click', () => {
    closeTrayMenu();
    if (!win || win.isDestroyed()) return;
    if (win.isVisible() && !win.isMinimized()) {
      slots?.prepareHostHide();
      win.hide();
    } else showWindow();
  });
  tray.on('right-click', () => {
    openTrayMenu(icon, buildTrayMenuState());
  });
  refreshTray();
}

function refreshTray(): void {
  if (!tray || tray.isDestroyed() || quitting) return;
  if (isTrayMenuOpen()) updateTrayMenu(buildTrayMenuState());
  const cfg = store.get();
  const runningCount = slots.getRunningCount();
  const nextKey = `${runningCount}:${cfg.slots.length}`;
  if (nextKey === lastTrayKey) return;
  lastTrayKey = nextKey;

  tray.setToolTip(`Midgard · ${runningCount}/${cfg.slots.length} contas ativas`);
}

// [Metrics & Memory Guard]
function pollMetrics(): void {
  if (!slots) return;
  const now = Date.now();
  const shouldWriteSoakLog = Boolean(metricsLogger) && now - lastMetricsLogAt >= 60_000;
  const guardLimit = store.get().settings.memoryGuardMB;
  const hostActive = isHostActive();
  const trayOpen = isTrayMenuOpen();
  if (!hostActive && !trayOpen && guardLimit <= 0 && !shouldWriteSoakLog) return;

  const metrics = app.getAppMetrics();
  if (shouldWriteSoakLog) {
    lastMetricsLogAt = now;
    metricsLogger?.logMetrics(metrics, {
      streamPids: slots.getStreamPids(),
      gamePids: slots.getPids().values(),
      streamFlags: store.get().settings.streamFlags,
    });
  }
  if (!hostActive && !trayOpen && guardLimit <= 0) return;

  const byPid = new Map<number, { cpu: number; memMB: number }>();
  let appCpu = 0;
  let appMem = 0;

  for (const proc of metrics) {
    const cpu = Number(proc.cpu.percentCPUUsage.toFixed(1));
    const memMB = processMemoryMB(proc.memory);
    appCpu += cpu;
    appMem += memMB;
    byPid.set(proc.pid, { cpu, memMB });
  }

  totalCpu = Number(appCpu.toFixed(1));
  totalMemoryMB = appMem;

  const slotPids = slots.getPids();
  const pidShareCount = new Map<number, number>();
  for (const [, pid] of slotPids) {
    pidShareCount.set(pid, (pidShareCount.get(pid) ?? 0) + 1);
  }

  let reloadedThisTick = false;
  const recoveryLimit = guardLimit * 0.85;
  const slotMetrics: Record<string, SlotMetrics> = {};
  for (const [slotId, pid] of slotPids) {
    const m = byPid.get(pid);
    if (!m) {
      memoryGuardHits.delete(slotId);
      continue;
    }
    const shareCount = pidShareCount.get(pid) ?? 1;
    const slotCpu = Number((m.cpu / shareCount).toFixed(1));
    const slotMemMB = Math.round(m.memMB / shareCount);
    slots.updateMetrics(slotId, slotCpu, slotMemMB);
    slotMetrics[slotId] = { cpuPercent: slotCpu, memoryMB: slotMemMB };
    if (guardLimit <= 0 || slots.isLoading(slotId) || slots.isWarming(slotId)) {
      memoryGuardHits.delete(slotId);
    } else {
      if (slotMemMB <= guardLimit) {
        memoryGuardHits.delete(slotId);
        if (slotMemMB <= recoveryLimit) {
          memoryGuardPaused.delete(slotId);
        }
      } else if (!reloadedThisTick) {
        const hits = (memoryGuardHits.get(slotId) ?? 0) + 1;
        memoryGuardHits.set(slotId, hits);
        if (
          hits >= MEMORY_GUARD_HITS_REQUIRED &&
          !memoryGuardPaused.has(slotId) &&
          now - (lastMemoryGuardReload.get(slotId) ?? 0) >= MEMORY_GUARD_COOLDOWN_MS
        ) {
          const hist = memoryGuardReloadHistory.get(slotId);
          const withinWindow = hist && now - hist.firstAt < MEMORY_GUARD_WINDOW_MS;
          if (withinWindow && hist.count >= MEMORY_GUARD_MAX_RELOADS) {
            memoryGuardPaused.add(slotId);
            const slot = findSlot(slotId);
            if (slot) {
              addLog('memory', slot.name, `Memory Guard pausado (uso base acima de ${guardLimit} MB)`);
            }
            pushState();
          } else {
            reloadedThisTick = true;
            memoryGuardReloadHistory.set(
              slotId,
              withinWindow ? { count: hist.count + 1, firstAt: hist.firstAt } : { count: 1, firstAt: now },
            );
            lastMemoryGuardReload.set(slotId, now);
            memoryGuardHits.delete(slotId);
            slots.enqueueReload(slotId, `Memory Guard (${slotMemMB} MB > ${guardLimit} MB)`);
          }
        }
      }
    }
  }

  if (hostActive) {
    broadcastMetrics({ totalCpu, totalMemoryMB, slots: slotMetrics });
  }
  if (trayOpen) {
    updateTrayMenu(buildTrayMenuState());
  }
}

// [Session Cache Cleanup]
function clearAllSessionsCache(manual = false): Promise<{ clearedSlots: number; freedMB: number }> {
  if (manual) {
    if (manualCacheClean) return manualCacheClean;
    const pending = cacheCleanInFlight;
    manualCacheClean = (pending ? pending.then(() => runCacheClean(true)) : runCacheClean(true)).finally(
      () => {
        manualCacheClean = null;
      },
    );
    return manualCacheClean;
  }
  return manualCacheClean ?? cacheCleanInFlight ?? runCacheClean(false);
}

function runCacheClean(manual: boolean): Promise<{ clearedSlots: number; freedMB: number }> {
  cacheCleanInFlight = (async () => {
    const targetSlots = manual ? store.get().slots : store.get().slots.filter((s) => slots.isRunning(s.id));
    const slotSessions = targetSlots.map((s) => session.fromPartition(partitionOf(s.id)));
    const allSessions = [session.defaultSession, ...slotSessions];
    const storages: ('shadercache' | 'cachestorage')[] = manual
      ? ['shadercache', 'cachestorage']
      : ['cachestorage'];
    const beforeBytesList = await Promise.all(allSessions.map((ses) => ses.getCacheSize().catch(() => null)));

    let failCount = 0;
    let slotOkCount = 0;
    await Promise.all(
      allSessions.map(async (ses, idx) => {
        try {
          await ses.clearCache();
          await ses.clearStorageData({ storages });
          if (idx > 0) slotOkCount += 1;
        } catch {
          failCount += 1;
        }
      }),
    );

    const afterBytesList = await Promise.all(allSessions.map((ses) => ses.getCacheSize().catch(() => null)));
    let freedBytes = 0;
    for (let i = 0; i < allSessions.length; i += 1) {
      const before = beforeBytesList[i];
      const after = afterBytesList[i];
      if (typeof before === 'number' && typeof after === 'number') {
        freedBytes += Math.max(0, before - after);
      }
    }
    const freedMB = Math.round((freedBytes / (1024 * 1024)) * 10) / 10;
    if (manual || failCount > 0) {
      const suffix = failCount > 0 ? ` · ${failCount} falha(s)` : '';
      addLog(
        failCount > 0 ? 'crash' : 'memory',
        'Cache',
        `Cache limpo em ${slotOkCount}/${targetSlots.length} conta(s)${freedMB > 0 ? ` (-${freedMB} MB)` : ''}${suffix}`,
      );
      pushState();
    }
    return { clearedSlots: slotOkCount, freedMB };
  })().finally(() => {
    cacheCleanInFlight = null;
  });
  return cacheCleanInFlight;
}

function syncCacheTrimTimer(): void {
  const minutes = Math.min(
    MAX_CACHE_CLEAN_MINUTES,
    Math.max(0, Math.round(store.get().settings.autoCacheCleanMinutes || 0)),
  );
  if (quitting || minutes <= 0) {
    if (cacheTrimTimer) {
      clearInterval(cacheTrimTimer);
      cacheTrimTimer = null;
    }
    cacheTrimIntervalMin = 0;
    return;
  }
  if (cacheTrimTimer && cacheTrimIntervalMin === minutes) return;
  if (cacheTrimTimer) clearInterval(cacheTrimTimer);
  cacheTrimIntervalMin = minutes;
  cacheTrimTimer = setInterval(() => {
    if (!quitting && slots && slots.getRunningCount() > 0) {
      void clearAllSessionsCache(false);
    }
  }, minutes * 60_000);
}

function syncAutoReloadTimer(): void {
  const minutes = Math.min(
    MAX_CACHE_CLEAN_MINUTES,
    Math.max(0, Math.round(store.get().settings.autoReloadMinutes || 0)),
  );
  if (quitting || minutes <= 0) {
    if (autoReloadTimer) {
      clearInterval(autoReloadTimer);
      autoReloadTimer = null;
    }
    autoReloadIntervalMin = 0;
    return;
  }
  if (autoReloadTimer && autoReloadIntervalMin === minutes) return;
  if (autoReloadTimer) clearInterval(autoReloadTimer);
  autoReloadIntervalMin = minutes;
  autoReloadTimer = setInterval(() => {
    if (!quitting && slots && slots.getRunningCount() > 0) {
      slots.reloadAllStaggered('Auto-reinício periódico', STAGGER_START_MS);
    }
  }, minutes * 60_000);
}

// [Lifecycle & Fatal Error Handling]
function shouldRelaunchAfterFatalError(): boolean {
  try {
    const statePath = path.join(app.getPath('userData'), 'logs', 'fatal-restarts.json');
    const now = Date.now();
    let timestamps: number[] = [];
    if (fs.existsSync(statePath)) {
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8')) as unknown;
      if (Array.isArray(parsed)) {
        timestamps = parsed.filter(
          (ts): ts is number =>
            typeof ts === 'number' && Number.isFinite(ts) && now - ts < FATAL_RESTART_WINDOW_MS,
        );
      }
    }
    if (timestamps.length >= FATAL_RESTART_MAX_IN_WINDOW) return false;
    timestamps.push(now);
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify(timestamps), 'utf8');
    return true;
  } catch {
    return false;
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
}

let handlingFatalError = false;
process.on('uncaughtException', (err) => {
  console.error('[Main] Uncaught exception:', err);
  metricsLogger?.logError('uncaughtException', err);
  if (handlingFatalError) return;
  handlingFatalError = true;
  const wasQuitting = quitting;
  quitting = true;
  try {
    store?.flushSync();
  } catch {
    // Best-effort flush before exit.
  }
  if (!wasQuitting && shouldRelaunchAfterFatalError()) {
    app.relaunch();
  }
  app.exit(1);
});

process.on('unhandledRejection', (reason) => {
  console.error('[Main] Unhandled rejection:', reason);
  metricsLogger?.logError('unhandledRejection', reason);
});

const openHub = (slotId: string, selection?: StreamHubSelection) =>
  openConnectionsWindow(
    {
      getWindow: () => streamHubWin,
      setWindow: (next) => {
        streamHubWin = next;
      },
      getSlots: () => slots,
      isQuitting: () => quitting,
      getAssetPath,
      broadcastState,
    },
    slotId,
    selection,
  );

if (gotLock) {
  app.whenReady().then(() => {
    const userDataDir = app.getPath('userData');
    store = new Store(userDataDir);
    store.updateMemory((cfg) => {
      cfg.ui.activePage = 'overview';
    });
    metricsLogger = new MetricsLogger(userDataDir);
    app.on('child-process-gone', (_event, details) => {
      const reason = details?.reason ?? 'unknown';
      const exitCode = details?.exitCode ?? -1;
      metricsLogger?.logCrash('child-process-gone', details.type, reason, exitCode);
      addLog('crash', details.type, `Processo auxiliar encerrou (${reason})`);
    });
    voteViews = new VoteViewManager((accountId, loggedIn) => {
      if (isHostActive()) {
        win!.webContents.send('midgard:voteAuthChanged', accountId, loggedIn);
      }
    });
    registerIpc({
      staggerStartMs: STAGGER_START_MS,
      getMainWindow: () => win,
      getConnectionsWindow: () => streamHubWin,
      getStore: () => store,
      getSlots: () => slots,
      getVoteViews: () => voteViews,
      isQuitting: () => quitting,
      quitApp: () => {
        quitting = true;
        app.quit();
      },
      showWindow,
      findSlot,
      addLog,
      buildSnapshot,
      buildHubSnapshot,
      pushState,
      syncEcoIdleTimer,
      syncCacheTrimTimer,
      syncAutoReloadTimer,
      clearMemoryGuardState,
      clearAllMemoryGuardState,
      clearPendingStart,
      clearAllPendingStarts,
      cleanupSlotResources,
      startSlotsStaggered,
      openConnectionsWindow: openHub,
      clearAllSessionsCache,
    });
    initUpdater((next: UpdateStatus) => {
      if (isHostActive()) {
        win!.webContents.send('midgard:updateStatus', next);
      }
    });
    createMainWindow({
      isMac: IS_MAC,
      startHidden: START_HIDDEN,
      getStore: () => store,
      getMetricsLogger: () => metricsLogger,
      isQuitting: () => quitting,
      setQuitting: (next) => {
        quitting = next;
      },
      setMainWindow: (next) => {
        win = next;
      },
      setSlots: (next) => {
        slots = next;
      },
      findSlot,
      addLog,
      pushState,
      syncEcoIdleTimer,
      startSlotsStaggered,
      openConnectionsWindow: openHub,
      getAssetPath,
    });
    createTray();
    metricsTimer = setInterval(pollMetrics, 3000);
    syncCacheTrimTimer();
    syncAutoReloadTimer();
    powerMonitor.on('resume', () => {
      if (resumeTimer) clearTimeout(resumeTimer);
      resumeTimer = setTimeout(() => {
        resumeTimer = null;
        if (!quitting && slots && store.get().settings.autoReconnect) {
          slots.reloadAllStaggered('Reconexão automática pós-suspensão', STAGGER_START_MS);
        }
      }, 10_000);
    });
  });
}

app.on('before-quit', () => {
  quitting = true;
  store?.flushSync();
  clearAllPendingStarts();
  if (resumeTimer) {
    clearTimeout(resumeTimer);
    resumeTimer = null;
  }
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
  if (ecoIdleTimer) {
    clearTimeout(ecoIdleTimer);
    ecoIdleTimer = null;
  }
  if (metricsTimer) clearInterval(metricsTimer);
  if (cacheTrimTimer) {
    clearInterval(cacheTrimTimer);
    cacheTrimTimer = null;
  }
  if (autoReloadTimer) {
    clearInterval(autoReloadTimer);
    autoReloadTimer = null;
  }
  if (streamHubWin && !streamHubWin.isDestroyed()) {
    streamHubWin.destroy();
    streamHubWin = null;
  }
  closeTrayMenu();
  voteViews?.destroyAll();
  slots?.stopAll();
  tray?.destroy();
});

app.on('window-all-closed', () => {
  if (!IS_MAC && quitting) {
    app.quit();
  }
});

app.on('activate', () => {
  if (!gotLock) return;
  if (!win || win.isDestroyed()) {
    clearAllPendingStarts();
    for (const s of store?.get().slots ?? []) {
      clearMemoryGuardState(s.id);
    }
    slots?.stopAll();
    createMainWindow({
      isMac: IS_MAC,
      startHidden: false,
      getStore: () => store,
      getMetricsLogger: () => metricsLogger,
      isQuitting: () => quitting,
      setQuitting: (next) => {
        quitting = next;
      },
      setMainWindow: (next) => {
        win = next;
      },
      setSlots: (next) => {
        slots = next;
      },
      findSlot,
      addLog,
      pushState,
      syncEcoIdleTimer,
      startSlotsStaggered,
      openConnectionsWindow: openHub,
      getAssetPath,
    });
  } else {
    showWindow();
  }
});
