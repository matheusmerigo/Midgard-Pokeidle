import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, type NativeImage, screen } from 'electron';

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
let lastStructureKey = '';
let lastMetricsKey = '';
let lastRenderedSlotCount = -1;
let lastClosedAt = 0;
let cachedLogoDataUrl = '';

const PLAY_SVG =
  '<svg viewBox="0 0 24 24" fill="none" style="color:#34d399"><path fill="currentColor" fill-rule="evenodd" d="M22 12C22 10.9648 21.4695 9.92953 20.4086 9.35258L7.59661 2.38548C5.53435 1.26402 3 2.72368 3 5.0329L3 12H22Z" clip-rule="evenodd"/><path fill="currentColor" d="M7.59662 21.6145L20.4086 14.6474C21.4695 14.0705 22 13.0352 22 12H3L3 18.9671C3 21.2763 5.53435 22.736 7.59662 21.6145Z" opacity=".5"/></svg>';
const POWER_SVG =
  '<svg viewBox="0 0 24 24" fill="none" style="color:#fb7185"><path fill="currentColor" d="M8.7919 4.39712C9.17345 4.23591 9.35208 3.79591 9.19087 3.41435C9.02966 3.0328 8.58966 2.85417 8.2081 3.01538C4.70832 4.49406 2.25 7.95925 2.25 12.0003C2.25 17.3851 6.61522 21.7503 12 21.7503C17.3848 21.7503 21.75 17.3851 21.75 12.0003C21.75 7.95925 19.2917 4.49406 15.7919 3.01538C15.4103 2.85417 14.9703 3.0328 14.8091 3.41435C14.6479 3.79591 14.8265 4.23591 15.2081 4.39712C18.1722 5.64947 20.25 8.58312 20.25 12.0003C20.25 16.5567 16.5563 20.2503 12 20.2503C7.44365 20.2503 3.75 16.5567 3.75 12.0003C3.75 8.58312 5.82779 5.64947 8.7919 4.39712Z" opacity=".5"/><path fill="currentColor" d="M12.75 2C12.75 1.58579 12.4142 1.25 12 1.25C11.5858 1.25 11.25 1.58579 11.25 2V6C11.25 6.41421 11.5858 6.75 12 6.75C12.4142 6.75 12.75 6.41421 12.75 6V2Z"/></svg>';
const CPU_SVG =
  '<svg viewBox="0 0 24 24" fill="none" style="color:#34d399"><path fill="currentColor" d="M9.18091 9.18091C9.23402 9.1278 9.32886 9.06211 9.63147 9.02143C9.95415 8.97804 10.3921 8.97656 11.0696 8.97656H12.9301C13.6075 8.97656 14.0455 8.97804 14.3682 9.02143C14.6708 9.06211 14.7656 9.1278 14.8187 9.18091C14.8718 9.23402 14.9375 9.32886 14.9782 9.63147C15.0216 9.95415 15.0231 10.3921 15.0231 11.0696V12.9301C15.0231 13.6075 15.0216 14.0455 14.9782 14.3682C14.9375 14.6708 14.8718 14.7656 14.8187 14.8187C14.7656 14.8718 14.6708 14.9375 14.3682 14.9782C14.0455 15.0216 13.6075 15.0231 12.9301 15.0231H11.0696C10.3921 15.0231 9.95415 15.0216 9.63147 14.9782C9.32886 14.9375 9.23402 14.8718 9.18091 14.8187C9.1278 14.7656 9.06211 14.6708 9.02143 14.3682C8.97804 14.0455 8.97656 13.6075 8.97656 12.9301V11.0696C8.97656 10.3921 8.97804 9.95415 9.02143 9.63147C9.06211 9.32886 9.1278 9.23402 9.18091 9.18091Z" opacity=".5"/><path fill="currentColor" d="M11.8311 9.7334C12.055 9.42015 12.4903 9.34769 12.8037 9.57129C13.1172 9.79524 13.1907 10.2314 12.9668 10.5449L12.4258 11.3018H12.9307C13.1918 11.3019 13.4313 11.4484 13.5508 11.6807C13.6702 11.913 13.6499 12.1927 13.498 12.4053L12.1689 14.2656C11.945 14.5791 11.5088 14.6517 11.1953 14.4277C10.8821 14.2037 10.8093 13.7675 11.0332 13.4541L11.5742 12.6973H11.0693C10.8082 12.6971 10.5687 12.5506 10.4492 12.3184C10.3299 12.0861 10.3502 11.8063 10.502 11.5938L11.8311 9.7334Z"/><path fill="currentColor" fill-rule="evenodd" d="M14.791 2C15.176 2.00017 15.4881 2.31224 15.4883 2.69727V5.48828C15.4883 5.52476 15.4859 5.56073 15.4805 5.5957C16.4163 5.71069 17.0645 5.94925 17.5576 6.44238C18.0508 6.93552 18.2893 7.58367 18.4043 8.51953C18.4393 8.51413 18.4752 8.51172 18.5117 8.51172H21.3027C21.6878 8.51194 21.9998 8.82395 22 9.20898C22 9.59416 21.6879 9.90701 21.3027 9.90723H18.4951C18.5066 10.3286 18.5107 10.7922 18.5117 11.3027H21.3027C21.6879 11.303 22 11.6148 22 12C22 12.3852 21.6879 12.697 21.3027 12.6973H18.5107C18.5097 13.2078 18.5066 13.6714 18.4951 14.0928H21.3027C21.6879 14.093 22 14.4058 22 14.791C21.9998 15.176 21.6878 15.4881 21.3027 15.4883H18.5117C18.4752 15.4883 18.4393 15.4859 18.4043 15.4805C18.2893 16.4163 18.0508 17.0645 17.5576 17.5576C17.0645 18.0508 16.4163 18.2893 15.4805 18.4043C15.4859 18.4393 15.4883 18.4752 15.4883 18.5117V21.3027C15.4881 21.6878 15.176 21.9998 14.791 22C14.4058 22 14.093 21.6879 14.0928 21.3027V18.4951C13.6714 18.5066 13.2078 18.5107 12.6973 18.5117V21.3027C12.697 21.6879 12.3852 22 12 22C11.6148 22 11.303 21.6879 11.3027 21.3027V18.5107C10.7922 18.5097 10.3286 18.5066 9.90723 18.4951V21.3027C9.90701 21.6879 9.59416 22 9.20898 22C8.82395 21.9998 8.51194 21.6878 8.51172 21.3027V18.5117C8.51172 18.4752 8.51413 18.4393 8.51953 18.4043C7.58367 18.2893 6.93552 18.0508 6.44238 17.5576C5.94925 17.0645 5.71069 16.4163 5.5957 15.4805C5.56073 15.4859 5.52476 15.4883 5.48828 15.4883H2.69727C2.31224 15.4881 2.00017 15.176 2 14.791C2 14.4058 2.31214 14.093 2.69727 14.0928H5.50488C5.49336 13.6714 5.48935 13.2078 5.48828 12.6973H2.69727C2.31214 12.697 2 12.3852 2 12C2 11.6148 2.31214 11.303 2.69727 11.3027H5.48926C5.49032 10.7922 5.49336 10.3286 5.50488 9.90723H2.69727C2.31214 9.90701 2 9.59416 2 9.20898C2.00017 8.82395 2.31224 8.51194 2.69727 8.51172H5.48828C5.52476 8.51172 5.56073 8.51413 5.5957 8.51953C5.71069 7.58367 5.94925 6.93552 6.44238 6.44238C6.93552 5.94925 7.58367 5.71069 8.51953 5.5957C8.51413 5.56073 8.51172 5.52476 8.51172 5.48828V2.69727C8.51194 2.31224 8.82395 2.00017 9.20898 2C9.59416 2 9.90701 2.31214 9.90723 2.69727V5.50488C10.3286 5.49336 10.7922 5.48935 11.3027 5.48828V2.69727C11.303 2.31214 11.6148 2 12 2C12.3852 2 12.697 2.31214 12.6973 2.69727V5.48926C13.2078 5.49032 13.6714 5.49336 14.0928 5.50488V2.69727C14.093 2.31214 14.4058 2 14.791 2ZM11.0234 7.58105C10.4051 7.58102 9.87196 7.58131 9.44531 7.63867C8.98812 7.70019 8.54981 7.83886 8.19434 8.19434C7.83886 8.54981 7.70019 8.98812 7.63867 9.44531C7.58131 9.87196 7.58102 10.4051 7.58105 11.0234V12.9766C7.58102 13.5949 7.58131 14.128 7.63867 14.5547C7.70019 15.0119 7.83886 15.4502 8.19434 15.8057C8.54981 16.1611 8.98812 16.2998 9.44531 16.3613C9.87195 16.4187 10.4051 16.419 11.0234 16.4189H12.9766C13.5949 16.419 14.128 16.4187 14.5547 16.3613C15.0119 16.2998 15.4502 16.1611 15.8057 15.8057C16.1611 15.4502 16.2998 15.0119 16.3613 14.5547C16.4187 14.128 16.419 13.5949 16.4189 12.9766V11.0234C16.419 10.4051 16.4187 9.87196 16.3613 9.44531C16.2998 8.98812 16.1611 8.54981 15.8057 8.19434C15.4502 7.83886 15.0119 7.70019 14.5547 7.63867C14.128 7.58131 13.5949 7.58102 12.9766 7.58105H11.0234Z" clip-rule="evenodd"/></svg>';
const RAM_SVG =
  '<svg viewBox="0 0 24 24" fill="none" style="color:#38bdf8"><g fill="currentColor" opacity=".5"><path d="M14 21H10C6.22876 21 4.34315 21 3.17157 19.8284C2 18.6569 2 16.7712 2 13V12.75H22V13C22 16.7712 22 18.6569 20.8284 19.8284C19.6569 21 17.7712 21 14 21Z"/><path d="M10 3H14C17.7712 3 19.6569 3 20.8284 4.17157C22 5.34315 22 7.22876 22 11V11.25H2V11C2 7.22876 2 5.34315 3.17157 4.17157C4.34315 3 6.22876 3 10 3Z"/></g><path fill="currentColor" d="M6 14.75C6.41421 14.75 6.75 15.0858 6.75 15.5V17.5C6.75 17.9142 6.41421 18.25 6 18.25C5.58579 18.25 5.25 17.9142 5.25 17.5V15.5C5.25 15.0858 5.58579 14.75 6 14.75Z"/><path fill="currentColor" d="M9 14.75C9.41421 14.75 9.75 15.0858 9.75 15.5V17.5C9.75 17.9142 9.41421 18.25 9 18.25C8.58579 18.25 8.25 17.9142 8.25 17.5V15.5C8.25 15.0858 8.58579 14.75 9 14.75Z"/><path fill="currentColor" d="M18 15.75C18.4142 15.75 18.75 16.0858 18.75 16.5C18.75 16.9142 18.4142 17.25 18 17.25H13.5C13.0858 17.25 12.75 16.9142 12.75 16.5C12.75 16.0858 13.0858 15.75 13.5 15.75H18Z"/><path fill="currentColor" d="M22 12.75H2V11.25H22V12.75Z"/><path fill="currentColor" d="M6 5.75C6.41421 5.75 6.75 6.08579 6.75 6.5V8.5C6.75 8.91421 6.41421 9.25 6 9.25C5.58579 9.25 5.25 8.91421 5.25 8.5V6.5C5.25 6.08579 5.58579 5.75 6 5.75Z"/><path fill="currentColor" d="M9 5.75C9.41421 5.75 9.75 6.08579 9.75 6.5V8.5C9.75 8.91421 9.41421 9.25 9 9.25C8.58579 9.25 8.25 8.91421 8.25 8.5V6.5C8.25 6.08579 8.58579 5.75 9 5.75Z"/><path fill="currentColor" d="M18 6.75C18.4142 6.75 18.75 7.08579 18.75 7.5C18.75 7.91421 18.4142 8.25 18 8.25H13.5C13.0858 8.25 12.75 7.91421 12.75 7.5C12.75 7.08579 13.0858 6.75 13.5 6.75H18Z"/></svg>';

export function isTrayMenuOpen(): boolean {
  return Boolean(trayWin && !trayWin.isDestroyed());
}

export function isTrayWebContents(wc: Electron.WebContents): boolean {
  return Boolean(trayWin && !trayWin.isDestroyed() && trayWin.webContents === wc);
}

export function closeTrayMenu(): void {
  if (trayWin && !trayWin.isDestroyed()) {
    lastClosedAt = Date.now();
    trayWin.destroy();
  }
  trayWin = null;
  trayReady = false;
  pendingState = null;
  lastStructureKey = '';
  lastMetricsKey = '';
  lastRenderedSlotCount = -1;
}

function escapeHtml(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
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

function buildStructureKey(state: TrayMenuState): string {
  const visible = state.slots
    .slice(0, 8)
    .map((s) => `${s.id}:${s.name}:${s.running ? 1 : 0}:${s.eco ? 1 : 0}`)
    .join('|');
  return `${state.allEco ? 1 : 0}:${state.slots.length}:${visible}`;
}

function buildMetricsKey(state: TrayMenuState): string {
  return `${state.totalCpu.toFixed(1)}:${state.totalMemoryMB}`;
}

function computeMenuHeight(visibleCount: number): number {
  if (visibleCount <= 0) return 166;
  const slotsBox = 10 + visibleCount * 32 + (visibleCount - 1) * 2;
  return Math.min(460, 174 + slotsBox);
}

function renderInnerHtml(state: TrayMenuState, logoDataUrl: string): string {
  const visibleSlots = state.slots.slice(0, 8);
  const runningCount = state.slots.filter((s) => s.running).length;
  const anyRunning = runningCount > 0;

  const slotsHtml = visibleSlots
    .map(
      (s) => `
      <div class="slot-row">
        <button class="slot-main" data-action="focus-slot" data-slot-id="${escapeHtml(s.id)}">
          <span class="dot ${s.running ? 'dot-on' : 'dot-off'}"></span>
          <span class="slot-name">${escapeHtml(s.name)}</span>
          ${s.running ? '' : '<span class="slot-stopped">Parada</span>'}
        </button>
      </div>`,
    )
    .join('');

  return `
    <div class="header">
      ${logoDataUrl ? `<img class="logo" src="${logoDataUrl}" alt="Midgard" />` : '<span class="brand">MIDGARD</span>'}
    </div>

    <div class="actions">
      <button class="icon-btn" data-action="toggle-eco-all" aria-label="Alternar modo Eco">
        <svg viewBox="0 0 24 24" fill="none" style="color:${state.allEco ? '#34d399' : 'rgba(255,255,255,0.45)'}"><path fill="currentColor" d="M12 2C12.4992 2 12.9986 2.10821 13.4629 2.3252C14.5712 2.84325 15.5689 3.62056 16.4316 4.56836C17.3062 5.52916 18.0422 6.66557 18.6143 7.88574C19.1839 9.10061 19.5906 10.399 19.8105 11.6895C19.935 12.4197 20 13.1474 20 13.8564C20 18.3539 16.4183 22 12 22V2Z" opacity=".5"/><path fill="currentColor" d="M16.4316 4.56836C17.3062 5.52916 18.0422 6.66557 18.6143 7.88574C19.1839 9.10061 19.5906 10.399 19.8105 11.6895C19.935 12.4197 20 13.1474 20 13.8564C20 18.3539 16.4183 22 12 22V9L16.4316 4.56836Z" opacity=".5"/><path fill="currentColor" d="M18.6143 7.88574C19.1839 9.10061 19.5906 10.399 19.8105 11.6895C19.935 12.4197 20 13.1474 20 13.8564C20 18.3539 16.4183 22 12 22V14.5L18.6143 7.88574Z" opacity=".5"/><path fill="currentColor" d="M19.8105 11.6895C19.935 12.4197 20 13.1474 20 13.8564C20 18.3539 16.4183 22 12 22V19.5L19.8105 11.6895Z" opacity=".5"/><path fill="currentColor" d="M12 22C7.58172 22 4 18.3539 4 13.8564C4.0001 9.39433 6.55344 4.18719 10.5371 2.3252C11.0014 2.10821 11.5008 2 12 2V22Z"/></svg>
      </button>

      <button class="icon-btn" data-action="toggle-all-running" aria-label="${anyRunning ? 'Parar todas as contas' : 'Iniciar todas as contas'}">
        ${anyRunning ? POWER_SVG : PLAY_SVG}
      </button>
    </div>

    ${visibleSlots.length > 0 ? `<div class="slots">${slotsHtml}</div>` : ''}

    <div class="metrics-row">
      <div class="metric-box">
        ${CPU_SVG}
        <span data-metric="total-cpu">${state.totalCpu.toFixed(1)}%</span>
      </div>
      <div class="metric-box">
        ${RAM_SVG}
        <span data-metric="total-ram">${state.totalMemoryMB} MB</span>
      </div>
    </div>

    <button class="quit-btn" data-action="open-confirm" aria-label="Sair do Midgard">
      <svg viewBox="0 0 24 24" fill="none"><path fill="currentColor" d="M9.052 4.5C9 5.07763 9 5.80355 9 6.72183V17.2781C9 18.1964 9 18.9224 9.05201 19.5H8C5.64298 19.5 4.46447 19.5 3.73223 18.7678C3 18.0355 3 16.857 3 14.5V9.5C3 7.14298 3 5.96447 3.73223 5.23223C4.46447 4.5 5.64298 4.5 8 4.5H9.052Z" opacity=".5"/><path fill="currentColor" fill-rule="evenodd" d="M9.70725 2.4087C9 3.03569 9 4.18259 9 6.4764V17.5236C9 19.8174 9 20.9643 9.70725 21.5913C10.4145 22.2183 11.4955 22.0297 13.6576 21.6526L15.9864 21.2465C18.3809 20.8288 19.5781 20.62 20.2891 19.7417C21 18.8635 21 17.5933 21 15.0529V8.94711C21 6.40671 21 5.13652 20.2891 4.25826C19.5781 3.37999 18.3809 3.17118 15.9864 2.75354L13.6576 2.34736C11.4955 1.97026 10.4145 1.78171 9.70725 2.4087ZM12.75 10.9535C12.75 10.52 12.4142 10.1686 12 10.1686C11.5858 10.1686 11.25 10.52 11.25 10.9535V13.0465C11.25 13.48 11.5858 13.8314 12 13.8314C12.4142 13.8314 12.75 13.48 12.75 13.0465V10.9535Z" clip-rule="evenodd"/></svg>
    </button>
  `;
}

function syncTrayPopupHeight(popup: BrowserWindow): void {
  if (popup.isDestroyed() || popup.webContents.isDestroyed()) return;
  void popup.webContents
    .executeJavaScript(
      "(() => { const p = document.getElementById('panel'); return p ? Math.min(460, Math.ceil(p.getBoundingClientRect().height)) : 0; })()",
      true,
    )
    .then((measured: unknown) => {
      if (popup.isDestroyed() || typeof measured !== 'number' || measured < 120) return;
      const bounds = popup.getBounds();
      if (bounds.height === measured) return;
      const wa = screen.getDisplayMatching(bounds).workArea;
      const clampedY = Math.max(
        wa.y + 8,
        Math.min(wa.y + wa.height - measured - 8, bounds.y + (bounds.height - measured)),
      );
      popup.setBounds({ x: bounds.x, y: clampedY, width: bounds.width, height: measured });
    })
    .catch(() => {});
}

export function updateTrayMenu(state: TrayMenuState): void {
  if (!trayWin || trayWin.isDestroyed() || trayWin.webContents.isDestroyed()) return;
  if (!trayReady) {
    pendingState = state;
    return;
  }

  const nextStructureKey = buildStructureKey(state);
  const nextMetricsKey = buildMetricsKey(state);
  if (nextStructureKey === lastStructureKey && nextMetricsKey === lastMetricsKey) return;

  if (nextStructureKey === lastStructureKey) {
    lastMetricsKey = nextMetricsKey;
    const patch = {
      totalCpu: `${state.totalCpu.toFixed(1)}%`,
      totalRam: `${state.totalMemoryMB} MB`,
    };
    void trayWin.webContents
      .executeJavaScript(
        `(() => { const d = ${JSON.stringify(patch)}; const tc = document.querySelector('[data-metric="total-cpu"]'); if (tc) tc.textContent = d.totalCpu; const tr = document.querySelector('[data-metric="total-ram"]'); if (tr) tr.textContent = d.totalRam; })()`,
        true,
      )
      .catch(() => {});
    return;
  }

  lastStructureKey = nextStructureKey;
  lastMetricsKey = nextMetricsKey;

  const visibleCount = Math.min(state.slots.length, 8);
  if (visibleCount !== lastRenderedSlotCount) {
    lastRenderedSlotCount = visibleCount;
    const bounds = trayWin.getBounds();
    const nextHeight = computeMenuHeight(visibleCount);
    if (bounds.height !== nextHeight) {
      const wa = screen.getDisplayMatching(bounds).workArea;
      const clampedY = Math.max(
        wa.y + 8,
        Math.min(wa.y + wa.height - nextHeight - 8, bounds.y + (bounds.height - nextHeight)),
      );
      trayWin.setBounds({
        x: bounds.x,
        y: clampedY,
        width: bounds.width,
        height: nextHeight,
      });
    }
  }

  const logoDataUrl = readLogoDataUrl(state.logoPath);
  const inner = renderInnerHtml(state, logoDataUrl);
  void trayWin.webContents
    .executeJavaScript(
      `(() => { const p = document.getElementById('panel'); if (!p) return 0; const prev = p.querySelector('.slots'); const scrollTop = prev ? prev.scrollTop : 0; p.innerHTML = ${JSON.stringify(inner)}; if (scrollTop) { const next = p.querySelector('.slots'); if (next) next.scrollTop = scrollTop; } return Math.min(460, Math.ceil(p.getBoundingClientRect().height)); })()`,
      true,
    )
    .then((measured: unknown) => {
      if (!trayWin || trayWin.isDestroyed() || typeof measured !== 'number' || measured < 120) return;
      const bounds = trayWin.getBounds();
      if (bounds.height === measured) return;
      const wa = screen.getDisplayMatching(bounds).workArea;
      const clampedY = Math.max(
        wa.y + 8,
        Math.min(wa.y + wa.height - measured - 8, bounds.y + (bounds.height - measured)),
      );
      trayWin.setBounds({ x: bounds.x, y: clampedY, width: bounds.width, height: measured });
    })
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

  lastStructureKey = buildStructureKey(state);
  lastMetricsKey = buildMetricsKey(state);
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
      preload: path.resolve(__dirname, '../preload/tray.js'),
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
      height: auto;
      max-height: 460px;
      background: #070707;
      border: 1px solid rgba(255, 255, 255, 0.09);
      border-radius: 12px;
      padding: 10px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .header {
      height: 20px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .logo {
      height: 18px;
      width: auto;
      object-fit: contain;
    }
    .brand {
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.06em;
    }
    .actions,
    .metrics-row {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 8px;
    }
    .metric-box {
      height: 32px;
      border-radius: 8px;
      background: #1A1A1A;
      border: 1px solid rgba(255, 255, 255, 0.09);
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      font-size: 11px;
      font-weight: 500;
      color: rgba(255, 255, 255, 0.85);
      font-variant-numeric: tabular-nums;
    }
    .metric-box svg { width: 16px; height: 16px; flex-shrink: 0; }
    .icon-btn {
      height: 32px;
      border-radius: 8px;
      background: #1A1A1A;
      border: 1px solid rgba(255, 255, 255, 0.09);
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: background 140ms, border-color 140ms, transform 90ms;
    }
    .icon-btn:hover:not(:disabled) { background: #222222; border-color: rgba(255, 255, 255, 0.15); }
    .icon-btn:active:not(:disabled) { background: #222222; border-color: rgba(255, 255, 255, 0.15); transform: scale(0.96); }
    .icon-btn:disabled { opacity: 0.35; cursor: default; }
    .icon-btn svg { width: 18px; height: 18px; opacity: 0.82; transition: opacity 140ms; }
    .icon-btn:hover:not(:disabled) svg { opacity: 1; }
    .slots {
      background: #121212;
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 12px;
      padding: 4px 6px;
      display: flex;
      flex-direction: column;
      gap: 2px;
      overflow-y: auto;
    }
    .slot-row {
      height: 32px;
      border-radius: 8px;
      border: 1px solid transparent;
      padding: 0 4px 0 7px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      transition: background 140ms, border-color 140ms;
    }
    .slot-row:hover { background: rgba(255, 255, 255, 0.02); border-color: rgba(255, 255, 255, 0.08); }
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
      justify-content: center;
      gap: 7px;
      cursor: pointer;
      text-align: center;
    }
    .slot-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .slot-stopped { font-size: 10px; color: rgba(255, 255, 255, 0.35); flex-shrink: 0; }
    .dot { width: 7px; height: 7px; border-radius: 9999px; flex-shrink: 0; }
    .dot-on { background: #34d399; }
    .dot-off { background: rgba(255, 255, 255, 0.25); }
    .quit-btn {
      width: 100%;
      height: 32px;
      border-radius: 8px;
      background: #1A1A1A;
      border: 1px solid rgba(255, 255, 255, 0.09);
      color: #fb7185;
      font-size: 11px;
      font-weight: 500;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      cursor: pointer;
      flex-shrink: 0;
      transition: background 140ms, border-color 140ms, transform 90ms;
    }
    .quit-btn:hover { background: rgba(244, 63, 94, 0.10); border-color: rgba(244, 63, 94, 0.28); }
    .quit-btn:active { background: rgba(244, 63, 94, 0.16); transform: scale(0.98); }
    .quit-btn svg { width: 18px; height: 18px; }
    .confirm-overlay {
      position: fixed;
      inset: 0;
      background: rgba(7, 7, 7, 0.8);
      backdrop-filter: blur(4px);
      border-radius: 12px;
      display: none;
      align-items: center;
      justify-content: center;
      padding: 14px;
      z-index: 20;
    }
    .confirm-overlay.open { display: flex; }
    .confirm-card {
      width: 100%;
      background: #121212;
      border: 1px solid rgba(255, 255, 255, 0.09);
      border-radius: 12px;
      padding: 16px 14px 14px;
      display: flex;
      flex-direction: column;
      gap: 14px;
      text-align: center;
    }
    .confirm-title {
      font-size: 13px;
      font-weight: 600;
      color: #fff;
      text-align: center;
    }
    .confirm-actions {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
    }
    .confirm-cancel,
    .confirm-ok {
      height: 30px;
      border-radius: 8px;
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
      transition: background 120ms, border-color 120ms, transform 100ms;
    }
    .confirm-cancel {
      background: #1A1A1A;
      border: 1px solid rgba(255, 255, 255, 0.09);
      color: rgba(255, 255, 255, 0.85);
    }
    .confirm-cancel:hover { background: #222222; border-color: rgba(255, 255, 255, 0.15); }
    .confirm-ok {
      background: rgba(244, 63, 94, 0.16);
      border: 1px solid rgba(244, 63, 94, 0.35);
      color: #fb7185;
    }
    .confirm-ok:hover { background: rgba(244, 63, 94, 0.24); border-color: rgba(244, 63, 94, 0.55); }
    .confirm-cancel:active, .confirm-ok:active { transform: scale(0.97); }
    ::-webkit-scrollbar { width: 6px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb {
      background-color: rgba(255, 255, 255, 0.16);
      border-radius: 9999px;
      border: 1.5px solid transparent;
      background-clip: padding-box;
    }
    ::-webkit-scrollbar-thumb:hover { background-color: rgba(255, 255, 255, 0.3); }
  </style>
</head>
<body>
  <div id="panel" class="panel">${renderInnerHtml(state, logoDataUrl)}</div>
  <div id="confirmOverlay" class="confirm-overlay">
    <div class="confirm-card">
      <div class="confirm-title">Encerrar o Midgard?</div>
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
    syncTrayPopupHeight(popup);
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
      lastStructureKey = '';
      lastMetricsKey = '';
      lastRenderedSlotCount = -1;
    }
  });

  void popup.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {});
}
