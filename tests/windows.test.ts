import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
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

const { BrowserWindow, net, utilityProcess } = await import('electron');
const { compareExtensionVersions, managedWebStoreId, searchChromeWebStore, updateChromeWebStoreExtension } =
  await import('../src/main/extensions/extensions');
const { createSplashWindow } = await import('../src/main/windows/splash');
globalThis.__dirname = import.meta.dirname;

test('Web Store update selects only managed folders and compares numeric versions', () => {
  const root = 'C:\\Midgard\\extensions';
  const id = 'mhnplloljgchpfpcpbhmcokmnefodjnh';
  assert.equal(managedWebStoreId(`${root}\\${id}`, root), id);
  assert.equal(managedWebStoreId(`${root}\\${id}-v1.0.36`, root), null);
  assert.equal(managedWebStoreId(`C:\\Other\\${id}`, root), null);
  assert.equal(managedWebStoreId(`${root}\\${id}-v1.0.36\\nested`, root), null);
  assert.ok(compareExtensionVersions('1.0.36', '1.0.33') > 0);
  assert.ok(compareExtensionVersions('1.0.9', '1.0.10') < 0);
  assert.equal(compareExtensionVersions('1.0', '1.0.0'), 0);
  assert.throws(() => compareExtensionVersions('1.0-beta', '1.0'));
});

test('Web Store update restores the old version if the new one fails to load', async (t) => {
  const tempRoot = path.join(process.cwd(), '.ai-temp', 'root');
  fs.mkdirSync(tempRoot, { recursive: true });
  const root = fs.mkdtempSync(path.join(tempRoot, 'extension-update-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = 'mhnplloljgchpfpcpbhmcokmnefodjnh';
  const target = path.join(root, id);
  fs.mkdirSync(target);
  const manifest = (version: string) => JSON.stringify({ name: 'Test', manifest_version: 3, version });
  fs.writeFileSync(path.join(target, 'manifest.json'), manifest('1.0.33'));

  Object.assign(net, { fetch: async () => new Response(new Uint8Array([1, 2, 3])) });
  Object.assign(utilityProcess, {
    fork: () => {
      const child = new EventEmitter() as EventEmitter & {
        kill: () => void;
        postMessage: (request: { stageDir: string }) => void;
      };
      child.kill = () => {};
      child.postMessage = ({ stageDir }) => {
        fs.mkdirSync(stageDir);
        fs.writeFileSync(path.join(stageDir, 'manifest.json'), manifest('1.0.36'));
        process.nextTick(() => child.emit('message', { ok: true }));
      };
      return child;
    },
  });
  t.after(() => {
    Reflect.deleteProperty(net, 'fetch');
    Reflect.deleteProperty(utilityProcess, 'fork');
  });

  let loadCount = 0;
  await assert.rejects(
    updateChromeWebStoreExtension(target, root, {
      unload: async () => {},
      load: async () => {
        if (++loadCount === 1) throw new Error('load failed');
      },
    }),
    /load failed/,
  );
  assert.equal(JSON.parse(fs.readFileSync(path.join(target, 'manifest.json'), 'utf8')).version, '1.0.33');
  assert.equal(fs.existsSync(path.join(root, `.backup-${id}`)), false);

  const result = await updateChromeWebStoreExtension(target, root, {
    unload: async () => {},
    load: async () => {},
  });
  assert.equal(result.updated, true);
  assert.equal(result.path, target);
  assert.equal(JSON.parse(fs.readFileSync(path.join(target, 'manifest.json'), 'utf8')).version, '1.0.36');
});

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
