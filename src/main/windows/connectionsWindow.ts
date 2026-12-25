import path from 'node:path';
import { app, BrowserWindow, nativeImage } from 'electron';
import type { StreamHubSelection } from '../../shared/types';
import { lockUiNavigation } from '../ipc/security';
import type { Slots } from '../runtime/slots';

export interface ConnectionsWindowContext {
  getWindow: () => BrowserWindow | null;
  setWindow: (win: BrowserWindow | null) => void;
  getSlots: () => Slots | undefined;
  isQuitting: () => boolean;
  getAssetPath: (fileName: string) => string;
  broadcastState: () => void;
}

export function openConnectionsWindow(
  ctx: ConnectionsWindowContext,
  slotId: string,
  selection?: StreamHubSelection,
): void {
  if (ctx.isQuitting()) return;
  const existing = ctx.getWindow();
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    existing.webContents.send('midgard:streamHubFocus', { slotId, selection });
    return;
  }

  const icon = nativeImage.createFromPath(ctx.getAssetPath('avatar.png'));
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
  ctx.setWindow(hub);
  lockUiNavigation(hub.webContents);

  hub.on('show', () => ctx.broadcastState());
  hub.on('restore', () => ctx.broadcastState());
  hub.on('maximize', () => {
    if (!hub.isDestroyed()) hub.webContents.send('midgard:streamHubMaximized', true);
  });
  hub.on('unmaximize', () => {
    if (!hub.isDestroyed()) hub.webContents.send('midgard:streamHubMaximized', false);
  });
  hub.on('closed', () => {
    if (ctx.getWindow() === hub) {
      ctx.getSlots()?.clearStreamHubView();
      ctx.setWindow(null);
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
