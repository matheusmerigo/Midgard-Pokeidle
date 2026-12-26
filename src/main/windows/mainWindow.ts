import path from 'node:path';
import { app, BrowserWindow, nativeImage } from 'electron';
import {
  type ActivityLogItem,
  MAX_STREAMS_PER_SLOT,
  type Slot,
  type StreamHubSelection,
} from '../../shared/types';
import { lockUiNavigation } from '../ipc/security';
import { Slots } from '../runtime/slots';
import type { MetricsLogger } from '../storage/metricsLogger';
import { newId, normalizeStreamUrl, type Store } from '../storage/store';
import { getUpdateStatus, isInstallingUpdate } from '../updater';
import { createSplashWindow, type SplashController } from './splash';
import { observeWorkspaceBounds } from './workspaceLayout';

export interface MainWindowContext {
  isMac: boolean;
  startHidden: boolean;
  getStore: () => Store;
  getMetricsLogger: () => MetricsLogger | null;
  isQuitting: () => boolean;
  setQuitting: (next: boolean) => void;
  setMainWindow: (win: BrowserWindow) => void;
  setSlots: (slots: Slots) => void;
  findSlot: (id: string) => Slot | null;
  addLog: (type: ActivityLogItem['type'], slotName: string, message: string) => void;
  pushState: (immediate?: boolean) => void;
  syncEcoIdleTimer: () => void;
  startSlotsStaggered: (ids: string[]) => void;
  openConnectionsWindow: (slotId: string, selection?: StreamHubSelection) => void;
  getAssetPath: (fileName: string) => string;
}

export function createMainWindow(ctx: MainWindowContext): void {
  const store = ctx.getStore();
  const icon = nativeImage.createFromPath(ctx.getAssetPath('avatar.png'));
  const savedBounds = store.get().ui.windowBounds;
  let splash: SplashController | null = null;
  if (!ctx.startHidden) {
    splash = createSplashWindow(icon, {
      25: ctx.getAssetPath('splash-25.png'),
      50: ctx.getAssetPath('splash-50.png'),
      75: ctx.getAssetPath('splash-75.png'),
      100: ctx.getAssetPath('splash-100.png'),
    });
  }

  const validWidth =
    typeof savedBounds?.width === 'number' && savedBounds.width >= 400 ? savedBounds.width : 1320;
  const validHeight =
    typeof savedBounds?.height === 'number' && savedBounds.height >= 300 ? savedBounds.height : 820;
  const validPos =
    typeof savedBounds?.x === 'number' &&
    typeof savedBounds?.y === 'number' &&
    savedBounds.x > -10000 &&
    savedBounds.y > -10000;

  const win = new BrowserWindow({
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
  ctx.setMainWindow(win);
  observeWorkspaceBounds(win);

  if (process.platform === 'win32') {
    win.hookWindowMessage(0x00a1, (wParam) => {
      if (ctx.isQuitting()) return;
      const hitTest = wParam.length >= 4 ? wParam.readUInt32LE(0) : 0;
      if (hitTest !== 2) return;
      const cur = store.get().ui;
      if (cur.activePage === 'workspace' && cur.viewMode === 'grid' && cur.activeSlotId) {
        store.updateMemory((c) => {
          c.ui.activeSlotId = null;
        });
        ctx.syncEcoIdleTimer();
        ctx.pushState(true);
      }
    });
  }

  let boundsSaveTimer: NodeJS.Timeout | null = null;
  const persistWindowBounds = () => {
    if (boundsSaveTimer) {
      clearTimeout(boundsSaveTimer);
      boundsSaveTimer = null;
    }
    if (win.isDestroyed() || win.isMinimized()) return;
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

  const slots = new Slots({
    win,
    getSlot: ctx.findSlot,
    getSettings: () => store.get().settings,
    getViewMode: () => store.get().ui.viewMode,
    isMuted: (slot) => slot.muted || store.get().settings.muteAll,
    onChange: () => ctx.pushState(),
    onFocus: (id) => {
      if (store.get().ui.activeSlotId !== id) {
        store.updateMemory((c) => {
          c.ui.activeSlotId = id;
        });
        ctx.pushState(true);
      }
      ctx.syncEcoIdleTimer();
    },
    onSnapshots: (snaps) => {
      if (!win.isDestroyed()) {
        win.webContents.send('midgard:snapshots', snaps);
      }
    },
    onOpenStreamFromGame: (slotId, platform, rawUrl) => {
      const slot = ctx.findSlot(slotId);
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
          s.streams = [
            ...(s.streams ?? []),
            { id: targetStreamId!, platform, url: normalized, enabled: true },
          ];
        });
      }
      slots.syncStream(slotId);
      ctx.pushState(true);
      ctx.openConnectionsWindow(
        slotId,
        targetStreamId ? { kind: 'stream', streamId: targetStreamId } : undefined,
      );
    },
    onLog: ctx.addLog,
    onProcessCrash: (target, reason, exitCode) => {
      ctx.getMetricsLogger()?.logCrash('render-process-gone', target, reason, exitCode);
    },
  });
  ctx.setSlots(slots);

  const updateHostVisibility = () => {
    if (win.isDestroyed()) return;
    const visible = win.isVisible() && !win.isMinimized();
    if (!slots.setHostVisible(visible)) return;
    ctx.syncEcoIdleTimer();
    if (visible) {
      ctx.pushState(true);
      win.webContents.send('midgard:updateStatus', getUpdateStatus());
    }
  };
  lockUiNavigation(win.webContents);

  win.on('show', updateHostVisibility);
  win.on('hide', updateHostVisibility);
  win.on('minimize', () => {
    if (win.isDestroyed()) return;
    if (slots.setHostVisible(false)) ctx.syncEcoIdleTimer();
  });
  win.on('restore', () => {
    updateHostVisibility();
    if (!win.isDestroyed() && win.isMinimized()) {
      setImmediate(updateHostVisibility);
    }
  });
  win.on('focus', updateHostVisibility);
  win.on('maximize', () => {
    updateHostVisibility();
    persistWindowBounds();
    if (!win.isDestroyed()) win.webContents.send('midgard:maximized', true);
  });
  win.on('unmaximize', () => {
    updateHostVisibility();
    persistWindowBounds();
    if (!win.isDestroyed()) win.webContents.send('midgard:maximized', false);
  });
  win.on('resized', schedulePersistWindowBounds);
  win.on('moved', schedulePersistWindowBounds);
  win.webContents.on('did-finish-load', () => {
    if (!win.isDestroyed()) {
      win.webContents.setZoomFactor(1);
      void win.webContents.setVisualZoomLevelLimits(1, 1);
      win.webContents.send('midgard:maximized', win.isMaximized());
    }
  });

  win.on('close', (event) => {
    persistWindowBounds();
    if (!ctx.isQuitting() && !isInstallingUpdate() && store.get().settings.closeToTray) {
      event.preventDefault();
      slots.prepareHostHide();
      win.hide();
    } else if (!ctx.isQuitting() && !ctx.isMac) {
      ctx.setQuitting(true);
      app.quit();
    }
  });

  const devUrl = !app.isPackaged ? process.env.VITE_DEV_SERVER_URL : undefined;
  const loadMainUi = () => {
    if (win.isDestroyed()) return Promise.resolve();
    const ready = new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      win.once('ready-to-show', finish);
      setTimeout(finish, 2500);
    });
    if (devUrl) {
      void win.loadURL(devUrl);
    } else {
      void win.loadFile(path.resolve(__dirname, '../../dist/index.html'));
    }
    return ready;
  };

  const runningIds = store
    .get()
    .slots.filter((s) => s.running)
    .map((s) => s.id);
  if (ctx.startHidden) {
    void loadMainUi();
    ctx.startSlotsStaggered(runningIds);
    updateHostVisibility();
    return;
  }

  void (async () => {
    await splash?.waitReady();
    if (ctx.isQuitting()) return;

    splash?.setStage(50);
    await loadMainUi();
    if (ctx.isQuitting()) return;

    splash?.setStage(75);
    ctx.startSlotsStaggered(runningIds);
    updateHostVisibility();
    ctx.pushState(true);
    await new Promise((r) => setTimeout(r, 350));
    if (ctx.isQuitting()) return;

    splash?.setStage(100);
    await new Promise((r) => setTimeout(r, 250));
    if (ctx.isQuitting()) return;

    if (!win.isDestroyed()) {
      if (savedBounds?.maximized) win.maximize();
      win.show();
      win.focus();
    }
    splash?.close();
    splash = null;
  })();
}
