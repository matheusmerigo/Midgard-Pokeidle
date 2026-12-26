import type { BrowserWindow } from 'electron';

// Chromium may coalesce resize notifications during native maximize and DPI transitions.
export function observeWorkspaceBounds(win: BrowserWindow): void {
  let pending: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    clearTimeout(pending);
    pending = setTimeout(() => {
      if (!win.isDestroyed() && !win.isMinimized() && win.isVisible()) {
        win.webContents.invalidate();
        win.webContents.send('midgard:measureWorkspace');
      }
    }, 100);
  };
  win.on('resize', schedule);
  win.on('maximize', schedule);
  win.on('unmaximize', schedule);
  win.on('restore', schedule);
  win.on('show', schedule);
  win.once('closed', () => clearTimeout(pending));
}
