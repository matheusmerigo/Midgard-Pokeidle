import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';

const mock = `
  import { EventEmitter } from 'node:events';
  export const net = {}, utilityProcess = {};
  export class BrowserWindow extends EventEmitter {
    constructor() {
      super();
      BrowserWindow.last = this;
    }
    webContents = {
      setWindowOpenHandler() {}, setAudioMuted() {}, isDestroyed: () => this.destroyed,
      executeJavaScript: async (js) => { this.script = js; return new Promise(() => {}); }
    };
    showInactive() { this.shown = true; }
    destroy() { this.destroyed = true; }
    isDestroyed() { return this.destroyed; }
    async loadFile(path) { this.file = path; }
    async loadURL() {}
  }
`;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'electron')
      return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(mock)}` };
    return next(specifier, context);
  },
});

const { BrowserWindow } = await import('electron');
const { searchChromeWebStore } = await import('../src/main/extensions/extensions');
const { createSplashWindow } = await import('../src/main/windows/splash');

test('Splash loads packaged artwork locally and ignores late ready events after closing', () => {
  const path = 'assets/splash.html';
  const html = fs.readFileSync(path, 'utf8');
  for (const stage of [25, 50, 75, 100]) {
    const file = `splash-${stage}.png`;
    assert.ok(html.includes(file) && fs.existsSync(`assets/${file}`));
  }
  const splash = createSplashWindow({}, path);
  const win = BrowserWindow.last;
  assert.equal(win.file, path);
  splash.setStage(75);
  assert.match(win.script, /s75/);
  splash.close();
  win.emit('ready-to-show');
  assert.equal(win.destroyed, true);
  assert.ok(!win.shown);
});

test('Web Store search releases its window if navigation never completes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(BrowserWindow.prototype, 'loadURL', () => new Promise(() => {}));
  const result = assert.rejects(searchChromeWebStore('test'), /Tempo limite/);
  t.mock.timers.tick(10_000);
  await result;
  assert.equal(BrowserWindow.last.destroyed, true);
  assert.equal(BrowserWindow.last.script, undefined);
});

test('Web Store search releases its window if the renderer stalls during scanning', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const result = assert.rejects(searchChromeWebStore('test'), /Tempo limite/);
  await nextTurn();
  assert.ok(BrowserWindow.last.script);
  t.mock.timers.tick(7_000);
  await result;
  assert.equal(BrowserWindow.last.destroyed, true);
});
