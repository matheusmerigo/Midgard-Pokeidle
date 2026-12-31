import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, session } from 'electron';
import type { TrayAction } from '../../preload/tray';
import { isGridPreset } from '../../shared/grid';
import {
  type ActivityLogItem,
  type AppSnapshot,
  type ConnectionWatchMode,
  type EcoMode,
  type GridPreset,
  type HubSnapshot,
  type LayoutRect,
  MAX_STREAMS_PER_SLOT,
  type NavPage,
  type Settings,
  type Slot,
  type SlotExtension,
  type SlotInput,
  type SlotScript,
  type StreamConnection,
  type StreamHubSelection,
  type StreamPlatform,
  type ViewMode,
  type VoteControlAction,
} from '../../shared/types';
import {
  checkChromeWebStoreExtensionUpdate,
  installChromeWebStoreExtension,
  managedWebStoreId,
  readExtensionMeta,
  readManifestName,
  searchChromeWebStore,
  updateChromeWebStoreExtension,
} from '../extensions/extensions';
import { normalizeLayoutBounds } from '../runtime/slotGeometry';
import { partitionOf, type Slots } from '../runtime/slots';
import { type VoteViewManager, votePartitionOf } from '../runtime/voteViews';
import {
  cleanEcoMode,
  cleanExtensions,
  cleanName,
  cleanScripts,
  cleanUrl,
  newId,
  normalizeStreamUrl,
  type Store,
  sanitizeSettingsPatch,
} from '../storage/store';
import { checkForUpdates, downloadUpdate, getUpdateStatus, installUpdate } from '../updater';
import { closeTrayMenu, isTrayWebContents } from '../windows/trayMenu';
import { createUiIpc } from './security';

function validSelection(
  slot: Slot | null,
  selection: StreamHubSelection,
  connections: StreamConnection[],
): boolean {
  if (selection?.kind === 'login') {
    if (!['google', 'kick', 'twitch'].includes(selection.platform)) return false;
    if (!selection.connectionId) return Boolean(slot);
    return connections.some((c) => c.id === selection.connectionId && c.platform === selection.platform);
  }
  if (selection?.kind === 'connection') {
    return Boolean(selection.connectionId && connections.some((c) => c.id === selection.connectionId));
  }
  return selection?.kind === 'stream' && !!slot?.streams?.some((s) => s.id === selection.streamId);
}

function connectionName(platform: StreamPlatform, index: number): string {
  return `${platform === 'kick' ? 'Kick' : 'Twitch'} ${index}`;
}

export interface IpcContext {
  staggerStartMs: number;
  getMainWindow: () => BrowserWindow | null;
  getConnectionsWindow: () => BrowserWindow | null;
  getStore: () => Store;
  getSlots: () => Slots | undefined;
  getVoteViews: () => VoteViewManager | undefined;
  isQuitting: () => boolean;
  quitApp: () => void;
  showWindow: () => void;
  findSlot: (id: string) => Slot | null;
  addLog: (type: ActivityLogItem['type'], slotName: string, message: string) => void;
  buildSnapshot: () => AppSnapshot;
  buildHubSnapshot: () => HubSnapshot;
  pushState: (immediate?: boolean) => void;
  syncEcoIdleTimer: () => void;
  syncCacheTrimTimer: () => void;
  syncAutoReloadTimer: () => void;
  clearMemoryGuardState: (id: string) => void;
  clearAllMemoryGuardState: () => void;
  clearPendingStart: (id: string) => void;
  clearAllPendingStarts: () => void;
  cleanupSlotResources: (id: string) => Promise<void>;
  startSlotsStaggered: (ids: string[]) => void;
  openConnectionsWindow: (slotId: string, selection?: StreamHubSelection) => void;
  clearAllSessionsCache: (manual?: boolean) => Promise<{ clearedSlots: number; freedMB: number }>;
}

export function registerIpc(ctx: IpcContext): void {
  const handleUiIpc = createUiIpc({
    getMainWindow: ctx.getMainWindow,
    getConnectionsWindow: ctx.getConnectionsWindow,
  });
  const updatingExtensionPaths = new Set<string>();

  // [Snapshot & UI State]
  handleUiIpc('midgard:getSnapshot', () => {
    ctx.getSlots()?.replaySnapshots();
    return ctx.buildSnapshot();
  });
  handleUiIpc('midgard:getHostFocus', () => Boolean(ctx.getMainWindow()?.isFocused()));
  handleUiIpc('midgard:getHubSnapshot', () => ctx.buildHubSnapshot(), 'both');

  handleUiIpc('midgard:setUi', (_e, rawPatch: unknown) => {
    if (!rawPatch || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) return;
    const store = ctx.getStore();
    const p = rawPatch as Record<string, unknown>;
    const validPages: NavPage[] = [
      'overview',
      'workspace',
      'accounts',
      'streams',
      'vote',
      'extensions',
      'settings',
    ];
    const validModes: ViewMode[] = ['focus'];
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
    if (isGridPreset(p.gridPreset)) patch.gridPreset = p.gridPreset;
    const persists = Boolean(patch.activePage || patch.activeGroupId || patch.viewMode || patch.gridPreset);
    const applyPatch = (c: ReturnType<Store['get']>) => {
      if (patch.activePage) c.ui.activePage = patch.activePage;
      if (patch.activeGroupId && c.groups.some((g) => g.id === patch.activeGroupId)) {
        c.ui.activeGroupId = patch.activeGroupId;
        if (patch.activeSlotId === undefined) {
          const belongs = c.slots.some((s) => s.id === c.ui.activeSlotId && s.groupId === c.ui.activeGroupId);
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
    if (patch.activePage) {
      ctx.getSlots()?.setOverviewActive(store.get().ui.activePage === 'overview');
    }
    ctx.syncEcoIdleTimer();
    ctx.pushState(true);
  });

  handleUiIpc('midgard:setLayout', (_e, rects: LayoutRect[], scale?: number) => {
    ctx.getSlots()?.setLayout(rects, scale);
  });

  handleUiIpc('midgard:acknowledgeSnapshot', (_e, id: string, revision: number) => {
    if (typeof id === 'string' && Number.isSafeInteger(revision) && revision > 0) {
      ctx.getSlots()?.acknowledgeSnapshot(id, revision);
    }
  });

  handleUiIpc('midgard:focusSlot', (_e, id: string) => {
    if (typeof id !== 'string') return;
    ctx.getSlots()?.focusSlot(id);
  });

  ipcMain.on('midgard:slotInteraction', (event) => {
    ctx.getSlots()?.notifyInteractionByWebContents(event.sender);
    ctx.syncEcoIdleTimer();
  });

  ipcMain.on('midgard:gameReady', (event) => {
    if (event.senderFrame && event.senderFrame === event.sender.mainFrame) {
      ctx.getSlots()?.notifyGameReady(event.sender);
    }
  });

  ipcMain.on('midgard:overviewTelemetry', (event, data) => {
    if (event.senderFrame && event.senderFrame === event.sender.mainFrame) {
      ctx.getSlots()?.handleOverviewTelemetry(event.sender, data);
    }
  });

  ipcMain.on('midgard:gameReadiness', (event, data) => {
    if (event.senderFrame && event.senderFrame === event.sender.mainFrame) {
      ctx.getSlots()?.handleGameReadiness(event.sender, data);
    }
  });

  // [Groups & Slots]
  handleUiIpc('midgard:addGroup', (_e, name: string) => {
    const id = newId();
    ctx.getStore().update((c) => {
      const wasEmpty = c.groups.length === 0;
      c.groups.push({ id, name: cleanName(name, 'Novo Grupo') });
      if (wasEmpty) {
        for (const s of c.slots) {
          if (!s.groupId) s.groupId = id;
        }
      }
      c.ui.activeGroupId = id;
    });
    ctx.pushState(true);
  });

  handleUiIpc('midgard:renameGroup', (_e, id: string, name: string) => {
    ctx.getStore().update((c) => {
      const group = c.groups.find((g) => g.id === id);
      if (!group) return;
      group.name = cleanName(name, group.name);
    });
    ctx.pushState(true);
  });

  handleUiIpc('midgard:removeGroup', async (_e, id: string) => {
    const store = ctx.getStore();
    const cfg = store.get();
    const group = cfg.groups.find((g) => g.id === id);
    if (!group) return;
    const memberIds = cfg.slots.filter((s) => s.groupId === id).map((s) => s.id);
    store.update((c) => {
      c.slots = c.slots.filter((s) => s.groupId !== id);
      c.groups = c.groups.filter((g) => g.id !== id);
      if (c.ui.activeGroupId === id) c.ui.activeGroupId = c.groups[0]?.id ?? '';
      if (c.ui.activeSlotId && !c.slots.some((s) => s.id === c.ui.activeSlotId)) {
        const nextGroupSlots =
          c.groups.length === 0 ? c.slots : c.slots.filter((s) => s.groupId === c.ui.activeGroupId);
        c.ui.activeSlotId = c.ui.viewMode === 'grid' ? null : (nextGroupSlots[0]?.id ?? null);
      }
    });
    for (const slotId of memberIds) {
      await ctx.cleanupSlotResources(slotId);
    }
    ctx.syncEcoIdleTimer();
    ctx.pushState(true);
  });

  handleUiIpc('midgard:addSlot', (_e, input: SlotInput) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return { error: 'Dados inválidos.' };
    }
    const url = cleanUrl(input.url);
    if (!url) return { error: 'URL inválida. Use algo como https://pokeidle.io' };
    const id = newId();
    const store = ctx.getStore();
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
    ctx.getSlots()?.start(id);
    ctx.syncEcoIdleTimer();
    ctx.pushState(true);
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
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return;
      const existing = ctx.findSlot(id);
      if (!existing) return;
      const store = ctx.getStore();
      const slots = ctx.getSlots();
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
        slots?.applyEco(id);
        ctx.syncEcoIdleTimer();
      }
      if (
        (typeof patch.zoomFactor === 'number' && Number.isFinite(patch.zoomFactor)) ||
        (typeof patch.focusZoomFactor === 'number' && Number.isFinite(patch.focusZoomFactor))
      ) {
        slots?.applyZoom(id);
      }
      if (extensionsChanged && slots) {
        await slots.syncExtensions(id);
        if (slots.isRunning(id) && !urlChanged) slots.reload(id, 'Extensões atualizadas');
      } else if (scriptsChanged && slots?.isRunning(id) && !urlChanged) {
        slots.reload(id, 'Scripts atualizados');
      }
      if (urlChanged) slots?.navigate(id);
      ctx.pushState(true);
      return { ok: true };
    },
  );

  // [Extensions & Scripts]
  handleUiIpc('midgard:pickExtensionFolder', async () => {
    const win = ctx.getMainWindow();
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

  handleUiIpc('midgard:updateWebStoreExtension', async (_e, rawPath: unknown) => {
    let lockedPath: string | null = null;
    try {
      if (typeof rawPath !== 'string') throw new Error('Extensão inválida.');
      const rootDir = path.join(app.getPath('userData'), 'extensions');
      const oldPath = path.resolve(rawPath);
      if (updatingExtensionPaths.has(oldPath)) throw new Error('Atualização já em andamento.');
      updatingExtensionPaths.add(oldPath);
      lockedPath = oldPath;
      if (!managedWebStoreId(oldPath, rootDir)) {
        throw new Error('A atualização só está disponível para extensões instaladas pela loja.');
      }
      const store = ctx.getStore();
      const affectedIds = store
        .get()
        .slots.filter((slot) => slot.extensions?.some((ext) => ext.path === oldPath))
        .map((slot) => slot.id);
      if (affectedIds.length === 0) throw new Error('Extensão não associada a uma conta.');
      const slots = ctx.getSlots();
      const unload = async () => {
        for (const id of affectedIds) {
          if (slots?.isRunning(id)) await slots.unloadSlotExtensions(id);
        }
      };
      const load = async () => {
        for (const id of affectedIds) {
          if (!slots?.isRunning(id)) continue;
          await slots.syncExtensions(id);
          const enabled = store
            .get()
            .slots.find((slot) => slot.id === id)
            ?.extensions?.some((ext) => ext.path === oldPath && ext.enabled);
          if (
            enabled &&
            !session
              .fromPartition(partitionOf(id))
              .extensions.getAllExtensions()
              .some((ext) => ext.path === oldPath)
          ) {
            throw new Error('A extensão não carregou em uma das contas.');
          }
        }
      };
      const result = await updateChromeWebStoreExtension(oldPath, rootDir, { unload, load });
      for (const id of affectedIds) {
        if (result.updated && slots?.isRunning(id)) slots.reload(id, 'Extensão atualizada');
      }
      return {
        ok: true,
        updated: result.updated,
        version: result.version,
        path: result.path,
        name: result.name,
      };
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'Falha ao atualizar extensão.' };
    } finally {
      if (lockedPath) updatingExtensionPaths.delete(lockedPath);
    }
  });

  handleUiIpc('midgard:checkExtensionUpdate', async (_e, rawPath: unknown) => {
    if (typeof rawPath !== 'string') return { error: 'Extensão inválida.' };
    const rootDir = path.join(app.getPath('userData'), 'extensions');
    if (!managedWebStoreId(rawPath, rootDir)) return { available: false };
    try {
      return { available: await checkChromeWebStoreExtensionUpdate(rawPath) };
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'Falha ao verificar atualização.' };
    }
  });

  handleUiIpc('midgard:getExtensionsMeta', (_e, paths: unknown) => {
    if (!Array.isArray(paths)) return {};
    const out: Record<string, { name?: string; icon?: string; version?: string; managed?: boolean }> = {};
    const rootDir = path.join(app.getPath('userData'), 'extensions');
    for (const raw of paths.slice(0, 32)) {
      if (typeof raw !== 'string' || !raw.trim()) continue;
      out[raw] = { ...readExtensionMeta(raw), managed: Boolean(managedWebStoreId(raw, rootDir)) };
    }
    return out;
  });

  handleUiIpc('midgard:pickScriptFile', async () => {
    const win = ctx.getMainWindow();
    if (!win || win.isDestroyed()) return { canceled: true };
    const res = await dialog.showOpenDialog(win, {
      title: 'Selecionar Userscript (.user.js / .js)',
      properties: ['openFile'],
      filters: [{ name: 'Scripts JavaScript', extensions: ['js'] }],
    });
    if (res.canceled || !res.filePaths[0]) return { canceled: true };
    const file = res.filePaths[0];
    let name = path
      .basename(file)
      .replace(/\.user\.js$/i, '')
      .replace(/\.js$/i, '');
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

  // [Slot Lifecycle]
  handleUiIpc('midgard:removeSlot', async (_e, id: string) => {
    const slot = ctx.findSlot(id);
    if (!slot) return;
    ctx.getStore().update((c) => {
      c.slots = c.slots.filter((s) => s.id !== id);
      if (c.ui.activeSlotId === id) {
        const groupSlots =
          c.groups.length === 0 ? c.slots : c.slots.filter((s) => s.groupId === c.ui.activeGroupId);
        c.ui.activeSlotId = c.ui.viewMode === 'grid' ? null : (groupSlots[0]?.id ?? null);
      }
    });
    await ctx.cleanupSlotResources(id);
    ctx.syncEcoIdleTimer();
    ctx.pushState(true);
  });

  handleUiIpc('midgard:reorderSlot', (_e, id: string, toIndex: number) => {
    ctx.getStore().update((c) => {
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
      c.slots = c.slots.map((s) => (s.groupId === slot.groupId ? (groupSlots[gi++] ?? s) : s));
    });
    ctx.pushState(true);
  });

  handleUiIpc('midgard:clearSlotData', async (_e, id: string) => {
    const slot = ctx.findSlot(id);
    const slots = ctx.getSlots();
    if (!slot || !slots) return;
    const wasRunning = slots.isRunning(id);
    slots.stop(id);
    try {
      await session.fromPartition(partitionOf(id)).clearStorageData();
      slots.clearSlotStreamAuth(id);
      void slots.refreshStreamAuth(id);
      ctx.addLog('reload', slot.name, 'Dados da sessão apagados');
    } catch {
      ctx.addLog('crash', slot.name, 'Falha ao apagar dados da sessão');
    } finally {
      if (wasRunning && ctx.findSlot(id)?.running) slots.start(id);
      ctx.pushState(true);
    }
  });

  handleUiIpc('midgard:toggleSlotRunning', (_e, id: string, running?: boolean) => {
    const slot = ctx.findSlot(id);
    const slots = ctx.getSlots();
    if (!slot || !slots) return;
    const next = running !== undefined ? running : !slots.isRunning(id);
    ctx.getStore().update((c) => {
      const s = c.slots.find((one) => one.id === id);
      if (s) s.running = next;
    });
    ctx.clearPendingStart(id);
    if (next) slots.start(id);
    else {
      ctx.clearMemoryGuardState(id);
      slots.stop(id);
    }
    ctx.syncEcoIdleTimer();
    ctx.pushState(true);
  });

  handleUiIpc('midgard:setSlotsRunning', (_e, ids: string[], running: boolean) => {
    const slots = ctx.getSlots();
    if (!slots) return;
    const validIds = Array.isArray(ids)
      ? [...new Set(ids)].filter((id) => typeof id === 'string' && Boolean(ctx.findSlot(id)))
      : [];
    if (validIds.length === 0) return;

    const store = ctx.getStore();
    if (!running) {
      store.update((c) => {
        const set = new Set(validIds);
        for (const s of c.slots) {
          if (set.has(s.id)) s.running = false;
        }
      });
      for (const id of validIds) {
        ctx.clearPendingStart(id);
        ctx.clearMemoryGuardState(id);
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
      ctx.startSlotsStaggered(toStart);
    }
    ctx.syncEcoIdleTimer();
    ctx.pushState(true);
  });

  handleUiIpc('midgard:reloadSlot', (_e, id: string) => {
    ctx.getSlots()?.reload(id);
    ctx.pushState(true);
  });

  handleUiIpc('midgard:toggleSlotMute', (_e, id: string) => {
    let applyAll = false;
    ctx.getStore().update((c) => {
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
    const slots = ctx.getSlots();
    if (applyAll) slots?.applyMute();
    else slots?.applyMute(id);
    ctx.pushState(true);
  });

  handleUiIpc('midgard:cycleEcoMode', (_e, id: string) => {
    ctx.getStore().update((c) => {
      const s = c.slots.find((one) => one.id === id);
      if (!s) return;
      s.ecoMode = s.ecoMode === 'eco' ? 'normal' : 'eco';
      ctx.addLog('eco', s.name, `Modo alterado para ${s.ecoMode.toUpperCase()}`);
    });
    ctx.getSlots()?.applyEco(id);
    ctx.syncEcoIdleTimer();
    ctx.pushState(true);
  });

  // [Connections & Streams]
  handleUiIpc('midgard:openStreamHub', (_e, slotId: string, selection?: StreamHubSelection) => {
    const slot = ctx.findSlot(slotId);
    const connections = ctx.getStore().get().connections ?? [];
    if (!slot || (selection !== undefined && !validSelection(slot, selection, connections))) return;
    ctx.openConnectionsWindow(slotId, selection);
  });

  handleUiIpc(
    'midgard:addStreamConnection',
    (_e, platform: unknown) => {
      if (platform !== 'twitch' && platform !== 'kick') return null;
      const cfg = ctx.getStore().get();
      const same = (cfg.connections ?? []).filter((item) => item.platform === platform);
      const connection: StreamConnection = {
        id: newId(),
        platform,
        name: connectionName(platform, same.length + 1),
        enabled: false,
        watchMode: 'global',
        channels: [],
      };
      ctx.getStore().update((next) => {
        next.connections = [...(next.connections ?? []), connection];
      });
      ctx.pushState(true);
      return connection;
    },
    'both',
  );

  handleUiIpc(
    'midgard:removeStreamConnection',
    (_e, connectionId: unknown) => {
      if (typeof connectionId !== 'string') return false;
      const cfg = ctx.getStore().get();
      if (!(cfg.connections ?? []).some((item) => item.id === connectionId)) return false;
      const affectedSlots = cfg.slots.filter((slot) =>
        slot.streams?.some((stream) => stream.connectionId === connectionId),
      );
      ctx.getStore().update((next) => {
        next.connections = (next.connections ?? []).filter((item) => item.id !== connectionId);
        for (const slot of next.slots) {
          for (const stream of slot.streams ?? []) {
            if (stream.connectionId === connectionId) {
              stream.enabled = false;
              delete stream.connectionId;
            }
          }
        }
      });
      ctx.getSlots()?.removeStreamConnection(connectionId);
      for (const slot of affectedSlots) ctx.getSlots()?.syncStream(slot.id);
      void session
        .fromPartition(`persist:midgard-stream-${connectionId.replace(/[^a-zA-Z0-9_-]/g, '_')}`)
        .clearStorageData()
        .catch(() => {});
      ctx.pushState(true);
      return true;
    },
    'both',
  );

  handleUiIpc(
    'midgard:renameStreamConnection',
    (_e, connectionId: unknown, rawName: unknown) => {
      if (typeof connectionId !== 'string' || typeof rawName !== 'string') return false;
      const name = cleanName(rawName, '').slice(0, 80);
      if (!name) return false;
      const exists = (ctx.getStore().get().connections ?? []).some((item) => item.id === connectionId);
      if (!exists) return false;
      ctx.getStore().update((next) => {
        const connection = (next.connections ?? []).find((item) => item.id === connectionId);
        if (connection) connection.name = name;
      });
      ctx.pushState(true);
      return true;
    },
    'both',
  );

  handleUiIpc(
    'midgard:updateStreamConnection',
    (_e, connectionId: unknown, rawPatch: unknown) => {
      if (typeof connectionId !== 'string' || !rawPatch || typeof rawPatch !== 'object') return false;
      const patch = rawPatch as {
        name?: unknown;
        enabled?: unknown;
        watchMode?: unknown;
        channels?: unknown;
        activeChannels?: unknown;
      };
      const existing = (ctx.getStore().get().connections ?? []).find((item) => item.id === connectionId);
      if (!existing) return false;

      ctx.getStore().update((next) => {
        const connection = (next.connections ?? []).find((item) => item.id === connectionId);
        if (!connection) return;
        if (typeof patch.name === 'string') {
          const name = cleanName(patch.name, '').slice(0, 80);
          if (name) connection.name = name;
        }
        if (typeof patch.enabled === 'boolean') {
          connection.enabled = patch.enabled;
        }
        if (patch.watchMode === 'fixed' || patch.watchMode === 'list' || patch.watchMode === 'global') {
          connection.watchMode = patch.watchMode as ConnectionWatchMode;
        }
        const normalizeList = (rawList: unknown[]) => [
          ...new Set(
            rawList
              .filter((entry): entry is string => typeof entry === 'string')
              .map((entry) => normalizeStreamUrl(connection.platform, entry))
              .filter(Boolean)
              .slice(0, 32),
          ),
        ];
        if (Array.isArray(patch.channels)) {
          connection.channels = normalizeList(patch.channels);
        }
        if (Array.isArray(patch.activeChannels)) {
          connection.activeChannels = normalizeList(patch.activeChannels);
        }
      });
      ctx.getSlots()?.syncAllStreams();
      ctx.pushState(true);
      return true;
    },
    'both',
  );

  ipcMain.on('midgard:officialStreams', (event, payload: unknown) => {
    ctx.getSlots()?.handleOfficialStreams(event.sender, payload);
  });

  ipcMain.on('midgard:gameBonus', (event, payload: unknown) => {
    ctx.getSlots()?.handleGameBonus(event.sender, payload);
  });

  handleUiIpc(
    'midgard:reorderStreamConnection',
    (_e, connectionId: unknown, toIndex: unknown) => {
      if (typeof connectionId !== 'string' || typeof toIndex !== 'number' || !Number.isFinite(toIndex)) {
        return false;
      }
      let changed = false;
      ctx.getStore().update((next) => {
        const list = next.connections ?? [];
        const target = list.find((item) => item.id === connectionId);
        if (!target) return;
        const samePlatform = list.filter((item) => item.platform === target.platform);
        const fromIndex = samePlatform.findIndex((item) => item.id === connectionId);
        const clampedTo = Math.max(0, Math.min(samePlatform.length - 1, Math.round(toIndex)));
        if (fromIndex === -1 || fromIndex === clampedTo) return;
        const [moved] = samePlatform.splice(fromIndex, 1);
        if (!moved) return;
        samePlatform.splice(clampedTo, 0, moved);
        let cursor = 0;
        next.connections = list.map((item) =>
          item.platform === target.platform ? (samePlatform[cursor++] ?? item) : item,
        );
        changed = true;
      });
      if (changed) ctx.pushState(true);
      return changed;
    },
    'both',
  );

  handleUiIpc(
    'midgard:addSlotStream',
    (_e, slotId: string, platform: StreamPlatform, rawUrlOrChannel: string, connectionId?: unknown) => {
      const slot = ctx.findSlot(slotId);
      if (!slot) return { error: 'Conta não encontrada.' };
      if ((platform !== 'twitch' && platform !== 'kick') || typeof rawUrlOrChannel !== 'string') {
        return { error: 'Plataforma ou canal inválido.' };
      }
      const normalized = normalizeStreamUrl(platform, rawUrlOrChannel);
      const selectedConnectionId =
        typeof connectionId === 'string' &&
        (ctx.getStore().get().connections ?? []).some(
          (connection) => connection.id === connectionId && connection.platform === platform,
        )
          ? connectionId
          : undefined;
      if (String(rawUrlOrChannel ?? '').trim() && !normalized) {
        return { error: `Link inválido para ${platform === 'twitch' ? 'Twitch' : 'Kick'}.` };
      }
      const store = ctx.getStore();
      const slots = ctx.getSlots();
      const existing = (slot.streams ?? []).find((st) => st.platform === platform && st.url === normalized);
      if (existing) {
        store.update((c) => {
          const s = c.slots.find((one) => one.id === slotId);
          const item = s?.streams?.find((st) => st.id === existing.id);
          if (item) {
            item.enabled = true;
            if (selectedConnectionId) item.connectionId = selectedConnectionId;
          }
        });
        slots?.resetStreamCrashState(slotId, existing.id);
        slots?.syncStream(slotId);
        ctx.pushState(true);
        return { ok: true, streamId: existing.id };
      }
      if ((slot.streams?.length ?? 0) >= MAX_STREAMS_PER_SLOT) {
        return { error: `Limite de ${MAX_STREAMS_PER_SLOT} lives por conta atingido.` };
      }
      const streamId = newId();
      store.update((c) => {
        const s = c.slots.find((one) => one.id === slotId);
        if (!s) return;
        s.streams = [
          ...(s.streams ?? []),
          {
            id: streamId,
            platform,
            url: normalized,
            enabled: true,
            ...(selectedConnectionId ? { connectionId: selectedConnectionId } : {}),
          },
        ];
      });
      slots?.syncStream(slotId);
      ctx.pushState(true);
      return { ok: true, streamId };
    },
    'both',
  );

  handleUiIpc(
    'midgard:updateSlotStream',
    (_e, slotId: string, streamId: string, patch: unknown) => {
      if (
        typeof slotId !== 'string' ||
        typeof streamId !== 'string' ||
        !patch ||
        typeof patch !== 'object' ||
        Array.isArray(patch) ||
        Object.keys(patch).length !== 1 ||
        !Object.hasOwn(patch, 'connectionId')
      )
        return false;
      const { connectionId } = patch as { connectionId?: unknown };
      if (connectionId !== null && typeof connectionId !== 'string') return false;
      const stream = ctx.findSlot(slotId)?.streams?.find((item) => item.id === streamId);
      if (!stream) return false;
      if (typeof connectionId === 'string') {
        const connection = (ctx.getStore().get().connections ?? []).find((item) => item.id === connectionId);
        if (!connection || connection.platform !== stream.platform) return false;
      }
      if ((stream.connectionId ?? null) === connectionId) return true;
      ctx.getStore().update((config) => {
        const slot = config.slots.find((item) => item.id === slotId);
        const target = slot?.streams?.find((item) => item.id === streamId);
        if (!target) return;
        if (connectionId === null) delete target.connectionId;
        else target.connectionId = connectionId;
      });
      const slots = ctx.getSlots();
      slots?.resetStreamCrashState(slotId, streamId);
      slots?.syncStream(slotId);
      ctx.pushState(true);
      return true;
    },
    'both',
  );

  handleUiIpc(
    'midgard:toggleSlotStream',
    (_e, slotId: string, streamId: string, enabled?: boolean) => {
      const slot = ctx.findSlot(slotId);
      if (!slot) return;
      if (enabled !== undefined && typeof enabled !== 'boolean') return;
      let nextEnabled = false;
      ctx.getStore().update((c) => {
        const s = c.slots.find((one) => one.id === slotId);
        const item = s?.streams?.find((st) => st.id === streamId);
        if (item) {
          item.enabled = enabled ?? !item.enabled;
          nextEnabled = item.enabled;
        }
      });
      const slots = ctx.getSlots();
      if (nextEnabled) slots?.resetStreamCrashState(slotId, streamId);
      slots?.syncStream(slotId);
      ctx.pushState(true);
    },
    'both',
  );

  handleUiIpc(
    'midgard:removeSlotStream',
    (_e, slotId: string, streamId: string) => {
      const slot = ctx.findSlot(slotId);
      if (!slot) return;
      ctx.getStore().update((c) => {
        const s = c.slots.find((one) => one.id === slotId);
        if (s?.streams) s.streams = s.streams.filter((st) => st.id !== streamId);
      });
      ctx.getSlots()?.syncStream(slotId);
      ctx.pushState(true);
    },
    'both',
  );

  handleUiIpc(
    'midgard:setStreamHubView',
    (
      _e,
      slotId: string | null,
      selection: StreamHubSelection | null,
      rect: { x: number; y: number; width: number; height: number } | null,
    ) => {
      const slot = slotId ? (ctx.findSlot(slotId) ?? null) : null;
      const connections = ctx.getStore().get().connections ?? [];
      const bounds = rect && normalizeLayoutBounds(rect.x, rect.y, rect.width, rect.height);
      const slots = ctx.getSlots();
      if (!selection || !validSelection(slot, selection, connections) || !bounds) {
        slots?.clearStreamHubView();
        slots?.setConnectionsContext(false, null);
        return;
      }
      const targetWin =
        BrowserWindow.fromWebContents(_e.sender) ?? ctx.getConnectionsWindow() ?? ctx.getMainWindow();
      const visible = Boolean(
        targetWin && !targetWin.isDestroyed() && targetWin.isVisible() && !targetWin.isMinimized(),
      );
      slots?.setConnectionsContext(visible, slot?.id ?? null);
      slots?.setStreamHubView(targetWin, slot?.id ?? '', selection, bounds);
    },
    'both',
  );

  handleUiIpc(
    'midgard:controlStreamHubView',
    (
      _e,
      slotId: string,
      selection: StreamHubSelection,
      action: 'back' | 'reload' | 'home' | 'toggle-audio',
    ) => {
      const slot = slotId ? (ctx.findSlot(slotId) ?? null) : null;
      const connections = ctx.getStore().get().connections ?? [];
      if (
        !validSelection(slot, selection, connections) ||
        !['back', 'reload', 'home', 'toggle-audio'].includes(action)
      )
        return;
      ctx.getSlots()?.controlStreamHubView(slot?.id ?? '', selection, action);
    },
    'both',
  );

  handleUiIpc(
    'midgard:setVoteView',
    (
      _e,
      accountId: string | null,
      url: string | null,
      rect: { x: number; y: number; width: number; height: number } | null,
    ) => {
      const account = accountId
        ? ((ctx.getStore().get().voteAccounts ?? []).find((a) => a.id === accountId) ?? null)
        : null;
      const bounds = rect && normalizeLayoutBounds(rect.x, rect.y, rect.width, rect.height);
      const voteViews = ctx.getVoteViews();
      if (!account || !url || !bounds) {
        voteViews?.clearVoteView();
        return;
      }
      const targetWin = BrowserWindow.fromWebContents(_e.sender) ?? ctx.getMainWindow();
      voteViews?.setVoteView(targetWin, account.id, url, bounds);
    },
  );

  handleUiIpc(
    'midgard:controlVoteView',
    async (_e, accountId: string, action: VoteControlAction, url?: string) => {
      const account = accountId
        ? ((ctx.getStore().get().voteAccounts ?? []).find((a) => a.id === accountId) ?? null)
        : null;
      if (!account || !['back', 'reload', 'home', 'login', 'clear-session'].includes(action)) return;
      await ctx.getVoteViews()?.controlVoteView(account.id, action, url);
    },
  );

  handleUiIpc('midgard:addVoteAccount', (_e, rawName?: string) => {
    const store = ctx.getStore();
    const list = store.get().voteAccounts ?? [];
    const nextIndex = list.length + 1;
    const trimmed = typeof rawName === 'string' ? rawName.trim() : '';
    const account = {
      id: `vote-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: trimmed || `Conta ${nextIndex}`,
    };
    store.update((cfg) => {
      cfg.voteAccounts = [...(cfg.voteAccounts ?? []), account];
    });
    ctx.pushState(true);
    return account;
  });

  handleUiIpc('midgard:renameVoteAccount', (_e, accountId: string, rawName: string) => {
    const nextName = typeof rawName === 'string' ? rawName.trim() : '';
    if (!accountId || !nextName) return false;
    const store = ctx.getStore();
    const exists = (store.get().voteAccounts ?? []).some((a) => a.id === accountId);
    if (!exists) return false;
    store.update((cfg) => {
      cfg.voteAccounts = (cfg.voteAccounts ?? []).map((a) =>
        a.id === accountId ? { ...a, name: nextName } : a,
      );
    });
    ctx.pushState(true);
    return true;
  });

  handleUiIpc('midgard:reorderVoteAccount', (_e, accountId: string, toIndex: number) => {
    if (!accountId || typeof toIndex !== 'number' || !Number.isFinite(toIndex)) return false;
    const store = ctx.getStore();
    const list = store.get().voteAccounts ?? [];
    const fromIndex = list.findIndex((a) => a.id === accountId);
    if (fromIndex === -1) return false;
    const clampedTo = Math.max(0, Math.min(list.length - 1, Math.trunc(toIndex)));
    if (fromIndex === clampedTo) return true;
    store.update((cfg) => {
      const next = [...(cfg.voteAccounts ?? [])];
      const [moved] = next.splice(fromIndex, 1);
      if (moved) next.splice(clampedTo, 0, moved);
      cfg.voteAccounts = next;
    });
    ctx.pushState(true);
    return true;
  });

  handleUiIpc('midgard:removeVoteAccount', async (_e, accountId: string) => {
    if (!accountId) return false;
    const store = ctx.getStore();
    const exists = (store.get().voteAccounts ?? []).some((a) => a.id === accountId);
    if (!exists) return false;
    store.update((cfg) => {
      cfg.voteAccounts = (cfg.voteAccounts ?? []).filter((a) => a.id !== accountId);
    });
    ctx.getVoteViews()?.disposeAccount(accountId);
    await session
      .fromPartition(votePartitionOf(accountId))
      .clearStorageData()
      .catch(() => {});
    ctx.pushState(true);
    return true;
  });

  handleUiIpc('midgard:getVoteAuthStatus', async () => {
    const accountIds = (ctx.getStore().get().voteAccounts ?? []).map((a) => a.id);
    return (await ctx.getVoteViews()?.getVoteAuthStatus(accountIds)) ?? {};
  });

  handleUiIpc(
    'midgard:streamHubMinimize',
    () => {
      const hub = ctx.getConnectionsWindow();
      if (hub && !hub.isDestroyed()) hub.minimize();
    },
    'both',
  );

  handleUiIpc(
    'midgard:streamHubMaximize',
    () => {
      const hub = ctx.getConnectionsWindow();
      if (!hub || hub.isDestroyed()) return;
      if (hub.isMaximized()) hub.unmaximize();
      else hub.maximize();
    },
    'both',
  );

  handleUiIpc(
    'midgard:streamHubClose',
    () => {
      const hub = ctx.getConnectionsWindow();
      if (hub && !hub.isDestroyed()) hub.close();
    },
    'both',
  );

  handleUiIpc(
    'midgard:refreshStreamAuth',
    async (_e, id: string) => {
      const slots = ctx.getSlots();
      if (!slots || !ctx.findSlot(id)) return;
      const senderWin = BrowserWindow.fromWebContents(_e.sender) ?? ctx.getConnectionsWindow();
      if (senderWin && !senderWin.isDestroyed()) {
        slots.setConnectionsContext(senderWin.isVisible() && !senderWin.isMinimized(), id);
      }
      await slots.refreshStreamAuth(id);
      ctx.pushState(true);
    },
    'both',
  );

  // [Settings, Backup & Updates]
  handleUiIpc('midgard:updateSettings', (_e, rawPatch: Partial<Settings>) => {
    const patch = rawPatch && typeof rawPatch === 'object' && !Array.isArray(rawPatch) ? rawPatch : {};
    ctx.getStore().update((c) => {
      c.settings = sanitizeSettingsPatch(c.settings, patch);
    });
    if (patch.memoryGuardMB !== undefined) {
      ctx.clearAllMemoryGuardState();
    }
    const slots = ctx.getSlots();
    slots?.applyMute();
    slots?.syncReconnectTimer();
    ctx.syncCacheTrimTimer();
    ctx.syncAutoReloadTimer();
    if (patch.streamFlags !== undefined) {
      slots?.syncStreamFlags();
    } else if (patch.twitchChannels !== undefined || patch.kickChannels !== undefined) {
      slots?.syncAllStreams();
    }
    ctx.pushState(true);
  });

  handleUiIpc('midgard:clearAllCache', () => ctx.clearAllSessionsCache(true));
  handleUiIpc('midgard:getUpdateStatus', () => getUpdateStatus());
  handleUiIpc('midgard:checkForUpdates', () => checkForUpdates());
  handleUiIpc('midgard:downloadUpdate', () => downloadUpdate());
  handleUiIpc('midgard:installUpdate', () => {
    if (getUpdateStatus().status !== 'downloaded') return false;
    ctx.getStore().flushSync();
    return installUpdate();
  });

  handleUiIpc('midgard:exportConfig', async () => {
    const win = ctx.getMainWindow();
    if (!win || win.isDestroyed()) return { canceled: true };
    const res = await dialog.showSaveDialog(win, {
      title: 'Exportar backup do Midgard',
      defaultPath: 'midgard-backup.json',
      filters: [{ name: 'Backup JSON', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    const cfg = ctx.getStore().get();
    const payload = {
      version: app.getVersion(),
      exportedAt: new Date().toISOString(),
      groups: cfg.groups,
      slots: cfg.slots,
      settings: cfg.settings,
      connections: cfg.connections ?? [],
    };
    await fs.promises.writeFile(res.filePath, JSON.stringify(payload, null, 2), 'utf8');
    return { ok: true, path: res.filePath };
  });

  handleUiIpc('midgard:importConfig', async () => {
    const win = ctx.getMainWindow();
    const slots = ctx.getSlots();
    if (!win || win.isDestroyed() || !slots) return { canceled: true };
    const res = await dialog.showOpenDialog(win, {
      title: 'Importar backup do Midgard',
      properties: ['openFile'],
      filters: [{ name: 'Backup JSON', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePaths[0]) return { canceled: true };
    try {
      const store = ctx.getStore();
      const text = await fs.promises.readFile(res.filePaths[0], 'utf8');
      const parsed = JSON.parse(text) as unknown;
      const validated = store.validateBackup(parsed);
      const prevSlotIds = store.get().slots.map((s) => s.id);
      const replacedSlots =
        typeof parsed === 'object' && parsed !== null && 'slots' in parsed && Array.isArray(parsed.slots);
      const summary = store.applyBackup(validated);
      ctx.clearAllPendingStarts();
      slots.stopAll();
      for (const oldId of prevSlotIds) {
        ctx.clearMemoryGuardState(oldId);
        if (replacedSlots) {
          await slots.unloadSlotExtensions(oldId);
          slots.clearSlotStreamAuth(oldId);
        }
      }
      slots.refreshConnectionsAuth(store.get().connections ?? []);
      slots.syncAllStreams();
      ctx.syncCacheTrimTimer();
      ctx.syncAutoReloadTimer();
      slots.syncReconnectTimer();
      const runningIds = store
        .get()
        .slots.filter((s) => s.running)
        .map((s) => s.id);
      ctx.startSlotsStaggered(runningIds);
      ctx.syncEcoIdleTimer();
      ctx.pushState(true);
      return { ok: true, groups: summary.groups, slots: summary.slots };
    } catch (err) {
      return {
        error: err instanceof Error ? err.message : 'Não foi possível importar o arquivo de backup.',
      };
    }
  });

  // [Window & Tray Controls]
  handleUiIpc('midgard:winMinimize', () => {
    const win = ctx.getMainWindow();
    if (win && !win.isDestroyed()) {
      ctx.getSlots()?.prepareHostHide();
      win.minimize();
    }
  });

  handleUiIpc('midgard:winMaximize', () => {
    const win = ctx.getMainWindow();
    if (!win || win.isDestroyed()) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });

  handleUiIpc('midgard:winClose', () => {
    const win = ctx.getMainWindow();
    if (win && !win.isDestroyed()) win.close();
  });

  ipcMain.on('midgard:trayClose', (event) => {
    if (!isTrayWebContents(event.sender)) return;
    closeTrayMenu();
  });

  ipcMain.on('midgard:trayAction', (event, action: TrayAction, slotId?: string) => {
    if (!isTrayWebContents(event.sender)) return;
    const slots = ctx.getSlots();
    if (ctx.isQuitting() || !slots) return;
    const store = ctx.getStore();

    if (action === 'toggle-mute-all') {
      store.update((c) => {
        const currentlyAllMuted =
          c.slots.length > 0 ? c.slots.every((s) => s.muted || c.settings.muteAll) : c.settings.muteAll;
        const nextMuted = !currentlyAllMuted;
        c.settings.muteAll = false;
        for (const s of c.slots) s.muted = nextMuted;
      });
      slots.applyMute();
      ctx.pushState(true);
      return;
    }
    if (action === 'toggle-eco-all') {
      const allSlots = store.get().slots;
      const nextEco: EcoMode =
        allSlots.length > 0 && allSlots.every((s) => s.ecoMode === 'eco') ? 'normal' : 'eco';
      store.update((c) => {
        for (const s of c.slots) s.ecoMode = nextEco;
      });
      slots.applyEco();
      ctx.syncEcoIdleTimer();
      ctx.pushState(true);
      return;
    }
    if (action === 'reload-all') {
      slots.reloadAllStaggered('Recarregada pela bandeja', ctx.staggerStartMs);
      ctx.pushState(true);
      return;
    }
    if (action === 'reload-slot' && slotId) {
      if (slots.isRunning(slotId)) {
        slots.reload(slotId, 'Recarregada pela bandeja');
      }
      ctx.pushState(true);
      return;
    }
    if (action === 'toggle-slot' && slotId) {
      const target = ctx.findSlot(slotId);
      if (!target) return;
      const next = !slots.isRunning(slotId);
      store.update((c) => {
        const s = c.slots.find((one) => one.id === slotId);
        if (s) s.running = next;
      });
      ctx.clearPendingStart(slotId);
      if (next) slots.start(slotId);
      else {
        ctx.clearMemoryGuardState(slotId);
        slots.stop(slotId);
      }
      ctx.syncEcoIdleTimer();
      ctx.pushState(true);
      return;
    }
    if (action === 'toggle-all-running') {
      const allSlots = store.get().slots;
      const anyRunning = allSlots.some((s) => slots.isRunning(s.id));
      if (anyRunning) {
        ctx.clearAllPendingStarts();
        store.update((c) => {
          for (const s of c.slots) s.running = false;
        });
        for (const s of allSlots) {
          ctx.clearMemoryGuardState(s.id);
          slots.stop(s.id);
        }
      } else {
        store.update((c) => {
          for (const s of c.slots) s.running = true;
        });
        ctx.startSlotsStaggered(allSlots.map((s) => s.id));
      }
      ctx.syncEcoIdleTimer();
      ctx.pushState(true);
      return;
    }
    if (action === 'focus-slot' && slotId) {
      closeTrayMenu();
      const target = ctx.findSlot(slotId);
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
      ctx.showWindow();
      ctx.syncEcoIdleTimer();
      ctx.pushState(true);
      return;
    }
    if (action === 'quit') {
      closeTrayMenu();
      ctx.quitApp();
    }
  });
}
