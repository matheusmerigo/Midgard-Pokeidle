const assert = require('node:assert/strict');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { app, BrowserWindow, WebContentsView, ipcMain } = require('electron');
const { Slots } = require('../../src/main/runtime/slots.ts');
const { observeWorkspaceBounds } = require('../../src/main/windows/workspaceLayout.ts');
const { GRID_PRESETS } = require('../../src/shared/grid.ts');

function measure() {
  return [...document.querySelectorAll('[data-slot-stage]')].map((el) => {
    const b = el.getBoundingClientRect();
    const header = el.previousElementSibling;
    const buttons = [...header.querySelectorAll('button')];
    const clipped = buttons.some((button) => {
      const box = button.getBoundingClientRect();
      return (
        box.width < 14 || box.left < b.left - 0.1 || box.right > b.right + 0.1 || box.bottom > b.top + 0.1
      );
    });
    return {
      id: el.dataset.slotStage,
      edges: [b.left, b.top, b.right, b.bottom].map(Math.round),
      clipped,
      height: b.height,
      title: header.querySelector('span.font-medium').getBoundingClientRect().width,
    };
  });
}

async function check() {
  const accounts = Array.from({ length: 10 }, (_, i) => ({
    id: `s${i}`,
    name: `Conta ${i}`,
    ecoMode: 'normal',
    running: true,
    zoomFactor: 1,
    focusZoomFactor: 1.2,
  }));
  const state = {
    slots: accounts.slice(0, 4),
    groups: [],
    runtime: Object.fromEntries(
      accounts.map((a) => [a.id, { warming: false, cpuPercent: 1, memoryMB: 100 }]),
    ),
    ui: { activePage: 'workspace', viewMode: 'grid', gridPreset: '2x2', activeSlotId: 's0' },
    settings: {},
    streamStatus: {},
    totalCpu: 1,
    totalMemoryMB: 100,
  };
  const win = new BrowserWindow({
    show: false,
    skipTaskbar: true,
    opacity: 0.01,
    width: 960,
    height: 600,
    frame: false,
    webPreferences: { preload: path.resolve('tests/layout/preload.cjs') },
  });
  const wc = win.webContents;
  observeWorkspaceBounds(win);
  win.showInactive();
  const slots = new Slots({
    win,
    getViewMode: () => state.ui.viewMode,
    getSlot: (id) => accounts.find((a) => a.id === id),
    isMuted: () => true,
  });
  const views = new Map();
  for (const account of accounts) {
    const view = new WebContentsView({ webPreferences: { partition: `layout-${account.id}` } });
    view.setVisible(false);
    win.contentView.addChildView(view);
    views.set(account.id, view);
    slots.runtimes.set(account.id, {
      view,
      visible: false,
      warming: false,
      boundsChangedAt: 0,
      zoomChangedAt: 0,
      layoutGeneration: 0,
      ecoCssGen: 0,
    });
  }
  function change(patch) {
    Object.assign(state.ui, patch);
    wc.send('state', state);
  }
  ipcMain.handle('snapshot', () => state);
  ipcMain.on('layout', (_, rects, scale) => slots.setLayout(rects, scale));
  ipcMain.on('ui', (_, patch) => change(patch));
  win.on('maximize', () => wc.send('max', true));
  win.on('unmaximize', () => wc.send('max', false));
  await wc.loadFile(path.resolve('dist/index.html'));
  const run = (code) => wc.executeJavaScript(code);
  const dpr = await run('devicePixelRatio');
  console.log(`Checking display scale ${dpr}`);
  let checked = 0;
  async function verify(count, first = 's0') {
    let error;
    for (let i = 0; i < 40; i++) {
      await wait(50);
      const cards = await run(`(${measure.toString()})()`);
      try {
        const [w, h] = win.getContentSize();
        const [width, height] = await run('[innerWidth,innerHeight]');
        assert.ok(
          Math.abs(w - width) <= 1 && Math.abs(h - height) <= 1,
          JSON.stringify({ w, h, width, height }),
        );
        assert.equal(cards.length, count);
        assert.equal(cards[0].id, first);
        for (const card of cards) {
          const view = views.get(card.id);
          const r = view.getBounds();
          assert.deepEqual([r.x, r.y, r.x + r.width, r.y + r.height], card.edges);
          assert.ok(
            view.getVisible() && !card.clipped && card.title > 0 && card.height >= 60,
            JSON.stringify(card),
          );
        }
        assert.equal([...views.values()].filter((v) => v.getVisible()).length, count);
        checked += count;
        return;
      } catch (e) {
        error = e;
      }
    }
    throw error;
  }
  await verify(4);
  win.setBounds({ x: 0, y: 0, width: 960, height: 600 });
  await wait(250);
  await verify(4);
  if (process.platform === 'win32') {
    win.maximize();
    await wait(350);
    assert.ok(win.isMaximized());
    await verify(4);
    win.unmaximize();
    await wait(350);
    assert.ok(!win.isMaximized());
    await verify(4);
  }
  for (const preset of GRID_PRESETS) {
    state.slots = preset.value === 'auto' ? accounts : accounts.slice(0, 4);
    change({ gridPreset: preset.value, viewMode: 'grid' });
    await wait(80);
    await verify(state.slots.length);
    change({ viewMode: 'focus', activeSlotId: 's2' });
    await verify(1, 's2');
    change({ viewMode: 'grid', activeSlotId: 's0' });
    await verify(state.slots.length);
  }
  state.slots = accounts;
  change({ gridPreset: '1x4' });
  await verify(4);
  for (const [count, first] of [
    [4, 's4'],
    [2, 's8'],
  ]) {
    await run("document.querySelector('main nav button:last-child').click()");
    await verify(count, first);
  }
  win.setBounds({ x: 0, y: 0, width: 1281, height: 721 });
  await wait(300);
  await verify(2, 's8');
  for (const view of views.values()) {
    win.contentView.removeChildView(view);
    view.webContents.close();
  }
  win.destroy();
  console.log(`Scale ${dpr}: ${checked} native rectangles verified`);
}

// The test window is intentionally almost transparent and may sit behind other apps.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app
  .whenReady()
  .then(check)
  .then(() => app.exit(0))
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
