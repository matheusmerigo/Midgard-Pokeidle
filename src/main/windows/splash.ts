import fs from 'node:fs';
import { BrowserWindow, type NativeImage } from 'electron';

export type SplashStage = 25 | 50 | 75 | 100;

// [Splash Window]
export interface SplashController {
  waitReady: () => Promise<void>;
  setStage: (stage: SplashStage) => void;
  close: () => void;
}

function readAsDataUrl(filePath: string): string {
  try {
    const buf = fs.readFileSync(filePath);
    return `data:image/png;base64,${buf.toString('base64')}`;
  } catch {
    return '';
  }
}

export function createSplashWindow(
  icon: NativeImage,
  stagePaths: Record<SplashStage, string>,
): SplashController {
  const s25 = readAsDataUrl(stagePaths[25]);
  const s50 = readAsDataUrl(stagePaths[50]);
  const s75 = readAsDataUrl(stagePaths[75]);
  const s100 = readAsDataUrl(stagePaths[100]);

  const splash = new BrowserWindow({
    width: 480,
    height: 270,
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
    center: true,
    show: false,
    backgroundColor: '#00000000',
    icon,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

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
      overflow: hidden;
      user-select: none;
      position: relative;
    }
    .frame {
      position: fixed;
      inset: 0;
      border-radius: 6px;
      border: 1px solid rgba(255, 255, 255, 0.08);
      background: #0A0A0A;
      overflow: hidden;
    }
    .stage {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: cover;
      opacity: 0;
      pointer-events: none;
    }
    .stage.active {
      opacity: 1;
    }
  </style>
</head>
<body>
  <div class="frame">
    ${s25 ? `<img id="s25" class="stage active" src="${s25}" alt="" />` : ''}
    ${s50 ? `<img id="s50" class="stage" src="${s50}" alt="" />` : ''}
    ${s75 ? `<img id="s75" class="stage" src="${s75}" alt="" />` : ''}
    ${s100 ? `<img id="s100" class="stage" src="${s100}" alt="" />` : ''}
  </div>
</body>
</html>`;

  let ready = false;
  let pendingStage: SplashStage | null = null;
  let resolveShown: (() => void) | null = null;
  const shownPromise = new Promise<void>((resolve) => {
    resolveShown = resolve;
    setTimeout(resolve, 1500);
  });
  const applyStage = (stage: SplashStage) => {
    if (splash.isDestroyed() || splash.webContents.isDestroyed()) return;
    const js = `
      (() => {
        for (const s of [25, 50, 75, 100]) {
          const el = document.getElementById('s' + s);
          if (el) el.classList.toggle('active', s <= ${stage});
        }
      })();
    `;
    void splash.webContents.executeJavaScript(js, true).catch(() => {});
  };

  splash.webContents.once('did-finish-load', () => {
    ready = true;
    if (pendingStage !== null) {
      const next = pendingStage;
      pendingStage = null;
      applyStage(next);
    }
  });
  splash.once('ready-to-show', () => {
    if (!splash.isDestroyed()) splash.show();
    resolveShown?.();
    resolveShown = null;
  });
  void splash.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {
    resolveShown?.();
    resolveShown = null;
  });

  return {
    waitReady: () => shownPromise,
    setStage: (stage: SplashStage) => {
      if (!ready) {
        pendingStage = stage;
        return;
      }
      applyStage(stage);
    },
    close: () => {
      if (!splash.isDestroyed()) splash.destroy();
    },
  };
}
