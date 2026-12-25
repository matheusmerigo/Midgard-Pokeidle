import path from 'node:path';
import { BrowserWindow, screen, type NativeImage } from 'electron';

export interface TraySlotItem {
  id: string;
  name: string;
  running: boolean;
  memoryMB: number;
}

export interface TrayMenuState {
  windowVisible: boolean;
  muteAll: boolean;
  totalCpu: number;
  totalMemoryMB: number;
  slots: TraySlotItem[];
}

// [Tray Popup Menu]
let trayWin: BrowserWindow | null = null;

export function closeTrayMenu(): void {
  if (trayWin && !trayWin.isDestroyed()) {
    trayWin.destroy();
  }
  trayWin = null;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function openTrayMenu(icon: NativeImage, state: TrayMenuState): void {
  if (trayWin && !trayWin.isDestroyed()) {
    closeTrayMenu();
    return;
  }

  const visibleSlots = state.slots.slice(0, 8);
  const runningCount = state.slots.filter((s) => s.running).length;
  const anyRunning = runningCount > 0;
  const width = 252;
  const rowsHeight = visibleSlots.length > 0 ? visibleSlots.length * 28 + 14 : 0;
  const height = Math.min(420, 212 + rowsHeight);

  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const wa = display.workArea;
  const x = Math.max(wa.x + 8, Math.min(wa.x + wa.width - width - 8, Math.round(cursor.x - width / 2)));
  const y = Math.max(wa.y + 8, Math.min(wa.y + wa.height - height - 8, Math.round(cursor.y - height - 10)));

  const popup = new BrowserWindow({
    width,
    height,
    x,
    y,
    frame: false,
    transparent: true,
    roundedCorners: false,
    hasShadow: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    backgroundColor: '#00000000',
    icon,
    webPreferences: {
      preload: path.resolve(__dirname, '../preload/trayPreload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  trayWin = popup;

  const slotsHtml = visibleSlots
    .map(
      (s) => `
      <button class="slot-row" onclick="act('focus-slot','${escapeHtml(s.id)}')">
        <span class="slot-left">
          <span class="dot ${s.running ? 'dot-on' : 'dot-off'}"></span>
          <span class="slot-name">${escapeHtml(s.name)}</span>
        </span>
        <span class="slot-meta">${s.running ? `${s.memoryMB} MB` : 'Parada'}</span>
      </button>`,
    )
    .join('');

  const html = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: 100%;
      height: 100%;
      background: transparent;
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      color: #fff;
      user-select: none;
      overflow: hidden;
    }
    .panel {
      width: 100%;
      height: 100%;
      background: #141414;
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 6px;
      padding: 8px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 4px 6px 6px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.06);
    }
    .brand {
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.04em;
      color: #fff;
    }
    .stats {
      font-size: 10px;
      color: rgba(255, 255, 255, 0.55);
      font-variant-numeric: tabular-nums;
    }
    .stats strong { color: #34d399; font-weight: 600; }
    .group {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .btn {
      width: 100%;
      height: 30px;
      border-radius: 6px;
      border: 1px solid rgba(255, 255, 255, 0.06);
      background: #1A1A1A;
      color: rgba(255, 255, 255, 0.85);
      font-size: 12px;
      font-weight: 500;
      padding: 0 10px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      cursor: pointer;
      transition: background 120ms, border-color 120ms;
    }
    .btn:hover { background: #242424; border-color: rgba(255, 255, 255, 0.14); color: #fff; }
    .btn-left { display: flex; align-items: center; gap: 8px; }
    .btn-quit { color: #fb7185; border-color: rgba(251, 113, 133, 0.15); }
    .btn-quit:hover { background: rgba(251, 113, 133, 0.12); color: #fda4af; }
    .slots {
      background: #0A0A0A;
      border: 1px solid rgba(255, 255, 255, 0.06);
      border-radius: 6px;
      padding: 4px;
      display: flex;
      flex-direction: column;
      gap: 2px;
      overflow-y: auto;
      flex: 1;
    }
    .slot-row {
      width: 100%;
      height: 26px;
      border-radius: 4px;
      border: none;
      background: transparent;
      color: rgba(255, 255, 255, 0.85);
      font-size: 11px;
      padding: 0 7px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      cursor: pointer;
    }
    .slot-row:hover { background: #1A1A1A; }
    .slot-left { display: flex; align-items: center; gap: 7px; min-width: 0; }
    .slot-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .slot-meta { font-size: 10px; color: rgba(255, 255, 255, 0.4); font-variant-numeric: tabular-nums; flex-shrink: 0; }
    .dot { width: 7px; height: 7px; border-radius: 9999px; flex-shrink: 0; }
    .dot-on { background: #34d399; }
    .dot-off { background: rgba(255, 255, 255, 0.25); }
    .pill {
      font-size: 10px;
      font-weight: 600;
      padding: 1px 6px;
      border-radius: 4px;
    }
    .pill-on { background: rgba(52, 211, 153, 0.14); color: #34d399; }
    .pill-off { background: rgba(255, 255, 255, 0.06); color: rgba(255, 255, 255, 0.45); }
    svg { width: 14px; height: 14px; flex-shrink: 0; }
  </style>
</head>
<body>
  <div class="panel">
    <div class="header">
      <span class="brand">MIDGARD</span>
      <span class="stats"><strong>${runningCount}/${state.slots.length}</strong> · ${state.totalCpu.toFixed(1)}% · ${state.totalMemoryMB} MB</span>
    </div>

    <div class="group">
      <button class="btn" onclick="act('toggle-window')">
        <span class="btn-left">
          <svg viewBox="0 0 16 16" fill="none" stroke="#38bdf8" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="3" width="11" height="10" rx="1.5"/></svg>
          <span>${state.windowVisible ? 'Ocultar Midgard' : 'Abrir Midgard'}</span>
        </span>
      </button>

      <button class="btn" onclick="act('toggle-mute-all')">
        <span class="btn-left">
          <svg viewBox="0 0 16 16" fill="none" stroke="#22d3ee" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6.5h2.5L9 3.5v9L5.5 9.5H3z"/><path d="M11.5 5.5a3.5 3.5 0 0 1 0 5"/></svg>
          <span>Silenciar tudo</span>
        </span>
        <span class="pill ${state.muteAll ? 'pill-on' : 'pill-off'}">${state.muteAll ? 'ON' : 'OFF'}</span>
      </button>

      <button class="btn" onclick="act('toggle-all-running')">
        <span class="btn-left">
          <svg viewBox="0 0 16 16" fill="none" stroke="${anyRunning ? '#fb7185' : '#34d399'}" stroke-width="1.8" stroke-linecap="round"><path d="M8 2.5v5"/><path d="M4.5 4.8a5 5 0 1 0 7 0"/></svg>
          <span>${anyRunning ? 'Desligar todas' : 'Iniciar todas'}</span>
        </span>
      </button>
    </div>

    ${visibleSlots.length > 0 ? `<div class="slots">${slotsHtml}</div>` : ''}

    <button class="btn btn-quit" onclick="act('quit')">
      <span class="btn-left">
        <svg viewBox="0 0 16 16" fill="none" stroke="#fb7185" stroke-width="1.8" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>
        <span>Sair do Midgard</span>
      </span>
    </button>
  </div>

  <script>
    function act(action, slotId) {
      window.midgardTray.act(action, slotId);
    }
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') window.midgardTray.close();
    });
  </script>
</body>
</html>`;

  popup.once('ready-to-show', () => {
    if (!popup.isDestroyed()) {
      popup.show();
      popup.focus();
    }
  });
  popup.on('blur', () => {
    closeTrayMenu();
  });
  popup.on('closed', () => {
    if (trayWin === popup) trayWin = null;
  });

  void popup.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {});
}
