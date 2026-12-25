import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, screen, type NativeImage } from 'electron';

export interface TraySlotItem {
  id: string;
  name: string;
  running: boolean;
  eco: boolean;
  cpuPercent: number;
  memoryMB: number;
}

export interface TrayMenuState {
  logoPath: string;
  windowVisible: boolean;
  muteAll: boolean;
  allEco: boolean;
  totalCpu: number;
  totalMemoryMB: number;
  slots: TraySlotItem[];
}

// [Tray Popup Menu]
let trayWin: BrowserWindow | null = null;
let trayReady = false;
let pendingState: TrayMenuState | null = null;
let lastRenderedKey = '';
let lastRenderedSlotCount = -1;
let lastClosedAt = 0;
let cachedLogoDataUrl = '';

const PLAY_SVG =
  '<svg viewBox="0 0 24 24" fill="none" style="color:#34d399"><path fill="currentColor" fill-rule="evenodd" d="M22 12C22 10.9648 21.4695 9.92953 20.4086 9.35258L7.59661 2.38548C5.53435 1.26402 3 2.72368 3 5.0329L3 12H22Z" clip-rule="evenodd"/><path fill="currentColor" d="M7.59662 21.6145L20.4086 14.6474C21.4695 14.0705 22 13.0352 22 12H3L3 18.9671C3 21.2763 5.53435 22.736 7.59662 21.6145Z" opacity=".5"/></svg>';
const CPU_SVG =
  '<svg viewBox="0 0 24 24" fill="none"><rect opacity="0.45" x="5" y="5" width="14" height="14" rx="3" fill="#34d399"/><path d="M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3" stroke="#34d399" stroke-width="2" stroke-linecap="round"/><rect x="9" y="9" width="6" height="6" rx="1.2" fill="#34d399"/></svg>';
const RAM_SVG =
  '<svg viewBox="0 0 24 24" fill="none"><rect opacity="0.45" x="3" y="4" width="18" height="7" rx="2" fill="#38bdf8"/><rect opacity="0.45" x="3" y="13" width="18" height="7" rx="2" fill="#38bdf8"/><circle cx="7.5" cy="7.5" r="1.2" fill="#38bdf8"/><circle cx="7.5" cy="16.5" r="1.2" fill="#38bdf8"/><path d="M12 7.5h5M12 16.5h5" stroke="#38bdf8" stroke-width="1.8" stroke-linecap="round"/></svg>';

export function isTrayMenuOpen(): boolean {
  return Boolean(trayWin && !trayWin.isDestroyed());
}

export function closeTrayMenu(): void {
  if (trayWin && !trayWin.isDestroyed()) {
    lastClosedAt = Date.now();
    trayWin.destroy();
  }
  trayWin = null;
  trayReady = false;
  pendingState = null;
  lastRenderedKey = '';
  lastRenderedSlotCount = -1;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function readLogoDataUrl(logoPath: string): string {
  if (cachedLogoDataUrl) return cachedLogoDataUrl;
  try {
    cachedLogoDataUrl = `data:image/png;base64,${fs.readFileSync(logoPath).toString('base64')}`;
    return cachedLogoDataUrl;
  } catch {
    return '';
  }
}

function buildRenderKey(state: TrayMenuState): string {
  const visible = state.slots
    .slice(0, 8)
    .map((s) => `${s.id}:${s.name}:${s.running ? 1 : 0}:${s.eco ? 1 : 0}:${s.cpuPercent.toFixed(1)}:${s.memoryMB}`)
    .join('|');
  return `${state.muteAll ? 1 : 0}:${state.allEco ? 1 : 0}:${state.totalCpu.toFixed(1)}:${state.totalMemoryMB}:${state.slots.length}:${visible}`;
}

function computeMenuHeight(visibleCount: number): number {
  const slotsHeight = visibleCount > 0 ? visibleCount * 34 + 16 : 0;
  return Math.min(460, 126 + slotsHeight);
}

function renderInnerHtml(state: TrayMenuState, logoDataUrl: string): string {
  const visibleSlots = state.slots.slice(0, 8);
  const runningCount = state.slots.filter((s) => s.running).length;
  const anyRunning = runningCount > 0;

  const slotsHtml = visibleSlots
    .map(
      (s) => `
      <div class="slot-row">
        <button class="slot-main" data-action="focus-slot" data-slot-id="${escapeHtml(s.id)}" title="Abrir ${escapeHtml(s.name)}">
          <span class="dot ${s.running ? 'dot-on' : 'dot-off'}"></span>
          <span class="slot-name">${escapeHtml(s.name)}</span>
          ${
            s.running
              ? `<span class="slot-stats"><span class="slot-stat">${CPU_SVG}<span>${s.cpuPercent.toFixed(1)}%</span></span><span class="slot-stat">${RAM_SVG}<span>${s.memoryMB} MB</span></span></span>`
              : '<span class="slot-stopped">Parada</span>'
          }
        </button>
        <div class="slot-right">
          <button
            class="mini-btn"
            data-action="reload-slot"
            data-slot-id="${escapeHtml(s.id)}"
            title="Recarregar conta"
            ${s.running ? '' : 'disabled'}
          >
            <svg viewBox="0 0 24 24" fill="none"><path opacity="0.45" d="M20 12a8 8 0 1 1-2.34-5.66" stroke="#38bdf8" stroke-width="2.2" stroke-linecap="round"/><path d="M20 4v5h-5l5-5Z" fill="#38bdf8"/></svg>
          </button>
          <button
            class="mini-btn"
            data-action="toggle-slot"
            data-slot-id="${escapeHtml(s.id)}"
            title="${s.running ? 'Desligar conta' : 'Iniciar conta'}"
          >
            ${
              s.running
                ? '<svg viewBox="0 0 24 24" fill="none"><path opacity="0.45" d="M18.36 6.64a9 9 0 1 1-12.73 0" stroke="#fb7185" stroke-width="2.2" stroke-linecap="round"/><path d="M12 3v7" stroke="#fb7185" stroke-width="2.2" stroke-linecap="round"/></svg>'
                : PLAY_SVG
            }
          </button>
        </div>
      </div>`,
    )
    .join('');

  return `
    <div class="header">
      ${logoDataUrl ? `<img class="logo" src="${logoDataUrl}" alt="Midgard" />` : '<span class="brand">MIDGARD</span>'}
      <div class="metrics">
        <span class="metric-item">
          ${CPU_SVG}
          <span>${state.totalCpu.toFixed(1)}%</span>
        </span>
        <span class="sep">|</span>
        <span class="metric-item">
          ${RAM_SVG}
          <span>${state.totalMemoryMB} MB</span>
        </span>
      </div>
    </div>

    <div class="actions">
      <button class="icon-btn" data-action="toggle-mute-all" title="${state.muteAll ? 'Ativar som de todas' : 'Silenciar tudo'}">
        ${
          state.muteAll
            ? '<svg viewBox="0 0 24 24" fill="none"><path opacity="0.45" d="M3 10v4h4l5 4V6L7 10H3Z" fill="rgba(255,255,255,0.4)"/><path d="M16 9l5 6m0-6l-5 6" stroke="rgba(255,255,255,0.45)" stroke-width="2" stroke-linecap="round"/></svg>'
            : '<svg viewBox="0 0 24 24" fill="none"><path d="M3 10v4h4l5 4V6L7 10H3Z" fill="#22d3ee"/><path opacity="0.5" d="M16 8.5a5 5 0 0 1 0 7M18.8 6a8.5 8.5 0 0 1 0 12" stroke="#22d3ee" stroke-width="2" stroke-linecap="round"/></svg>'
        }
      </button>

      <button class="icon-btn" data-action="toggle-eco-all" title="${state.allEco ? 'Modo Normal em todas' : 'Modo Eco em todas'}">
        <svg viewBox="0 0 24 24" fill="none" style="color:${state.allEco ? '#34d399' : 'rgba(255,255,255,0.45)'}"><path fill="currentColor" d="M12 2C12.4992 2 12.9986 2.10821 13.4629 2.3252C14.5712 2.84325 15.5689 3.62056 16.4316 4.56836C17.3062 5.52916 18.0422 6.66557 18.6143 7.88574C19.1839 9.10061 19.5906 10.399 19.8105 11.6895C19.935 12.4197 20 13.1474 20 13.8564C20 18.3539 16.4183 22 12 22V2Z" opacity=".5"/><path fill="currentColor" d="M16.4316 4.56836C17.3062 5.52916 18.0422 6.66557 18.6143 7.88574C19.1839 9.10061 19.5906 10.399 19.8105 11.6895C19.935 12.4197 20 13.1474 20 13.8564C20 18.3539 16.4183 22 12 22V9L16.4316 4.56836Z" opacity=".5"/><path fill="currentColor" d="M18.6143 7.88574C19.1839 9.10061 19.5906 10.399 19.8105 11.6895C19.935 12.4197 20 13.1474 20 13.8564C20 18.3539 16.4183 22 12 22V14.5L18.6143 7.88574Z" opacity=".5"/><path fill="currentColor" d="M19.8105 11.6895C19.935 12.4197 20 13.1474 20 13.8564C20 18.3539 16.4183 22 12 22V19.5L19.8105 11.6895Z" opacity=".5"/><path fill="currentColor" d="M12 22C7.58172 22 4 18.3539 4 13.8564C4.0001 9.39433 6.55344 4.18719 10.5371 2.3252C11.0014 2.10821 11.5008 2 12 2V22Z"/></svg>
      </button>

      <button class="icon-btn" data-action="reload-all" title="Recarregar contas ativas" ${anyRunning ? '' : 'disabled'}>
        <svg viewBox="0 0 24 24" fill="none"><path opacity="0.45" d="M20 12a8 8 0 1 1-2.34-5.66" stroke="#38bdf8" stroke-width="2.2" stroke-linecap="round"/><path d="M20 4v5h-5l5-5Z" fill="#38bdf8"/></svg>
      </button>

      <button class="icon-btn" data-action="toggle-all-running" title="${anyRunning ? 'Desligar todas' : 'Iniciar todas'}">
        ${
          anyRunning
            ? '<svg viewBox="0 0 24 24" fill="none"><path opacity="0.45" d="M18.36 6.64a9 9 0 1 1-12.73 0" stroke="#fb7185" stroke-width="2.2" stroke-linecap="round"/><path d="M12 3v7" stroke="#fb7185" stroke-width="2.2" stroke-linecap="round"/></svg>'
            : PLAY_SVG
        }
      </button>
    </div>

    ${visibleSlots.length > 0 ? `<div class="slots">${slotsHtml}</div>` : ''}

    <button class="quit-btn" data-action="open-confirm" title="Sair do Midgard">
      <svg viewBox="0 0 24 24" fill="none"><path fill="currentColor" d="M5.11 9.57c0-2.7 0-4.05.63-5.04a4 4 0 0 1 1.22-1.22c.99-.63 2.34-.63 5.04-.63s4.05 0 5.04.63a4 4 0 0 1 1.22 1.22c.63.99.63 2.34.63 5.04v11.82H5.1z" opacity=".2"/><path stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M5.11 21.12V8.68c0-2.83 0-4.24.88-5.12s2.3-.88 5.12-.88h3.93c.79 0 1.18 0 1.5.08a3 3 0 0 1 2.27 2.26c.08.33.08.72.08 1.51m0 10.43v4.16m2.29.27H2.82m14.5-6.65l.62-.62c1-1 1.5-1.5 1.5-2.12s-.5-1.12-1.5-2.12l-.62-.62M13.3 12h5.73"/></svg>
    </button>
  `;
}

export function updateTrayMenu(state: TrayMenuState): void {
  if (!trayWin || trayWin.isDestroyed() || trayWin.webContents.isDestroyed()) return;
  if (!trayReady) {
    pendingState = state;
    return;
  }

  const nextKey = buildRenderKey(state);
  if (nextKey === lastRenderedKey) return;
  lastRenderedKey = nextKey;

  const visibleCount = Math.min(state.slots.length, 8);
  if (visibleCount !== lastRenderedSlotCount) {
    lastRenderedSlotCount = visibleCount;
    const bounds = trayWin.getBounds();
    const nextHeight = computeMenuHeight(visibleCount);
    if (bounds.height !== nextHeight) {
      trayWin.setBounds({
        x: bounds.x,
        y: bounds.y + (bounds.height - nextHeight),
        width: bounds.width,
        height: nextHeight,
      });
    }
  }

  const logoDataUrl = readLogoDataUrl(state.logoPath);
  const inner = renderInnerHtml(state, logoDataUrl);
  void trayWin.webContents
    .executeJavaScript(
      `(() => { const p = document.getElementById('panel'); if (p) p.innerHTML = ${JSON.stringify(inner)}; })()`,
      true,
    )
    .catch(() => {});
}

export function openTrayMenu(icon: NativeImage, state: TrayMenuState): void {
  if (trayWin && !trayWin.isDestroyed()) {
    closeTrayMenu();
    return;
  }
  if (Date.now() - lastClosedAt < 180) return;

  const logoDataUrl = readLogoDataUrl(state.logoPath);
  const visibleCount = Math.min(state.slots.length, 8);
  const width = 316;
  const height = computeMenuHeight(visibleCount);

  lastRenderedKey = buildRenderKey(state);
  lastRenderedSlotCount = visibleCount;
  trayReady = false;
  pendingState = null;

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
      padding: 10px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .logo {
      height: 14px;
      width: auto;
      object-fit: contain;
    }
    .brand {
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.06em;
    }
    .metrics {
      height: 24px;
      border-radius: 6px;
      background: #1A1A1A;
      border: 1px solid rgba(255, 255, 255, 0.08);
      padding: 0 8px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      color: rgba(255, 255, 255, 0.85);
      font-variant-numeric: tabular-nums;
    }
    .metric-item {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .metric-item svg {
      width: 13px;
      height: 13px;
      flex-shrink: 0;
    }
    .sep { color: rgba(255, 255, 255, 0.16); }
    .actions {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 6px;
    }
    .icon-btn {
      height: 32px;
      border-radius: 6px;
      background: #1A1A1A;
      border: 1px solid rgba(255, 255, 255, 0.08);
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: background 120ms, border-color 120ms, transform 100ms;
    }
    .icon-btn:hover:not(:disabled) { background: #242424; border-color: rgba(255, 255, 255, 0.16); }
    .icon-btn:active:not(:disabled) { transform: scale(0.95); }
    .icon-btn:disabled { opacity: 0.35; cursor: default; }
    .icon-btn svg { width: 16px; height: 16px; }
    .slots {
      background: #0A0A0A;
      border: 1px solid rgba(255, 255, 255, 0.06);
      border-radius: 6px;
      padding: 4px;
      display: flex;
      flex-direction: column;
      gap: 2px;
      overflow-y: auto;
    }
    .slot-row {
      height: 32px;
      border-radius: 5px;
      padding: 0 4px 0 7px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      transition: background 120ms;
    }
    .slot-row:hover { background: #141414; }
    .slot-main {
      flex: 1;
      min-width: 0;
      height: 100%;
      border: none;
      background: transparent;
      color: rgba(255, 255, 255, 0.9);
      font-size: 11px;
      font-weight: 500;
      display: flex;
      align-items: center;
      gap: 7px;
      cursor: pointer;
      text-align: left;
    }
    .slot-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .slot-stats {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      margin-left: 2px;
      font-size: 10px;
      color: rgba(255, 255, 255, 0.55);
      font-variant-numeric: tabular-nums;
      flex-shrink: 0;
    }
    .slot-stat {
      display: inline-flex;
      align-items: center;
      gap: 3px;
    }
    .slot-stat svg { width: 11px; height: 11px; flex-shrink: 0; }
    .slot-stopped { font-size: 10px; color: rgba(255, 255, 255, 0.35); flex-shrink: 0; }
    .slot-right { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
    .dot { width: 7px; height: 7px; border-radius: 9999px; flex-shrink: 0; }
    .dot-on { background: #34d399; }
    .dot-off { background: rgba(255, 255, 255, 0.25); }
    .mini-btn {
      width: 24px;
      height: 24px;
      border-radius: 5px;
      background: #1A1A1A;
      border: 1px solid rgba(255, 255, 255, 0.08);
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
    }
    .mini-btn:hover:not(:disabled) { background: #242424; border-color: rgba(255, 255, 255, 0.16); }
    .mini-btn:disabled { opacity: 0.32; cursor: default; }
    .mini-btn svg { width: 13px; height: 13px; }
    .quit-btn {
      width: 100%;
      height: 32px;
      border-radius: 6px;
      background: #1A1A1A;
      border: 1px solid rgba(255, 255, 255, 0.08);
      color: #fb7185;
      font-size: 11px;
      font-weight: 500;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      cursor: pointer;
      flex-shrink: 0;
      transition: background 120ms, border-color 120ms, transform 100ms;
    }
    .quit-btn:hover { background: rgba(244, 63, 94, 0.14); border-color: rgba(244, 63, 94, 0.35); }
    .quit-btn:active { transform: scale(0.98); }
    .quit-btn svg { width: 16px; height: 16px; }
    .confirm-overlay {
      position: fixed;
      inset: 0;
      background: rgba(10, 10, 10, 0.78);
      backdrop-filter: blur(4px);
      border-radius: 6px;
      display: none;
      align-items: center;
      justify-content: center;
      padding: 14px;
      z-index: 20;
    }
    .confirm-overlay.open { display: flex; }
    .confirm-card {
      width: 100%;
      background: #141414;
      border: 1px solid rgba(255, 255, 255, 0.1);
      border-radius: 6px;
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      text-align: center;
    }
    .confirm-title {
      font-size: 12px;
      font-weight: 600;
      color: #fff;
    }
    .confirm-sub {
      font-size: 11px;
      color: rgba(255, 255, 255, 0.55);
      line-height: 1.35;
    }
    .confirm-actions {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
    }
    .confirm-cancel,
    .confirm-ok {
      height: 30px;
      border-radius: 6px;
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      transition: background 120ms, border-color 120ms, transform 100ms;
    }
    .confirm-cancel {
      background: #1A1A1A;
      border: 1px solid rgba(255, 255, 255, 0.08);
      color: rgba(255, 255, 255, 0.85);
    }
    .confirm-cancel:hover { background: #242424; border-color: rgba(255, 255, 255, 0.16); }
    .confirm-ok {
      background: rgba(244, 63, 94, 0.16);
      border: 1px solid rgba(244, 63, 94, 0.35);
      color: #fb7185;
    }
    .confirm-ok:hover { background: rgba(244, 63, 94, 0.24); border-color: rgba(244, 63, 94, 0.55); }
    .confirm-cancel:active, .confirm-ok:active { transform: scale(0.97); }
    ::-webkit-scrollbar { width: 4px; }
    ::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.14); border-radius: 9999px; }
  </style>
</head>
<body>
  <div id="panel" class="panel">${renderInnerHtml(state, logoDataUrl)}</div>
  <div id="confirmOverlay" class="confirm-overlay">
    <div class="confirm-card">
      <div class="confirm-title">Encerrar o Midgard?</div>
      <div class="confirm-sub">Todas as contas em execução serão fechadas.</div>
      <div class="confirm-actions">
        <button class="confirm-cancel" data-action="close-confirm">Cancelar</button>
        <button class="confirm-ok" data-action="quit">Sair</button>
      </div>
    </div>
  </div>
  <script>
    const confirmOverlay = document.getElementById('confirmOverlay');
    function openConfirm() {
      if (confirmOverlay) confirmOverlay.classList.add('open');
    }
    function closeConfirm() {
      if (confirmOverlay) confirmOverlay.classList.remove('open');
    }
    document.addEventListener('click', (e) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (target === confirmOverlay) {
        closeConfirm();
        return;
      }
      const btn = target.closest('[data-action]');
      if (!(btn instanceof HTMLElement) || btn.hasAttribute('disabled')) return;
      const action = btn.dataset.action;
      if (!action) return;
      if (action === 'open-confirm') {
        openConfirm();
        return;
      }
      if (action === 'close-confirm') {
        closeConfirm();
        return;
      }
      window.midgardTray.act(action, btn.dataset.slotId || undefined);
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (confirmOverlay && confirmOverlay.classList.contains('open')) {
          closeConfirm();
          return;
        }
        window.midgardTray.close();
      }
    });
  </script>
</body>
</html>`;

  popup.webContents.once('did-finish-load', () => {
    trayReady = true;
    if (pendingState) {
      const next = pendingState;
      pendingState = null;
      updateTrayMenu(next);
    }
  });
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
    if (trayWin === popup) {
      trayWin = null;
      trayReady = false;
      pendingState = null;
      lastRenderedKey = '';
      lastRenderedSlotCount = -1;
    }
  });

  void popup.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {});
}
