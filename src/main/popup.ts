import { BrowserWindow } from 'electron';

export interface PopupOption {
  value: string;
  label: string;
  cols?: number;
  rows?: number;
}

export interface PopupRequest {
  x: number;
  y: number;
  minWidth: number;
  centered?: boolean;
  visualGrid?: boolean;
  value: string;
  options: PopupOption[];
}

let cachedPopup: BrowserWindow | null = null;
let cachedReady = false;
let activeFinish: ((val: string | null) => void) | null = null;

const BASE_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>menu</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 100%; height: 100%;
    background: #141414;
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    overflow: hidden;
    user-select: none;
  }
  .menu {
    width: 100%;
    height: 100%;
    background: #141414;
    border: 1px solid rgba(255,255,255,0.08);
    border-radius: 6px;
    padding: 4px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .item {
    width: 100%;
    height: 26px;
    padding: 0 8px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: rgba(255,255,255,0.7);
    font-size: 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    cursor: pointer;
    text-align: left;
    outline: none;
  }
  .item:hover { background: #1c1c1c; color: #fff; }
  .item.active { background: #242424; color: #fff; font-weight: 500; }
  .label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .grid-menu {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 4px;
    padding: 6px;
  }
  .g-card {
    height: 36px;
    padding: 6px;
    border: 1px solid rgba(255,255,255,0.06);
    border-radius: 6px;
    background: #1a1a1a;
    color: rgba(255,255,255,0.65);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    outline: none;
  }
  .g-card:hover { background: #222; color: #fff; border-color: rgba(255,255,255,0.14); }
  .g-card.active { background: #242424; color: #fff; border-color: rgba(255,255,255,0.28); }
  .g-preview {
    width: 38px;
    height: 22px;
    display: grid;
    gap: 2px;
  }
  .g-cell {
    background: rgba(255,255,255,0.22);
    border-radius: 1.5px;
  }
  .g-card.active .g-cell { background: rgba(255,255,255,0.75); }
  .g-label { font-size: 10px; line-height: 1; font-weight: 500; }
</style>
</head>
<body>
  <div id="menu" class="menu"></div>
  <script>
    window.renderItems = function(options, activeVal, visualGrid) {
      const menu = document.getElementById('menu');
      menu.innerHTML = '';
      menu.className = visualGrid ? 'menu grid-menu' : 'menu';
      for (const opt of options) {
        const btn = document.createElement('button');
        if (visualGrid) {
          btn.className = 'g-card' + (opt.value === activeVal ? ' active' : '');
          btn.title = opt.label;
          const preview = document.createElement('div');
          preview.className = 'g-preview';
          const cols = opt.cols || 2;
          const rows = opt.rows || 2;
          preview.style.gridTemplateColumns = 'repeat(' + cols + ', 1fr)';
          preview.style.gridTemplateRows = 'repeat(' + rows + ', 1fr)';
          for (let i = 0; i < cols * rows; i++) {
            const cell = document.createElement('div');
            cell.className = 'g-cell';
            preview.appendChild(cell);
          }
          btn.appendChild(preview);
        } else {
          btn.className = 'item' + (opt.value === activeVal ? ' active' : '');
          const lbl = document.createElement('span');
          lbl.className = 'label';
          lbl.textContent = opt.label;
          btn.appendChild(lbl);
          if (opt.value === activeVal) {
            btn.insertAdjacentHTML(
              'beforeend',
              '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="rgba(255,255,255,0.55)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8.5 6.5 11.5 12.5 4.5"/></svg>'
            );
          }
        }
        btn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          document.title = 'pick:' + encodeURIComponent(opt.value) + ':' + Date.now();
        });
        menu.appendChild(btn);
      }
    };
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') document.title = 'cancel:' + Date.now();
    });
  </script>
</body>
</html>`;

export function initPopup(parent: BrowserWindow): void {
  if (cachedPopup && !cachedPopup.isDestroyed()) return;
  cachedReady = false;

  const popup = new BrowserWindow({
    parent,
    width: 180,
    height: 120,
    frame: false,
    transparent: false,
    backgroundColor: '#141414',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    show: false,
    hasShadow: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  cachedPopup = popup;

  popup.webContents.on('did-finish-load', () => {
    cachedReady = true;
  });

  popup.webContents.on('page-title-updated', (_e, title) => {
    if (!activeFinish) return;
    if (title.startsWith('cancel:')) {
      activeFinish(null);
      return;
    }
    if (title.startsWith('pick:')) {
      const rest = title.slice(5);
      const sep = rest.lastIndexOf(':');
      const rawVal = sep > 0 ? rest.slice(0, sep) : rest;
      activeFinish(decodeURIComponent(rawVal));
    }
  });

  popup.on('blur', () => {
    activeFinish?.(null);
  });

  popup.on('closed', () => {
    cachedPopup = null;
    cachedReady = false;
    activeFinish?.(null);
  });

  void popup.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(BASE_HTML)}`);
}

export async function showPopupSelect(parent: BrowserWindow, req: PopupRequest): Promise<string | null> {
  if (activeFinish) activeFinish(null);
  if (!cachedPopup || cachedPopup.isDestroyed()) initPopup(parent);
  const popup = cachedPopup!;

  if (!cachedReady) {
    await new Promise<void>((r) => {
      if (cachedReady || popup.isDestroyed()) return r();
      popup.webContents.once('did-finish-load', () => r());
    });
  }
  if (popup.isDestroyed()) return null;

  const contentBounds = parent.getContentBounds();
  let width: number;
  let height: number;
  if (req.visualGrid) {
    const gridRows = Math.ceil(req.options.length / 2);
    width = 140;
    height = gridRows * 40 + 10;
  } else {
    const itemHeight = 28;
    const padding = 10;
    const maxChars = Math.max(4, ...req.options.map((o) => o.label.length));
    const autoWidth = Math.min(200, Math.max(72, maxChars * 7 + 38));
    width = Math.max(Math.round(req.minWidth), autoWidth);
    height = req.options.length * itemHeight + padding;
  }
  const rawX = req.centered ? req.x - width / 2 : req.x;
  const x = Math.round(contentBounds.x + rawX);
  const y = Math.round(contentBounds.y + req.y + 6);

  popup.setBounds({ x, y, width, height });

  await popup.webContents.executeJavaScript(
    `window.renderItems(${JSON.stringify(req.options)}, ${JSON.stringify(req.value)}, ${Boolean(req.visualGrid)});`,
  );

  if (popup.isDestroyed()) return null;
  popup.show();

  return new Promise((resolve) => {
    let settled = false;
    activeFinish = (val: string | null) => {
      if (settled) return;
      settled = true;
      activeFinish = null;
      if (!popup.isDestroyed()) popup.hide();
      resolve(val);
    };
  });
}
