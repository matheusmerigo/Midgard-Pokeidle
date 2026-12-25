import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, Tray, dialog, ipcMain, nativeImage, powerMonitor, powerSaveBlocker, session } from 'electron';
import type {
  ActivityLogItem,
  AppSnapshot,
  EcoMode,
  GridPreset,
  LayoutRect,
  NavPage,
  Settings,
  Slot,
  SlotExtension,
  SlotInput,
  SlotScript,
  ViewMode,
} from '../shared/types';
import { Store, cleanEcoMode, cleanExtensions, cleanName, cleanScripts, cleanUrl, newId } from './store';
import { Slots, partitionOf } from './slots';
import { installChromeWebStoreExtension, readManifestName, searchChromeWebStore } from './extensions';
import { createSplashWindow, type SplashController } from './splash';
import { closeTrayMenu, isTrayMenuOpen, openTrayMenu, updateTrayMenu } from './trayMenu';
import type { TrayAction } from '../preload/trayPreload';

const IS_MAC = process.platform === 'darwin';
const START_HIDDEN = process.argv.includes('--hidden');

// Cap per-partition disk cache and V8 heap to keep multi-account RAM/disk bounded.
app?.commandLine?.appendSwitch('disk-cache-size', '67108864');
app?.commandLine?.appendSwitch('media-cache-size', '16777216');
app?.commandLine?.appendSwitch('js-flags', '--max-old-space-size=384');
const MAX_LOGS = 40;
const ECO_IDLE_DESELECT_MS = 120_000;
const STAGGER_START_MS = 5_000;
const MEMORY_GUARD_COOLDOWN_MS = 60_000;

// Keep background timers at ~1Hz instead of Chromium's 1/min intensive throttling after 5 min.
app?.commandLine?.appendSwitch('disable-features', 'IntensiveWakeUpThrottling');

let win: BrowserWindow | null = null;
let splash: SplashController | null = null;
let tray: Tray | null = null;
let store: Store;
let slots: Slots;
let quitting = false;
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let metricsTimer: ReturnType<typeof setInterval> | null = null;
let ecoIdleTimer: ReturnType<typeof setTimeout> | null = null;
let resumeTimer: ReturnType<typeof setTimeout> | null = null;
let powerBlockerId: number | null = null;
const pendingStartTimers = new Map<string, ReturnType<typeof setTimeout>>();
const lastMemoryGuardReload = new Map<string, number>();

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

function cleanupSlotResources(id: string): void {
  clearPendingStart(id);
  lastMemoryGuardReload.delete(id);
  slots.clearSlotExtensionsCache(id);
  slots.clearSlotStreamAuth(id);
  slots.stop(id);
  void session.fromPartition(partitionOf(id)).clearStorageData().catch(() => {});
}

function startSlotsStaggered(ids: string[]): void {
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

function isHostActive(): boolean {
  return Boolean(win && !win.isDestroyed() && win.isVisible() && !win.isMinimized());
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
    if (isHostActive()) {
      win!.webContents.send('midgard:state', buildSnapshot());
    }
    refreshTray();
    return;
  }
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    if (isHostActive()) {
      win!.webContents.send('midgard:state', buildSnapshot());
    }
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
  const guardLimit = store.get().settings.memoryGuardMB;
  if (!isHostActive() && !isTrayMenuOpen() && guardLimit <= 0) return;

  const metrics = app.getAppMetrics();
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

  for (const [slotId, pid] of slots.getPids()) {
    const m = byPid.get(pid);
    if (!m) continue;
    slots.updateMetrics(slotId, m.cpu, m.memMB);
    if (guardLimit > 0 && m.memMB > guardLimit && !slots.isLoading(slotId)) {
      const now = Date.now();
      if (now - (lastMemoryGuardReload.get(slotId) ?? 0) >= MEMORY_GUARD_COOLDOWN_MS) {
        lastMemoryGuardReload.set(slotId, now);
        slots.reload(slotId, `Memory Guard (${m.memMB} MB > ${guardLimit} MB)`);
      }
    }
  }

  pushState();
}

function registerIpc(): void {
  ipcMain.handle('midgard:getSnapshot', () => buildSnapshot());

  ipcMain.handle(
    'midgard:setUi',
    (
      _e,
      patch: Partial<{
        activePage: NavPage;
        activeGroupId: string;
        activeSlotId: string | null;
        viewMode: ViewMode;
        gridPreset: GridPreset;
      }>,
    ) => {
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

  ipcMain.handle('midgard:setLayout', (_e, rects: LayoutRect[]) => {
    slots.setLayout(rects);
  });

  ipcMain.on('midgard:slotInteraction', (event) => {
    slots.notifyInteractionByWebContents(event.sender);
    syncEcoIdleTimer();
  });

  ipcMain.handle('midgard:addGroup', (_e, name: string) => {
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

  ipcMain.handle('midgard:renameGroup', (_e, id: string, name: string) => {
    store.update((c) => {
      const group = c.groups.find((g) => g.id === id);
      if (!group) return;
      group.name = cleanName(name, group.name);
    });
    pushState(true);
  });

  ipcMain.handle('midgard:removeGroup', async (_e, id: string) => {
    const cfg = store.get();
    const group = cfg.groups.find((g) => g.id === id);
    if (!group) return;
    const members = cfg.slots.filter((s) => s.groupId === id);
    for (const s of members) {
      cleanupSlotResources(s.id);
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

  ipcMain.handle('midgard:addSlot', (_e, input: SlotInput) => {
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
        proxy: input.proxy?.trim() || undefined,
      });
      c.ui.activeSlotId = id;
    });
    slots.start(id);
    syncEcoIdleTimer();
    pushState(true);
    return { ok: true };
  });

  ipcMain.handle(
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
    let proxyChanged = false;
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
      if (typeof patch.zoomFactor === 'number') s.zoomFactor = Math.min(2, Math.max(0.4, patch.zoomFactor));
      if (typeof patch.focusZoomFactor === 'number') s.focusZoomFactor = Math.min(2, Math.max(0.4, patch.focusZoomFactor));
      if (patch.proxy !== undefined) {
        const nextProxy = patch.proxy.trim() || undefined;
        proxyChanged = nextProxy !== s.proxy;
        s.proxy = nextProxy;
      }
      if (patch.twitchUrl !== undefined) {
        const cleanedTwitch = cleanUrl(patch.twitchUrl);
        s.twitchUrl = cleanedTwitch || undefined;
      }
      if (patch.twitchEnabled !== undefined) {
        s.twitchEnabled = Boolean(patch.twitchEnabled);
      }
      if (patch.kickUrl !== undefined) {
        const cleanedKick = cleanUrl(patch.kickUrl);
        s.kickUrl = cleanedKick || undefined;
      }
      if (patch.kickEnabled !== undefined) {
        s.kickEnabled = Boolean(patch.kickEnabled);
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
      patch.twitchUrl !== undefined ||
      patch.twitchEnabled !== undefined ||
      patch.kickUrl !== undefined ||
      patch.kickEnabled !== undefined
    ) {
      slots.syncStream(id);
    }
    if (typeof patch.zoomFactor === 'number' || typeof patch.focusZoomFactor === 'number') slots.applyZoom(id);
    if (proxyChanged) void slots.applyProxy(id);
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

  ipcMain.handle('midgard:pickExtensionFolder', async () => {
    if (!win || win.isDestroyed()) return { canceled: true };
    const res = await dialog.showOpenDialog(win, {
      title: 'Selecionar pasta da extensão (manifest.json)',
      properties: ['openDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return { canceled: true };
    const dir = res.filePaths[0];
    const manifestPath = path.join(dir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      return { error: 'A pasta selecionada não contém um manifest.json.' };
    }
    const name = cleanName(readManifestName(dir, path.basename(dir)), path.basename(dir));
    return { ok: true, name, path: dir };
  });

  ipcMain.handle('midgard:searchExtensions', async (_e, query: string) => {
    try {
      const results = await searchChromeWebStore(String(query ?? ''));
      return { ok: true, results };
    } catch {
      return { error: 'Não foi possível pesquisar na Chrome Web Store.' };
    }
  });

  ipcMain.handle('midgard:installWebStoreExtension', async (_e, idOrUrl: string, preferredName?: string) => {
    try {
      const rootDir = path.join(app.getPath('userData'), 'extensions');
      const installed = await installChromeWebStoreExtension(String(idOrUrl ?? ''), rootDir, preferredName);
      return { ok: true, name: cleanName(installed.name, installed.id), path: installed.path };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Falha ao instalar extensão.';
      return { error: msg };
    }
  });

  ipcMain.handle('midgard:pickScriptFile', async () => {
    if (!win || win.isDestroyed()) return { canceled: true };
    const res = await dialog.showOpenDialog(win, {
      title: 'Selecionar Userscript (.user.js / .js)',
      properties: ['openFile'],
      filters: [{ name: 'Scripts JavaScript', extensions: ['js'] }],
    });
    if (res.canceled || res.filePaths.length === 0) return { canceled: true };
    const file = res.filePaths[0];
    let name = path.basename(file).replace(/\.user\.js$/i, '').replace(/\.js$/i, '');
    try {
      const head = fs.readFileSync(file, 'utf8').slice(0, 2048);
      const match = head.match(/@name\s+([^\r\n]+)/i);
      if (match?.[1]) name = cleanName(match[1], name);
    } catch {
      // Fallback to filename.
    }
    return { ok: true, name, path: file };
  });

  ipcMain.handle('midgard:removeSlot', async (_e, id: string) => {
    const slot = findSlot(id);
    if (!slot) return;
    cleanupSlotResources(id);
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

  ipcMain.handle('midgard:reorderSlot', (_e, id: string, toIndex: number) => {
    store.update((c) => {
      const slot = c.slots.find((s) => s.id === id);
      if (!slot) return;
      const groupSlots = c.slots.filter((s) => s.groupId === slot.groupId);
      const fromIndex = groupSlots.findIndex((s) => s.id === id);
      const clampedTo = Math.max(0, Math.min(groupSlots.length - 1, Math.round(toIndex)));
      if (fromIndex === -1 || fromIndex === clampedTo) return;
      const [moved] = groupSlots.splice(fromIndex, 1);
      groupSlots.splice(clampedTo, 0, moved);
      let gi = 0;
      c.slots = c.slots.map((s) => (s.groupId === slot.groupId ? groupSlots[gi++] : s));
    });
    pushState(true);
  });

  ipcMain.handle('midgard:clearSlotData', async (_e, id: string) => {
    const slot = findSlot(id);
    if (!slot) return;
    const wasRunning = slots.isRunning(id);
    if (wasRunning) slots.stop(id);
    await session.fromPartition(partitionOf(id)).clearStorageData().catch(() => {});
    slots.clearSlotStreamAuth(id);
    void slots.refreshStreamAuth(id);
    addLog('reload', slot.name, 'Dados da sessão apagados');
    if (wasRunning) slots.start(id);
    pushState(true);
  });

  ipcMain.handle('midgard:toggleSlotRunning', (_e, id: string, running?: boolean) => {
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
      lastMemoryGuardReload.delete(id);
      slots.stop(id);
    }
    syncEcoIdleTimer();
    pushState(true);
  });

  ipcMain.handle('midgard:setSlotsRunning', (_e, ids: string[], running: boolean) => {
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
        lastMemoryGuardReload.delete(id);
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

  ipcMain.handle('midgard:reloadSlot', (_e, id: string) => {
    slots.reload(id);
    pushState(true);
  });

  ipcMain.handle('midgard:toggleSlotMute', (_e, id: string) => {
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

  ipcMain.handle('midgard:openStreamWindow', (_e, id: string, platform: 'twitch' | 'kick', url?: string) => {
    const cleaned = url ? cleanUrl(url) : null;
    slots.openStreamWindow(id, platform, cleaned || undefined);
  });

  ipcMain.handle('midgard:refreshStreamAuth', async (_e, id: string) => {
    if (!slots || !findSlot(id)) return;
    await slots.refreshStreamAuth(id);
    pushState(true);
  });

  ipcMain.handle('midgard:cycleEcoMode', (_e, id: string) => {
    const order: EcoMode[] = ['normal', 'eco'];
    store.update((c) => {
      const s = c.slots.find((one) => one.id === id);
      if (!s) return;
      s.ecoMode = order[(order.indexOf(s.ecoMode) + 1) % order.length];
      addLog('eco', s.name, `Modo alterado para ${s.ecoMode.toUpperCase()}`);
    });
    slots.applyEco(id);
    syncEcoIdleTimer();
    pushState(true);
  });

  ipcMain.handle('midgard:updateSettings', (_e, patch: Partial<Settings>) => {
    store.update((c) => {
      c.settings = {
        ...c.settings,
        ...patch,
        twitchChannels: Array.isArray(patch.twitchChannels)
          ? patch.twitchChannels.map((s) => String(s).trim()).filter(Boolean)
          : c.settings.twitchChannels,
        kickChannels: Array.isArray(patch.kickChannels)
          ? patch.kickChannels.map((s) => String(s).trim()).filter(Boolean)
          : c.settings.kickChannels,
      };
    });
    slots.applyMute();
    slots.syncReconnectTimer();
    applyLoginItem();
    if (patch.twitchChannels !== undefined || patch.kickChannels !== undefined) {
      slots.syncAllStreams();
    }
    pushState(true);
  });

  ipcMain.handle('midgard:winMinimize', () => {
    if (win && !win.isDestroyed()) win.minimize();
  });

  ipcMain.handle('midgard:winMaximize', () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });

  ipcMain.handle('midgard:winClose', () => {
    if (win && !win.isDestroyed()) win.close();
  });

  ipcMain.on('midgard:trayClose', () => {
    closeTrayMenu();
  });

  ipcMain.on('midgard:trayAction', (_e, action: TrayAction, slotId?: string) => {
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
        lastMemoryGuardReload.delete(slotId);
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
          lastMemoryGuardReload.delete(s.id);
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
      preload: path.resolve(__dirname, '../preload/preload.js'),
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
    onLog: addLog,
  });

  const updateHostVisibility = () => {
    if (!win || win.isDestroyed()) return;
    const visible = win.isVisible() && !win.isMinimized();
    if (slots.setHostVisible(visible) && visible) pushState(true);
  };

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
    if (!quitting && store.get().settings.closeToTray) {
      event.preventDefault();
      win?.hide();
    }
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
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

  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  void (async () => {
    // Stage 1 (25%): splash visible while main process settles.
    await sleep(500);
    if (quitting) return;

    // Stage 2 (50%): load and render main React UI offscreen.
    splash?.setStage(50);
    await loadMainUi();
    if (quitting) return;

    // Stage 3 (75%): initialize first account session, proxy, and extensions.
    splash?.setStage(75);
    startSlotsStaggered(runningIds);
    updateHostVisibility();
    await sleep(900);
    if (quitting) return;

    // Stage 4 (100%): final state sync and reveal main window cleanly.
    splash?.setStage(100);
    pushState(true);
    await sleep(500);
    if (quitting) return;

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

app.whenReady().then(() => {
  store = new Store(app.getPath('userData'));
  applyLoginItem();
  registerIpc();
  createWindow();
  createTray();
  metricsTimer = setInterval(pollMetrics, 3000);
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
