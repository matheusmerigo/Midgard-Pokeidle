import { BrowserWindow, type NativeImage } from 'electron';

type SplashStage = 50 | 75 | 100;

export function createSplashWindow(icon: NativeImage, htmlPath: string) {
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

  const close = () => {
    if (!splash.isDestroyed()) splash.destroy();
  };

  splash.once('ready-to-show', () => {
    if (!splash.isDestroyed()) splash.showInactive();
  });
  void splash.loadFile(htmlPath).catch(close);

  return {
    close,
    setStage(stage: SplashStage) {
      if (splash.isDestroyed() || splash.webContents.isDestroyed()) return;
      void splash.webContents
        .executeJavaScript(`document.getElementById('s${stage}').hidden = false`)
        .catch(() => {});
    },
  };
}
