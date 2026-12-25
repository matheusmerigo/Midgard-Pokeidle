import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, Tray, dialog, ipcMain, nativeImage, powerMonitor, powerSaveBlocker, session } from 'electron';
import {
  MAX_CACHE_CLEAN_MINUTES,
  MAX_STREAMS_PER_SLOT,
  type ActivityLogItem,
  type AppSnapshot,
  type EcoMode,
  type GridPreset,
  type HubSnapshot,
  type LayoutRect,
  type MetricsUpdate,
  type NavPage,
  type Settings,
  type Slot,
  type SlotExtension,
  type SlotInput,
  type SlotMetrics,
  type SlotScript,
  type StreamHubSelection,
  type StreamPlatform,
  type UpdateStatus,
  type ViewMode,
} from '../shared/types';
import {
  Store,
  cleanEcoMode,
  cleanExtensions,
  cleanName,
  cleanScripts,
  cleanUrl,
  newId,
  normalizeStreamUrl,
  sanitizeSettingsPatch,
} from './storage/store';
import { Slots, partitionOf } from './runtime/slots';
import { installChromeWebStoreExtension, readManifestName, searchChromeWebStore } from './extensions/extensions';
import { createSplashWindow, type SplashController } from './windows/splash';
import { MetricsLogger } from './storage/metricsLogger';
import { closeTrayMenu, isTrayMenuOpen, isTrayWebContents, openTrayMenu, updateTrayMenu } from './windows/trayMenu';
import {
  checkForUpdates,
  downloadUpdate,
  getUpdateStatus,
  initUpdater,
  installUpdate,
  isInstallingUpdate,
} from './updater';
import type { TrayAction } from '../preload/tray';

const IS_MAC = process.platform === 'darwin';
const START_HIDDEN = process.argv.includes('--hidden');

// Cap per-partition disk cache and V8 heap to keep multi-account RAM/disk bounded.
app?.commandLine?.appendSwitch('disk-cache-size', '67108864');
app?.commandLine?.appendSwitch('media-cache-size', '16777216');
app?.commandLine?.appendSwitch('js-flags', '--max-old-space-size=384 --compact-code-space');
app?.commandLine?.appendSwitch('v8-cache-options', 'code');
app?.commandLine?.appendSwitch('no-pings');
const MAX_LOGS = 40;
const ECO_IDLE_DESELECT_MS = 120_000;
const STAGGER_START_MS = 5_000;
const MEMORY_GUARD_COOLDOWN_MS = 180_000;
const MEMORY_GUARD_HITS_REQUIRED = 10;
const MEMORY_GUARD_WINDOW_MS = 10 * 60_000;
const MEMORY_GUARD_MAX_RELOADS = 3;

// Keep background timers at ~1Hz instead of Chromium's 1/min intensive throttling after 5 min,
// and disable unused Chromium background features to trim RAM/CPU.
app?.commandLine?.appendSwitch(
  'disable-features',
  'IntensiveWakeUpThrottling,Translate,MediaRouter,OptimizationHints',
);

let win: BrowserWindow | null = null;
let streamHubWin: BrowserWindow | null = null;
let splash: SplashController | null = null;
let tray: Tray | null = null;
let store: Store;
let slots: Slots;
let metricsLogger: MetricsLogger | null = null;
let lastMetricsLogAt = 0;
let quitting = false;
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let metricsTimer: ReturnType<typeof setInterval> | null = null;
let cacheTrimTimer: ReturnType<typeof setInterval> | null = null;
let cacheTrimIntervalMin = 0;
let manualCacheClean: Promise<{ clearedSlots: number; freedMB: number }> | null = null;
let cacheCleanInFlight: Promise<{ clearedSlots: number; freedMB: number }> | null = null;
let ecoIdleTimer: ReturnType<typeof setTimeout> | null = null;
let resumeTimer: ReturnType<typeof setTimeout> | null = null;
let powerBlockerId: number | null = null;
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
  await slots.unloadSlotExtensions(id);
  await session.fromPartition(partitionOf(id)).clearStorageData().catch(() => {});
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
        pushState(true);
      }
    }, index * STAGGER_START_MS);
    pendingStartTimers.set(id, timer);
  });
}

function syncEcoIdleTimer(): void {
  if (ecoIdleTimer) {
    clearTimeout(ecoIdleTimer);
    ecoIdleTimer = null;
  }
  const { ui, slots: allSlots } = store.get();
  if (ui.activePage !== 'workspace' || ui.viewMode !== 'grid' || !ui.activeSlotId) return;
  const active = allSlots.find((s) => s.id === ui.activeSlotId);
  if (!active || active.ecoMode !== 'eco') return;
  if (!slots || !slots.isRunning(active.id)) return;

  const targetId = active.id;
  ecoIdleTimer = setTimeout(() => {
    ecoIdleTimer = null;
    const cur = store.get().ui;
    if (cur.activePage === 'workspace' && cur.viewMode === 'grid' && cur.activeSlotId === targetId) {
      store.updateMemory((c) => {
        c.ui.activeSlotId = null;
      });
      pushState(true);
    }
  }, ECO_IDLE_DESELECT_MS);
}

const logs: ActivityLogItem[] = [];
let totalCpu = 0;
let totalMemoryMB = 0;
let lastTrayKey = '';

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
    runtime: slots.getSnapshot(),
    streamStatus: slots ? slots.getStreamStatus(cfg.slots) : {},
    logs: [...logs],
    totalCpu,
    totalMemoryMB,
  };
}

function buildHubSnapshot(): HubSnapshot {
  const cfg = store.get();
  return {
    slots: cfg.slots.map((s) => ({ id: s.id, name: s.name })),
    streamStatus: slots ? slots.getStreamStatus(cfg.slots) : {},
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

function syncPowerSaveBlocker(): void {
  const hasRunning = Boolean(slots && store.get().slots.some((s) => slots.isRunning(s.id)));
  const shouldBlock = !quitting && store.get().settings.preventSleep && hasRunning;
  if (shouldBlock) {
    if (powerBlockerId === null || !powerSaveBlocker.isStarted(powerBlockerId)) {
      powerBlockerId = powerSaveBlocker.start('prevent-app-suspension');
    }
  } else if (powerBlockerId !== null) {
    if (powerSaveBlocker.isStarted(powerBlockerId)) {
      powerSaveBlocker.stop(powerBlockerId);
    }
    powerBlockerId = null;
  }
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
  if (sendMain) {
    win!.webContents.send('midgard:state', buildSnapshot());
  }
  if (sendHub) {
    streamHubWin!.webContents.send('midgard:hubState', buildHubSnapshot());
  }
}

function pushState(immediate = false): void {
  syncPowerSaveBlocker();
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

function applyLoginItem(): void {
  if (process.platform === 'linux') return;
  const openAtLogin = store.get().settings.openAtLogin;
  app.setLoginItemSettings({
    openAtLogin,
    args: openAtLogin ? ['--hidden'] : [],
  });
}

function buildTrayMenuState() {
  const cfg = store.get();
  const runtimeSnap = slots ? slots.getSnapshot() : {};
  return {
    logoPath: getAssetPath('logo.png'),
    muteAll: cfg.slots.length > 0 ? cfg.slots.every((s) => s.muted || cfg.settings.muteAll) : cfg.settings.muteAll,
    allEco: cfg.slots.length > 0 && cfg.slots.every((s) => s.ecoMode === 'eco'),
    totalCpu,
    totalMemoryMB,
    slots: cfg.slots.map((s) => ({
      id: s.id,
      name: s.name,
      running: slots ? slots.isRunning(s.id) : false,
      eco: s.ecoMode === 'eco',
      cpuPercent: runtimeSnap[s.id]?.cpuPercent ?? 0,
      memoryMB: runtimeSnap[s.id]?.memoryMB ?? 0,
    })),
  };
}

function createTray(): void {
  const icon = nativeImage.createFromPath(getAssetPath('avatar.png')).resize({ width: 32, height: 32 });
  tray = new Tray(icon);
  tray.setToolTip('Midgard');
  tray.on('click', () => {
    closeTrayMenu();
    if (!win || win.isDestroyed()) return;
    if (win.isVisible() && !win.isMinimized()) win.hide();
    else showWindow();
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
    metricsLogger?.logMetrics(metrics);
  }
  if (!hostActive && !trayOpen && guardLimit <= 0) return;

  const byPid = new Map<number, { cpu: number; memMB: number }>();

  let appCpu = 0;
  let appMem = 0;

  for (const proc of metrics) {
    const cpu = Number(proc.cpu.percentCPUUsage.toFixed(1));
    const memKB = proc.memory.privateBytes ?? proc.memory.workingSetSize;
    const memMB = Math.round(memKB / 1024);
    appCpu += cpu;
    appMem += memMB;
    byPid.set(proc.pid, { cpu, memMB });
  }

  totalCpu = Number(appCpu.toFixed(1));
  totalMemoryMB = appMem;

  let reloadedThisTick = false;
  const recoveryLimit = guardLimit * 0.85;
  const slotMetrics: Record<string, SlotMetrics> = {};
  for (const [slotId, pid] of slots.getPids()) {
    const m = byPid.get(pid);
    if (!m) continue;
    slots.updateMetrics(slotId, m.cpu, m.memMB);
    slotMetrics[slotId] = { cpuPercent: m.cpu, memoryMB: m.memMB };
    if (guardLimit > 0 && !slots.isLoading(slotId) && !slots.isWarming(slotId)) {
      if (m.memMB <= guardLimit) {
        memoryGuardHits.delete(slotId);
        if (m.memMB <= recoveryLimit) {
          memoryGuardPaused.delete(slotId);
        }
      } else if (!reloadedThisTick) {
        const hits = (memoryGuardHits.get(slotId) ?? 0) + 1;
        memoryGuardHits.set(slotId, hits);
        const now = Date.now();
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
            slots.enqueueReload(slotId, `Memory Guard (${m.memMB} MB > ${guardLimit} MB)`);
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

function isTrustedUiUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  const devUrl = !app.isPackaged ? process.env.VITE_DEV_SERVER_URL : undefined;
  if (devUrl) {
    try {
      return parsed.origin === new URL(devUrl).origin;
    } catch {
      return false;
    }
  }
  if (parsed.protocol !== 'file:') return false;
  try {
    const actual = path.resolve(fileURLToPath(parsed));
    const expected = path.resolve(__dirname, '../../dist/index.html');
    return process.platform === 'win32'
      ? actual.toLowerCase() === expected.toLowerCase()
      : actual === expected;
  } catch {
    return false;
  }
}

function isTrustedUiSender(
  event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent,
  scope: 'main' | 'both',
): boolean {
  const sender = event.sender;
  const frame = event.senderFrame;
  if (!frame || frame !== sender.mainFrame) return false;
  if (!isTrustedUiUrl(frame.url)) return false;
  if (win && !win.isDestroyed() && sender === win.webContents) return true;
  if (scope === 'both' && streamHubWin && !streamHubWin.isDestroyed() && sender === streamHubWin.webContents) {
    return true;
  }
  return false;
}

function handleUiIpc<A extends unknown[], R>(
  channel: string,
  handler: (event: Electron.IpcMainInvokeEvent, ...args: A) => R,
  scope: 'main' | 'both' = 'main',
): void {
  ipcMain.handle(channel, (event, ...args: unknown[]) => {
    if (!isTrustedUiSender(event, scope)) {
      throw new Error(`Unauthorized IPC sender on ${channel}`);
    }
    return handler(event, ...(args as A));
  });
}

function lockUiNavigation(wc: Electron.WebContents): void {
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (event, targetUrl) => {
    if (!isTrustedUiUrl(targetUrl)) {
      event.preventDefault();
    }
  });
}

function registerIpc(): void {
  handleUiIpc('midgard:getSnapshot', () => {
    slots.replaySnapshots();
    return buildSnapshot();
  });
  handleUiIpc('midgard:getHubSnapshot', () => buildHubSnapshot(), 'both');

  handleUiIpc(
    'midgard:setUi',
    (
      _e,
      rawPatch: unknown,
    ) => {
      if (!rawPatch || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) return;
      const p = rawPatch as Record<string, unknown>;
      const validPages: NavPage[] = ['overview', 'workspace', 'accounts', 'settings'];
      const validModes: ViewMode[] = ['focus', 'grid'];
      const patch: Partial<{
        activePage: NavPage;
        activeGroupId: string;
        activeSlotId: string | null;
        viewMode: ViewMode;
        gridPreset: GridPreset;
      }> = {};
      if (typeof p.activePage === 'string' && validPages.includes(p.activePage as NavPage)) {
        patch.activePage = p.activePage as NavPage;
      }
      if (typeof p.activeGroupId === 'string') patch.activeGroupId = p.activeGroupId;
      if (p.activeSlotId === null || typeof p.activeSlotId === 'string') {
        patch.activeSlotId = p.activeSlotId;
      }
      if (typeof p.viewMode === 'string' && validModes.includes(p.viewMode as ViewMode)) {
        patch.viewMode = p.viewMode as ViewMode;
      }
      if (typeof p.gridPreset === 'string' && (p.gridPreset === 'auto' || /^\d+x\d+$/.test(p.gridPreset))) {
        patch.gridPreset = p.gridPreset as GridPreset;
      }
      const prevGridPreset = store.get().ui.gridPreset;
      const persists = Boolean(patch.activePage || patch.activeGroupId || patch.viewMode || patch.gridPreset);
      const applyPatch = (c: ReturnType<Store['get']>) => {
        if (patch.activePage) c.ui.activePage = patch.activePage;
        if (patch.activeGroupId && c.groups.some((g) => g.id === patch.activeGroupId)) {
          c.ui.activeGroupId = patch.activeGroupId;
          if (patch.activeSlotId === undefined) {
            const belongs = c.slots.some(
              (s) => s.id === c.ui.activeSlotId && s.groupId === c.ui.activeGroupId,
            );
            if (!belongs) {
              const nextViewMode = patch.viewMode ?? c.ui.viewMode;
              c.ui.activeSlotId =
                nextViewMode === 'grid'
                  ? null
                  : (c.slots.find((s) => s.groupId === c.ui.activeGroupId)?.id ?? null);
            }
          }
        }
        if (patch.activeSlotId !== undefined) c.ui.activeSlotId = patch.activeSlotId;
        if (patch.viewMode) c.ui.viewMode = patch.viewMode;
        if (patch.gridPreset) c.ui.gridPreset = patch.gridPreset;
      };
      if (persists) store.update(applyPatch);
      else store.updateMemory(applyPatch);
      if (patch.viewMode) slots.applyZoom();
      if (patch.gridPreset && patch.gridPreset !== prevGridPreset) slots.warmAll();
      syncEcoIdleTimer();
      pushState(true);
    },
  );

  handleUiIpc('midgard:setLayout', (_e, rects: LayoutRect[]) => {
    slots.setLayout(rects);
  });

  ipcMain.on('midgard:slotInteraction', (event) => {
    slots.notifyInteractionByWebContents(event.sender);
    syncEcoIdleTimer();
  });

  handleUiIpc('midgard:addGroup', (_e, name: string) => {
    const id = newId();
    store.update((c) => {
      const wasEmpty = c.groups.length === 0;
      c.groups.push({ id, name: cleanName(name, 'Novo Grupo') });
      if (wasEmpty) {
        for (const s of c.slots) {
          if (!s.groupId) s.groupId = id;
        }
      }
      c.ui.activeGroupId = id;
    });
    pushState(true);
  });

  handleUiIpc('midgard:renameGroup', (_e, id: string, name: string) => {
    store.update((c) => {
      const group = c.groups.find((g) => g.id === id);
      if (!group) return;
      group.name = cleanName(name, group.name);
    });
    pushState(true);
  });

  handleUiIpc('midgard:removeGroup', async (_e, id: string) => {
    const cfg = store.get();
    const group = cfg.groups.find((g) => g.id === id);
    if (!group) return;
    const members = cfg.slots.filter((s) => s.groupId === id);
    for (const s of members) {
      await cleanupSlotResources(s.id);
    }
    store.update((c) => {
      c.slots = c.slots.filter((s) => s.groupId !== id);
      c.groups = c.groups.filter((g) => g.id !== id);
      if (c.ui.activeGroupId === id) c.ui.activeGroupId = c.groups[0]?.id ?? '';
      if (c.ui.activeSlotId && !c.slots.some((s) => s.id === c.ui.activeSlotId)) {
        const nextGroupSlots = c.groups.length === 0 ? c.slots : c.slots.filter((s) => s.groupId === c.ui.activeGroupId);
        c.ui.activeSlotId = c.ui.viewMode === 'grid' ? null : nextGroupSlots[0]?.id ?? null;
      }
    });
    syncEcoIdleTimer();
    pushState(true);
  });

  handleUiIpc('midgard:addSlot', (_e, input: SlotInput) => {
    const url = cleanUrl(input.url);
    if (!url) return { error: 'URL inválida. Use algo como https://pokeidle.io' };
    const id = newId();
    const cfg = store.get();
    const groupId =
      input.groupId && cfg.groups.some((g) => g.id === input.groupId)
        ? input.groupId
        : cfg.ui.activeGroupId || cfg.groups[0]?.id || '';
    store.update((c) => {
      c.slots.push({
        id,
        groupId,
        name: cleanName(input.name, new URL(url).hostname),
        url,
        running: true,
        muted: false,
        ecoMode: cleanEcoMode(input.ecoMode, c.settings.defaultEcoMode),
        zoomFactor: 1,
        focusZoomFactor: 1,
      });
      c.ui.activeSlotId = id;
    });
    slots.start(id);
    syncEcoIdleTimer();
    pushState(true);
    return { ok: true };
  });

  handleUiIpc(
    'midgard:updateSlot',
    async (
      _e,
      id: string,
      patch: Partial<
        SlotInput & {
          ecoMode: EcoMode;
          zoomFactor: number;
          focusZoomFactor: number;
          extensions: SlotExtension[];
          scripts: SlotScript[];
        }
      >,
    ) => {
    const existing = findSlot(id);
    if (!existing) return;
    let urlChanged = false;
    let cleanedUrl: string | undefined;
    let extensionsChanged = false;
    let scriptsChanged = false;
    if (patch.url !== undefined) {
      const cleaned = cleanUrl(patch.url);
      if (!cleaned) return { error: 'URL inválida.' };
      urlChanged = cleaned !== existing.url;
      cleanedUrl = cleaned;
    }
    store.update((c) => {
      const s = c.slots.find((one) => one.id === id);
      if (!s) return;
      if (patch.name !== undefined) s.name = cleanName(patch.name, s.name);
      if (cleanedUrl !== undefined) s.url = cleanedUrl;
      if (patch.groupId && c.groups.some((g) => g.id === patch.groupId)) s.groupId = patch.groupId;
      if (patch.ecoMode) s.ecoMode = cleanEcoMode(patch.ecoMode, s.ecoMode);
      if (typeof patch.zoomFactor === 'number' && Number.isFinite(patch.zoomFactor)) {
        s.zoomFactor = Math.min(2, Math.max(0.4, patch.zoomFactor));
      }
      if (typeof patch.focusZoomFactor === 'number' && Number.isFinite(patch.focusZoomFactor)) {
        s.focusZoomFactor = Math.min(2, Math.max(0.4, patch.focusZoomFactor));
      }
      if (Array.isArray(patch.extensions)) {
        extensionsChanged = true;
        s.extensions = cleanExtensions(patch.extensions);
      }
      if (Array.isArray(patch.scripts)) {
        scriptsChanged = true;
        s.scripts = cleanScripts(patch.scripts);
      }
    });
    if (patch.ecoMode) {
      slots.applyEco(id);
      syncEcoIdleTimer();
    }
    if (
      (typeof patch.zoomFactor === 'number' && Number.isFinite(patch.zoomFactor)) ||
      (typeof patch.focusZoomFactor === 'number' && Number.isFinite(patch.focusZoomFactor))
    ) {
      slots.applyZoom(id);
    }
    if (extensionsChanged) {
      await slots.syncExtensions(id);
      if (slots.isRunning(id) && !urlChanged) slots.reload(id, 'Extensões atualizadas');
    } else if (scriptsChanged && slots.isRunning(id) && !urlChanged) {
      slots.reload(id, 'Scripts atualizados');
    }
    if (urlChanged) slots.navigate(id);
    pushState(true);
    return { ok: true };
  });

  handleUiIpc('midgard:pickExtensionFolder', async () => {
    if (!win || win.isDestroyed()) return { canceled: true };
    const res = await dialog.showOpenDialog(win, {
      title: 'Selecionar pasta da extensão (manifest.json)',
      properties: ['openDirectory'],
    });
    if (res.canceled || !res.filePaths[0]) return { canceled: true };
    const dir = res.filePaths[0];
    const manifestPath = path.join(dir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      return { error: 'A pasta selecionada não contém um manifest.json.' };
    }
    const name = cleanName(readManifestName(dir, path.basename(dir)), path.basename(dir));
    return { ok: true, name, path: dir };
  });

  handleUiIpc('midgard:searchExtensions', async (_e, query: string) => {
    try {
      const results = await searchChromeWebStore(String(query ?? ''));
      return { ok: true, results };
    } catch {
      return { error: 'Não foi possível pesquisar na Chrome Web Store.' };
    }
  });

  handleUiIpc('midgard:installWebStoreExtension', async (_e, idOrUrl: string, preferredName?: string) => {
    try {
      const rootDir = path.join(app.getPath('userData'), 'extensions');
      const installed = await installChromeWebStoreExtension(String(idOrUrl ?? ''), rootDir, preferredName);
      return { ok: true, name: cleanName(installed.name, installed.id), path: installed.path };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Falha ao instalar extensão.';
      return { error: msg };
    }
  });

  handleUiIpc('midgard:pickScriptFile', async () => {
    if (!win || win.isDestroyed()) return { canceled: true };
    const res = await dialog.showOpenDialog(win, {
      title: 'Selecionar Userscript (.user.js / .js)',
      properties: ['openFile'],
      filters: [{ name: 'Scripts JavaScript', extensions: ['js'] }],
    });
    if (res.canceled || !res.filePaths[0]) return { canceled: true };
    const file = res.filePaths[0];
    let name = path.basename(file).replace(/\.user\.js$/i, '').replace(/\.js$/i, '');
    try {
      const fh = await fs.promises.open(file, 'r');
      try {
        const buf = Buffer.alloc(2048);
        const { bytesRead } = await fh.read(buf, 0, 2048, 0);
        const head = buf.subarray(0, bytesRead).toString('utf8');
        const match = head.match(/@name\s+([^\r\n]+)/i);
        if (match?.[1]) name = cleanName(match[1], name);
      } finally {
        await fh.close();
      }
    } catch {
      // Fallback to filename.
    }
    return { ok: true, name, path: file };
  });

  handleUiIpc('midgard:removeSlot', async (_e, id: string) => {
    const slot = findSlot(id);
    if (!slot) return;
    await cleanupSlotResources(id);
    store.update((c) => {
      c.slots = c.slots.filter((s) => s.id !== id);
      if (c.ui.activeSlotId === id) {
        const groupSlots = c.groups.length === 0 ? c.slots : c.slots.filter((s) => s.groupId === c.ui.activeGroupId);
        c.ui.activeSlotId = c.ui.viewMode === 'grid' ? null : groupSlots[0]?.id ?? null;
      }
    });
    syncEcoIdleTimer();
    pushState(true);
  });

  handleUiIpc('midgard:reorderSlot', (_e, id: string, toIndex: number) => {
    store.update((c) => {
      const slot = c.slots.find((s) => s.id === id);
      if (!slot) return;
      const groupSlots = c.slots.filter((s) => s.groupId === slot.groupId);
      const fromIndex = groupSlots.findIndex((s) => s.id === id);
      const clampedTo = Math.max(0, Math.min(groupSlots.length - 1, Math.round(toIndex)));
      if (fromIndex === -1 || fromIndex === clampedTo) return;
      const [moved] = groupSlots.splice(fromIndex, 1);
      if (!moved) return;
      groupSlots.splice(clampedTo, 0, moved);
      let gi = 0;
      c.slots = c.slots.map((s) => (s.groupId === slot.groupId ? groupSlots[gi++] ?? s : s));
    });
    pushState(true);
  });

  handleUiIpc('midgard:clearSlotData', async (_e, id: string) => {
    const slot = findSlot(id);
    if (!slot) return;
    const wasRunning = slots.isRunning(id);
    if (wasRunning) slots.stop(id);
    try {
      await session.fromPartition(partitionOf(id)).clearStorageData();
      slots.clearSlotStreamAuth(id);
      void slots.refreshStreamAuth(id);
      addLog('reload', slot.name, 'Dados da sessão apagados');
    } catch {
      addLog('crash', slot.name, 'Falha ao apagar dados da sessão');
    } finally {
      if (wasRunning && findSlot(id)?.running) slots.start(id);
      pushState(true);
    }
  });

  handleUiIpc('midgard:toggleSlotRunning', (_e, id: string, running?: boolean) => {
    const slot = findSlot(id);
    if (!slot) return;
    const next = running !== undefined ? running : !slots.isRunning(id);
    store.update((c) => {
      const s = c.slots.find((one) => one.id === id);
      if (s) s.running = next;
    });
    clearPendingStart(id);
    if (next) slots.start(id);
    else {
      clearMemoryGuardState(id);
      slots.stop(id);
    }
    syncEcoIdleTimer();
    pushState(true);
  });

  handleUiIpc('midgard:setSlotsRunning', (_e, ids: string[], running: boolean) => {
    const validIds = Array.isArray(ids)
      ? [...new Set(ids)].filter((id) => typeof id === 'string' && Boolean(findSlot(id)))
      : [];
    if (validIds.length === 0) return;

    if (!running) {
      store.update((c) => {
        const set = new Set(validIds);
        for (const s of c.slots) {
          if (set.has(s.id)) s.running = false;
        }
      });
      for (const id of validIds) {
        clearPendingStart(id);
        clearMemoryGuardState(id);
        slots.stop(id);
      }
    } else {
      store.update((c) => {
        const set = new Set(validIds);
        for (const s of c.slots) {
          if (set.has(s.id)) s.running = true;
        }
      });
      const toStart = validIds.filter((id) => !slots.isRunning(id));
      startSlotsStaggered(toStart);
    }
    syncEcoIdleTimer();
    pushState(true);
  });

  handleUiIpc('midgard:reloadSlot', (_e, id: string) => {
    slots.reload(id);
    pushState(true);
  });

  handleUiIpc('midgard:toggleSlotMute', (_e, id: string) => {
    let applyAll = false;
    store.update((c) => {
      const s = c.slots.find((one) => one.id === id);
      if (!s) return;
      const currentlyMuted = s.muted || c.settings.muteAll;
      const nextMuted = !currentlyMuted;
      if (!nextMuted && c.settings.muteAll) {
        for (const other of c.slots) {
          if (other.id !== id) other.muted = true;
        }
        c.settings.muteAll = false;
        applyAll = true;
      }
      s.muted = nextMuted;
    });
    if (applyAll) slots.applyMute();
    else slots.applyMute(id);
    pushState(true);
  });

  handleUiIpc('midgard:openStreamHub', (_e, slotId: string, selection?: StreamHubSelection) => {
    openStreamHubWindow(slotId, selection);
  });

  handleUiIpc(
    'midgard:addSlotStream',
    (_e, slotId: string, platform: StreamPlatform, rawUrlOrChannel: string) => {
      const slot = findSlot(slotId);
      if (!slot) return { error: 'Conta não encontrada.' };
      if ((platform !== 'twitch' && platform !== 'kick') || typeof rawUrlOrChannel !== 'string') {
        return { error: 'Plataforma ou canal inválido.' };
      }
      const normalized = normalizeStreamUrl(platform, rawUrlOrChannel);
      if (String(rawUrlOrChannel ?? '').trim() && !normalized) {
        return { error: `Link inválido para ${platform === 'twitch' ? 'Twitch' : 'Kick'}.` };
      }
      const existing = (slot.streams ?? []).find((st) => st.platform === platform && st.url === normalized);
      if (existing) {
        store.update((c) => {
          const s = c.slots.find((one) => one.id === slotId);
          const item = s?.streams?.find((st) => st.id === existing.id);
          if (item) item.enabled = true;
        });
        slots.resetStreamCrashState(slotId, existing.id);
        slots.syncStream(slotId);
        pushState(true);
        return { ok: true, streamId: existing.id };
      }
      if ((slot.streams?.length ?? 0) >= MAX_STREAMS_PER_SLOT) {
        return { error: `Limite de ${MAX_STREAMS_PER_SLOT} lives por conta atingido.` };
      }
      const streamId = newId();
      store.update((c) => {
        const s = c.slots.find((one) => one.id === slotId);
        if (!s) return;
        s.streams = [...(s.streams ?? []), { id: streamId, platform, url: normalized, enabled: true }];
      });
      slots.syncStream(slotId);
      pushState(true);
      return { ok: true, streamId };
    },
    'both',
  );

  handleUiIpc('midgard:toggleSlotStream', (_e, slotId: string, streamId: string, enabled?: boolean) => {
    const slot = findSlot(slotId);
    if (!slot) return;
    if (enabled !== undefined && typeof enabled !== 'boolean') return;
    let nextEnabled = false;
    store.update((c) => {
      const s = c.slots.find((one) => one.id === slotId);
      const item = s?.streams?.find((st) => st.id === streamId);
      if (item) {
        item.enabled = enabled ?? !item.enabled;
        nextEnabled = item.enabled;
      }
    });
    if (nextEnabled) slots.resetStreamCrashState(slotId, streamId);
    slots.syncStream(slotId);
    pushState(true);
  }, 'both');

  handleUiIpc('midgard:removeSlotStream', (_e, slotId: string, streamId: string) => {
    const slot = findSlot(slotId);
    if (!slot) return;
    store.update((c) => {
      const s = c.slots.find((one) => one.id === slotId);
      if (s?.streams) s.streams = s.streams.filter((st) => st.id !== streamId);
    });
    slots.syncStream(slotId);
    pushState(true);
  }, 'both');

  handleUiIpc(
    'midgard:setStreamHubView',
    (
      _e,
      slotId: string | null,
      selection: StreamHubSelection | null,
      rect: { x: number; y: number; width: number; height: number } | null,
    ) => {
      if (!slots) return;
      slots.setStreamHubView(streamHubWin, slotId, selection, rect);
    },
    'both',
  );

  handleUiIpc(
    'midgard:controlStreamHubView',
    (_e, slotId: string, selection: StreamHubSelection, action: 'back' | 'reload' | 'home') => {
      slots?.controlStreamHubView(slotId, selection, action);
    },
    'both',
  );

  handleUiIpc('midgard:streamHubMinimize', () => {
    if (streamHubWin && !streamHubWin.isDestroyed()) streamHubWin.minimize();
  }, 'both');

  handleUiIpc('midgard:streamHubMaximize', () => {
    if (!streamHubWin || streamHubWin.isDestroyed()) return;
    if (streamHubWin.isMaximized()) streamHubWin.unmaximize();
    else streamHubWin.maximize();
  }, 'both');

  handleUiIpc('midgard:streamHubClose', () => {
    if (streamHubWin && !streamHubWin.isDestroyed()) streamHubWin.close();
  }, 'both');

  handleUiIpc('midgard:refreshStreamAuth', async (_e, id: string) => {
    if (!slots || !findSlot(id)) return;
    await slots.refreshStreamAuth(id);
    pushState(true);
  }, 'both');

  handleUiIpc('midgard:cycleEcoMode', (_e, id: string) => {
    store.update((c) => {
      const s = c.slots.find((one) => one.id === id);
      if (!s) return;
      s.ecoMode = s.ecoMode === 'normal' ? 'eco' : 'normal';
      addLog('eco', s.name, `Modo alterado para ${s.ecoMode.toUpperCase()}`);
    });
    slots.applyEco(id);
    syncEcoIdleTimer();
    pushState(true);
  });

  handleUiIpc('midgard:updateSettings', (_e, rawPatch: Partial<Settings>) => {
    const patch = rawPatch && typeof rawPatch === 'object' && !Array.isArray(rawPatch) ? rawPatch : {};
    store.update((c) => {
      c.settings = sanitizeSettingsPatch(c.settings, patch);
    });
    if (patch.memoryGuardMB !== undefined) {
      memoryGuardHits.clear();
      memoryGuardReloadHistory.clear();
      memoryGuardPaused.clear();
    }
    slots.applyMute();
    slots.syncReconnectTimer();
    syncCacheTrimTimer();
    applyLoginItem();
    if (patch.twitchChannels !== undefined || patch.kickChannels !== undefined) {
      slots.syncAllStreams();
    }
    pushState(true);
  });

  handleUiIpc('midgard:clearAllCache', () => clearAllSessionsCache(true));

  handleUiIpc('midgard:getUpdateStatus', () => getUpdateStatus());
  handleUiIpc('midgard:checkForUpdates', () => checkForUpdates());
  handleUiIpc('midgard:downloadUpdate', () => downloadUpdate());
  handleUiIpc('midgard:installUpdate', () => {
    if (getUpdateStatus().status !== 'downloaded') return false;
    store?.flushSync();
    return installUpdate();
  });

  handleUiIpc('midgard:exportConfig', async () => {
    if (!win || win.isDestroyed()) return { canceled: true };
    const res = await dialog.showSaveDialog(win, {
      title: 'Exportar backup do Midgard',
      defaultPath: 'midgard-backup.json',
      filters: [{ name: 'Backup JSON', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    const cfg = store.get();
    const payload = {
      version: app.getVersion(),
      exportedAt: new Date().toISOString(),
      groups: cfg.groups,
      slots: cfg.slots,
      settings: cfg.settings,
    };
    await fs.promises.writeFile(res.filePath, JSON.stringify(payload, null, 2), 'utf8');
    return { ok: true, path: res.filePath };
  });

  handleUiIpc('midgard:importConfig', async () => {
    if (!win || win.isDestroyed()) return { canceled: true };
    const res = await dialog.showOpenDialog(win, {
      title: 'Importar backup do Midgard',
      properties: ['openFile'],
      filters: [{ name: 'Backup JSON', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePaths[0]) return { canceled: true };
    try {
      const text = await fs.promises.readFile(res.filePaths[0], 'utf8');
      const parsed = JSON.parse(text) as unknown;
      const validated = store.validateBackup(parsed);
      const prevSlotIds = store.get().slots.map((s) => s.id);
      const summary = store.applyBackup(validated);
      const replacedSlots = typeof parsed === 'object' && parsed !== null && 'slots' in parsed && Array.isArray(parsed.slots);
      clearAllPendingStarts();
      slots.stopAll();
      for (const oldId of prevSlotIds) {
        clearMemoryGuardState(oldId);
        if (replacedSlots) {
          await slots.unloadSlotExtensions(oldId);
          slots.clearSlotStreamAuth(oldId);
        }
      }
      applyLoginItem();
      syncCacheTrimTimer();
      slots.syncReconnectTimer();
      const runningIds = store.get().slots.filter((s) => s.running).map((s) => s.id);
      startSlotsStaggered(runningIds);
      syncEcoIdleTimer();
      pushState(true);
      return { ok: true, groups: summary.groups, slots: summary.slots };
    } catch (err) {
      return {
        error: err instanceof Error ? err.message : 'Não foi possível importar o arquivo de backup.',
      };
    }
  });

  handleUiIpc('midgard:winMinimize', () => {
    if (win && !win.isDestroyed()) win.minimize();
  });

  handleUiIpc('midgard:winMaximize', () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });

  handleUiIpc('midgard:winClose', () => {
    if (win && !win.isDestroyed()) win.close();
  });

  ipcMain.on('midgard:trayClose', (event) => {
    if (!isTrayWebContents(event.sender)) return;
    closeTrayMenu();
  });

  ipcMain.on('midgard:trayAction', (event, action: TrayAction, slotId?: string) => {
    if (!isTrayWebContents(event.sender)) return;
    if (quitting || !slots) return;
    if (action === 'toggle-mute-all') {
      store.update((c) => {
        const currentlyAllMuted =
          c.slots.length > 0
            ? c.slots.every((s) => s.muted || c.settings.muteAll)
            : c.settings.muteAll;
        const nextMuted = !currentlyAllMuted;
        c.settings.muteAll = false;
        for (const s of c.slots) s.muted = nextMuted;
      });
      slots.applyMute();
      pushState(true);
      return;
    }
    if (action === 'toggle-eco-all') {
      const nextEco = store.get().slots.every((s) => s.ecoMode === 'eco') ? 'normal' : 'eco';
      store.update((c) => {
        for (const s of c.slots) s.ecoMode = nextEco;
      });
      slots.applyEco();
      syncEcoIdleTimer();
      pushState(true);
      return;
    }
    if (action === 'reload-all') {
      slots.reloadAllStaggered('Recarregada pela bandeja', STAGGER_START_MS);
      pushState(true);
      return;
    }
    if (action === 'reload-slot' && slotId) {
      if (slots.isRunning(slotId)) {
        slots.reload(slotId, 'Recarregada pela bandeja');
      }
      pushState(true);
      return;
    }
    if (action === 'toggle-slot' && slotId) {
      const target = findSlot(slotId);
      if (!target) return;
      const next = !slots.isRunning(slotId);
      store.update((c) => {
        const s = c.slots.find((one) => one.id === slotId);
        if (s) s.running = next;
      });
      clearPendingStart(slotId);
      if (next) slots.start(slotId);
      else {
        clearMemoryGuardState(slotId);
        slots.stop(slotId);
      }
      syncEcoIdleTimer();
      pushState(true);
      return;
    }
    if (action === 'toggle-all-running') {
      const allSlots = store.get().slots;
      const anyRunning = allSlots.some((s) => slots.isRunning(s.id));
      if (anyRunning) {
        clearAllPendingStarts();
        store.update((c) => {
          for (const s of c.slots) s.running = false;
        });
        for (const s of allSlots) {
          clearMemoryGuardState(s.id);
          slots.stop(s.id);
        }
      } else {
        store.update((c) => {
          for (const s of c.slots) s.running = true;
        });
        startSlotsStaggered(allSlots.map((s) => s.id));
      }
      syncEcoIdleTimer();
      pushState(true);
      return;
    }
    if (action === 'focus-slot' && slotId) {
      closeTrayMenu();
      const target = findSlot(slotId);
      if (!target) return;
      store.update((c) => {
        c.ui.activePage = 'workspace';
        c.ui.activeGroupId = target.groupId;
        c.ui.activeSlotId = target.id;
        c.ui.viewMode = 'focus';
        const s = c.slots.find((one) => one.id === target.id);
        if (s) s.running = true;
      });
      if (!slots.isRunning(target.id)) slots.start(target.id);
      slots.applyZoom();
      showWindow();
      syncEcoIdleTimer();
      pushState(true);
      return;
    }
    if (action === 'quit') {
      closeTrayMenu();
      quitting = true;
      app.quit();
    }
  });
}

function openStreamHubWindow(slotId: string, selection?: StreamHubSelection): void {
  if (quitting) return;
  if (streamHubWin && !streamHubWin.isDestroyed()) {
    if (streamHubWin.isMinimized()) streamHubWin.restore();
    streamHubWin.show();
    streamHubWin.focus();
    streamHubWin.webContents.send('midgard:streamHubFocus', { slotId, selection });
    return;
  }

  const icon = nativeImage.createFromPath(getAssetPath('avatar.png'));
  const hub = new BrowserWindow({
    title: 'Midgard · Conexões',
    width: 1120,
    height: 700,
    minWidth: 820,
    minHeight: 520,
    show: false,
    frame: false,
    backgroundColor: '#0A0A0A',
    icon,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.resolve(__dirname, '../preload/connections.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  streamHubWin = hub;
  lockUiNavigation(hub.webContents);

  hub.on('show', () => broadcastState());
  hub.on('restore', () => broadcastState());
  hub.on('maximize', () => {
    if (!hub.isDestroyed()) hub.webContents.send('midgard:streamHubMaximized', true);
  });
  hub.on('unmaximize', () => {
    if (!hub.isDestroyed()) hub.webContents.send('midgard:streamHubMaximized', false);
  });
  hub.on('closed', () => {
    if (streamHubWin === hub) {
      slots?.clearStreamHubView();
      streamHubWin = null;
    }
  });
  hub.once('ready-to-show', () => {
    if (!hub.isDestroyed()) {
      hub.show();
      hub.focus();
    }
  });
  hub.webContents.on('did-finish-load', () => {
    if (hub.isDestroyed()) return;
    hub.webContents.send('midgard:streamHubMaximized', hub.isMaximized());
    hub.webContents.send('midgard:streamHubFocus', { slotId, selection });
  });

  const devUrl = !app.isPackaged ? process.env.VITE_DEV_SERVER_URL : undefined;
  if (devUrl) {
    const url = new URL(devUrl);
    url.searchParams.set('view', 'stream-hub');
    url.searchParams.set('slotId', slotId);
    void hub.loadURL(url.toString());
  } else {
    void hub.loadFile(path.resolve(__dirname, '../../dist/index.html'), {
      query: { view: 'stream-hub', slotId },
    });
  }
}

function createWindow(): void {
  const icon = nativeImage.createFromPath(getAssetPath('avatar.png'));
  const savedBounds = store.get().ui.windowBounds;
  if (!START_HIDDEN) {
    splash = createSplashWindow(icon, {
      25: getAssetPath('splash-25.png'),
      50: getAssetPath('splash-50.png'),
      75: getAssetPath('splash-75.png'),
      100: getAssetPath('splash-100.png'),
    });
  }

  const validWidth = typeof savedBounds?.width === 'number' && savedBounds.width >= 400 ? savedBounds.width : 1320;
  const validHeight = typeof savedBounds?.height === 'number' && savedBounds.height >= 300 ? savedBounds.height : 820;
  const validPos =
    typeof savedBounds?.x === 'number' &&
    typeof savedBounds?.y === 'number' &&
    savedBounds.x > -10000 &&
    savedBounds.y > -10000;

  win = new BrowserWindow({
    title: 'Midgard',
    width: validWidth,
    height: validHeight,
    ...(validPos ? { x: savedBounds!.x, y: savedBounds!.y } : {}),
    minWidth: 960,
    minHeight: 600,
    show: false,
    frame: false,
    backgroundColor: '#0A0A0A',
    icon,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.resolve(__dirname, '../preload/main.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (process.platform === 'win32') {
    win.hookWindowMessage(0x00a1, (wParam) => {
      if (quitting) return;
      const hitTest = wParam.length >= 4 ? wParam.readUInt32LE(0) : 0;
      if (hitTest !== 2) return;
      const cur = store.get().ui;
      if (cur.activePage === 'workspace' && cur.viewMode === 'grid' && cur.activeSlotId) {
        store.updateMemory((c) => {
          c.ui.activeSlotId = null;
        });
        syncEcoIdleTimer();
        pushState(true);
      }
    });
  }

  let boundsSaveTimer: NodeJS.Timeout | null = null;
  const persistWindowBounds = () => {
    if (boundsSaveTimer) {
      clearTimeout(boundsSaveTimer);
      boundsSaveTimer = null;
    }
    if (!win || win.isDestroyed() || win.isMinimized()) return;
    const isMax = win.isMaximized();
    const prev = store.get().ui.windowBounds;
    const normal = isMax ? win.getNormalBounds() : win.getBounds();
    store.update((c) => {
      c.ui.windowBounds = {
        x: normal.x ?? prev?.x,
        y: normal.y ?? prev?.y,
        width: normal.width || prev?.width || 1320,
        height: normal.height || prev?.height || 820,
        maximized: isMax,
      };
    });
  };
  const schedulePersistWindowBounds = () => {
    if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
    boundsSaveTimer = setTimeout(() => {
      boundsSaveTimer = null;
      persistWindowBounds();
    }, 250);
  };

  slots = new Slots({
    win,
    getSlot: findSlot,
    getSettings: () => store.get().settings,
    getViewMode: () => store.get().ui.viewMode,
    isMuted: (slot) => slot.muted || store.get().settings.muteAll,
    onChange: pushState,
    onFocus: (id) => {
      if (store.get().ui.activeSlotId !== id) {
        store.updateMemory((c) => {
          c.ui.activeSlotId = id;
        });
        pushState(true);
      }
      syncEcoIdleTimer();
    },
    onSnapshots: (snaps) => {
      if (win && !win.isDestroyed()) {
        win.webContents.send('midgard:snapshots', snaps);
      }
    },
    onOpenStreamFromGame: (slotId, platform, rawUrl) => {
      const slot = findSlot(slotId);
      if (!slot) return;
      const normalized = normalizeStreamUrl(platform, rawUrl);
      const existing = (slot.streams ?? []).find((st) => st.platform === platform && st.url === normalized);
      let targetStreamId = existing?.id;
      if (existing) {
        if (!existing.enabled) {
          store.update((c) => {
            const s = c.slots.find((one) => one.id === slotId);
            const item = s?.streams?.find((st) => st.id === existing.id);
            if (item) item.enabled = true;
          });
        }
      } else if ((slot.streams?.length ?? 0) < MAX_STREAMS_PER_SLOT) {
        targetStreamId = newId();
        store.update((c) => {
          const s = c.slots.find((one) => one.id === slotId);
          if (!s) return;
          s.streams = [...(s.streams ?? []), { id: targetStreamId!, platform, url: normalized, enabled: true }];
        });
      }
      slots.syncStream(slotId);
      pushState(true);
      openStreamHubWindow(
        slotId,
        targetStreamId ? { kind: 'stream', streamId: targetStreamId } : undefined,
      );
    },
    onLog: addLog,
    onProcessCrash: (target, reason, exitCode) => {
      metricsLogger?.logCrash('render-process-gone', target, reason, exitCode);
    },
  });

  const updateHostVisibility = () => {
    if (!win || win.isDestroyed()) return;
    const visible = win.isVisible() && !win.isMinimized();
    if (slots.setHostVisible(visible) && visible) {
      pushState(true);
      win.webContents.send('midgard:updateStatus', getUpdateStatus());
    }
  };
  lockUiNavigation(win.webContents);

  win.on('show', updateHostVisibility);
  win.on('hide', updateHostVisibility);
  win.on('minimize', updateHostVisibility);
  win.on('restore', () => {
    updateHostVisibility();
    if (win && !win.isDestroyed() && win.isMinimized()) {
      setImmediate(updateHostVisibility);
    }
  });
  win.on('focus', updateHostVisibility);
  win.on('maximize', () => {
    updateHostVisibility();
    persistWindowBounds();
    win?.webContents.send('midgard:maximized', true);
  });
  win.on('unmaximize', () => {
    updateHostVisibility();
    persistWindowBounds();
    win?.webContents.send('midgard:maximized', false);
  });
  win.on('resized', schedulePersistWindowBounds);
  win.on('moved', schedulePersistWindowBounds);
  win.webContents.on('did-finish-load', () => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('midgard:maximized', win.isMaximized());
    }
  });

  win.on('close', (event) => {
    persistWindowBounds();
    if (!quitting && !isInstallingUpdate() && store.get().settings.closeToTray) {
      event.preventDefault();
      win?.hide();
    } else if (!quitting && !IS_MAC) {
      quitting = true;
      app.quit();
    }
  });

  const devUrl = !app.isPackaged ? process.env.VITE_DEV_SERVER_URL : undefined;
  const loadMainUi = () => {
    if (!win || win.isDestroyed()) return Promise.resolve();
    const ready = new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      win!.once('ready-to-show', finish);
      setTimeout(finish, 2500);
    });
    if (devUrl) {
      void win.loadURL(devUrl);
    } else {
      void win.loadFile(path.resolve(__dirname, '../../dist/index.html'));
    }
    return ready;
  };

  const runningIds = store.get().slots.filter((s) => s.running).map((s) => s.id);
  if (START_HIDDEN) {
    void loadMainUi();
    startSlotsStaggered(runningIds);
    updateHostVisibility();
    return;
  }

  void (async () => {
    // Stage 2 (50%): load and render main React UI offscreen immediately.
    splash?.setStage(50);
    await loadMainUi();
    if (quitting) return;

    // Stage 3 (75%): initialize first account session and extensions.
    splash?.setStage(75);
    startSlotsStaggered(runningIds);
    updateHostVisibility();

    // Stage 4 (100%): final state sync and reveal main window immediately.
    splash?.setStage(100);
    pushState(true);

    if (win && !win.isDestroyed()) {
      if (savedBounds?.maximized) win.maximize();
      win.show();
      win.focus();
    }
    splash?.close();
    splash = null;
  })();
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
}

const FATAL_RESTART_WINDOW_MS = 60 * 60_000;
const FATAL_RESTART_MAX_IN_WINDOW = 3;

function shouldRelaunchAfterFatalError(): boolean {
  try {
    const statePath = path.join(app.getPath('userData'), 'logs', 'fatal-restarts.json');
    const now = Date.now();
    let timestamps: number[] = [];
    if (fs.existsSync(statePath)) {
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8')) as unknown;
      if (Array.isArray(parsed)) {
        timestamps = parsed.filter(
          (ts): ts is number => typeof ts === 'number' && Number.isFinite(ts) && now - ts < FATAL_RESTART_WINDOW_MS,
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

function clearAllSessionsCache(manual = false): Promise<{ clearedSlots: number; freedMB: number }> {
  if (manual) {
    if (manualCacheClean) return manualCacheClean;
    const pending = cacheCleanInFlight;
    manualCacheClean = (pending ? pending.then(() => runCacheClean(true)) : runCacheClean(true))
      .finally(() => { manualCacheClean = null; });
    return manualCacheClean;
  }
  return manualCacheClean ?? cacheCleanInFlight ?? runCacheClean(false);
}

function runCacheClean(manual: boolean): Promise<{ clearedSlots: number; freedMB: number }> {
  cacheCleanInFlight = (async () => {
    const targetSlots = manual
      ? store.get().slots
      : store.get().slots.filter((s) => slots.isRunning(s.id));
    const slotSessions = targetSlots.map((s) => session.fromPartition(partitionOf(s.id)));
    const allSessions = [session.defaultSession, ...slotSessions];
    const storages: ('shadercache' | 'cachestorage')[] = manual
      ? ['shadercache', 'cachestorage']
      : ['cachestorage'];
    const beforeBytesList = await Promise.all(
      allSessions.map((ses) => ses.getCacheSize().catch(() => null)),
    );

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

    const afterBytesList = await Promise.all(
      allSessions.map((ses) => ses.getCacheSize().catch(() => null)),
    );
    const freedBytes = afterBytesList.reduce<number>((total, after, index) => {
      const before = beforeBytesList[index];
      return before == null || after == null ? total : total + before - after;
    }, 0);
    const freedMB = Math.max(0, Math.round(freedBytes / (1024 * 1024)));
    if (manual || freedMB > 0 || failCount > 0) {
      const suffix = failCount > 0 ? ` · ${failCount} falha(s)` : '';
      addLog(
        'memory',
        'Sistema',
        freedMB > 0
          ? `Cache limpo (${freedMB} MB liberados${suffix})`
          : `Cache de sessões limpo (logins preservados${suffix})`,
      );
    }
    pushState(true);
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

app.whenReady().then(() => {
  const userDataDir = app.getPath('userData');
  store = new Store(userDataDir);
  metricsLogger = new MetricsLogger(userDataDir);
  app.on('child-process-gone', (_event, details) => {
    const reason = details?.reason ?? 'unknown';
    const exitCode = details?.exitCode ?? -1;
    metricsLogger?.logCrash('child-process-gone', details.type, reason, exitCode);
    addLog('crash', details.type, `Processo auxiliar encerrou (${reason})`);
  });
  applyLoginItem();
  registerIpc();
  initUpdater((next: UpdateStatus) => {
    if (isHostActive()) {
      win!.webContents.send('midgard:updateStatus', next);
    }
  });
  createWindow();
  createTray();
  metricsTimer = setInterval(pollMetrics, 3000);
  syncCacheTrimTimer();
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

app.on('before-quit', () => {
  quitting = true;
  store?.flushSync();
  clearAllPendingStarts();
  if (resumeTimer) {
    clearTimeout(resumeTimer);
    resumeTimer = null;
  }
  syncPowerSaveBlocker();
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
  if (streamHubWin && !streamHubWin.isDestroyed()) {
    streamHubWin.destroy();
    streamHubWin = null;
  }
  if (slots) slots.stopAll();
  closeTrayMenu();
  splash?.close();
  splash = null;
  if (tray && !tray.isDestroyed()) {
    tray.destroy();
    tray = null;
  }
});

app.on('window-all-closed', () => {
  if (!IS_MAC && quitting) app.quit();
});

app.on('activate', () => {
  if (!win || win.isDestroyed()) createWindow();
  else showWindow();
});
