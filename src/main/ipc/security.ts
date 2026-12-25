import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, type BrowserWindow, ipcMain } from 'electron';

export type UiIpcScope = 'main' | 'both';

export interface UiWindowRefs {
  getMainWindow: () => BrowserWindow | null;
  getConnectionsWindow: () => BrowserWindow | null;
}

export function isTrustedUiUrl(rawUrl: string): boolean {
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

export function lockUiNavigation(wc: Electron.WebContents): void {
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (event, targetUrl) => {
    if (!isTrustedUiUrl(targetUrl)) {
      event.preventDefault();
    }
  });
}

export function createUiIpc(refs: UiWindowRefs) {
  const isTrustedUiSender = (
    event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent,
    scope: UiIpcScope,
  ): boolean => {
    const sender = event.sender;
    const frame = event.senderFrame;
    if (!frame || frame !== sender.mainFrame) return false;
    if (!isTrustedUiUrl(frame.url)) return false;
    const win = refs.getMainWindow();
    if (win && !win.isDestroyed() && sender === win.webContents) return true;
    const hub = refs.getConnectionsWindow();
    if (scope === 'both' && hub && !hub.isDestroyed() && sender === hub.webContents) {
      return true;
    }
    return false;
  };

  return function handleUiIpc<A extends unknown[], R>(
    channel: string,
    handler: (event: Electron.IpcMainInvokeEvent, ...args: A) => R,
    scope: UiIpcScope = 'main',
  ): void {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      if (!isTrustedUiSender(event, scope)) {
        throw new Error(`Unauthorized IPC sender on ${channel}`);
      }
      return handler(event, ...(args as A));
    });
  };
}
