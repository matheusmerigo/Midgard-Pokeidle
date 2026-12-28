import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { allowedPopup, streamOrigin } from '../src/main/runtime/origins';

const electronMock = `
  import { EventEmitter } from 'node:events';
  export const session = {};
  export const nativeImage = {}, net = {}, powerMonitor = {};
  export const screen = { getDisplayMatching: () => ({ scaleFactor: 1 }) };
  export class BrowserWindow {}
  export class BaseWindow {}
  let id = 0;
  export class WebContentsView {
    constructor(options) { this.options = options; }
    webContents = Object.assign(new EventEmitter(), {
      id: ++id, mainFrame: { url: 'https://kick.com/demo' },
      setBackgroundThrottling() {}, setAudioMuted() {}, setWindowOpenHandler(handler) { this.popupHandler = handler; },
      async loadURL(url) { this.loadedUrl = url; }, isDestroyed: () => false, stop() {}, close() {},
    });
    setBackgroundColor() {}
    setBorderRadius() {}
  }
`;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'electron')
      return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(electronMock)}` };
    return next(specifier, context);
  },
});
globalThis.__dirname = import.meta.dirname;
const { StreamManager } = await import('../src/main/runtime/streams');
const { Slots } = await import('../src/main/runtime/slots');
const { session } = await import('electron');

function createSlots() {
  return new Slots({
    win: { isVisible: () => true, isMinimized: () => false, getBounds: () => ({}) },
    getSlot: (id) => ({ id, zoomFactor: 1 }),
    getViewMode: () => 'grid',
  });
}

test('Stopping a login-only slot closes just its own connection view', () => {
  const slots = createSlots();
  slots.prepareSession = () => {};
  const streams = slots.streams;
  streams.getOrCreateLoginView('a', 'google');
  streams.getOrCreateLoginView('b', 'google');
  slots.stop('a');
  assert.deepEqual([...streams.loginViews.keys()], ['b:login:google']);
  streams.closeAll();
});

const ecoBounds = { x: 0, y: 0, width: 320, height: 240 };
function ecoImage(color = 180) {
  return {
    isEmpty: () => false,
    getSize: () => ecoBounds,
    resize: () => ({ toBitmap: () => Buffer.from([color, color, color, 255]) }),
    toPNG: () => Buffer.from([color]),
  };
}

function ecoHost(t, paused = false) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 10000 });
  const slots = createSlots();
  slots.applyEco = () => {};
  slots.getSlot = (id) => ({ id, zoomFactor: 1, ecoMode: 'eco' });
  const capture = t.mock.fn(async () => ecoImage());
  const view = {
    webContents: { capturePage: capture, invalidate() {}, getZoomFactor: () => 1, isDestroyed: () => false },
    getBounds: () => ecoBounds,
    setBounds() {},
    setVisible(value) {
      this.shown = value;
    },
    shown: !paused,
  };
  slots.runtimes.set('a', {
    view,
    visible: !paused,
    visibleSince: 0,
    zoomChangedAt: 0,
    boundsChangedAt: 0,
    boundsKey: '0,0,320,240',
    layoutGeneration: 0,
    snapW: 320,
    snapH: 240,
  });
  slots.rects.set('a', { id: 'a', ...ecoBounds, ecoPaused: paused });
  return { slots, view, capture };
}

test('Eco keeps the live view until a snapshot exists, then hides it when leaving the grid', async (t) => {
  const { slots, view, capture } = ecoHost(t);
  const late = Promise.withResolvers();
  capture.mock.mockImplementation(() => late.promise);
  slots.setLayout([{ id: 'a', ...ecoBounds, ecoPaused: true }]);
  assert.equal(capture.mock.callCount(), 1);
  assert.equal(view.shown, true);
  slots.setLayout([]);
  assert.equal(view.shown, false);
  slots.setLayout([{ id: 'a', ...ecoBounds, ecoPaused: false }]);
  late.resolve(ecoImage());
  await nextTurn();
  assert.equal(view.shown, true);
  assert.equal(slots.snapshots.size, 0);
});

test('Focus zoom follows bounds even for an already visible view and DPI invalidates previews', (t) => {
  const { slots, view } = ecoHost(t);
  const events: string[] = [];
  let zoom = 1;
  view.setBounds = () => events.push('bounds');
  view.webContents.getZoomFactor = () => zoom;
  view.webContents.setZoomFactor = (v) => {
    zoom = v;
    events.push('zoom');
  };
  slots.getSlot = () => ({ zoomFactor: 1, focusZoomFactor: 1.5, ecoMode: 'eco' });
  slots.getViewMode = () => 'focus';
  const rect = { id: 'a', ...ecoBounds, width: 720, ecoPaused: false };
  slots.setLayout([rect], 1);
  assert.equal(zoom, 1.5);
  assert.deepEqual(events, ['bounds', 'zoom']);
  slots.setLayout([rect], 1);
  assert.equal(events.length, 2);
  slots.runtimes.get('a').snapW = 720;
  slots.setLayout([rect], 1.25);
  assert.equal(slots.runtimes.get('a').snapW, 0);
  assert.deepEqual(events, ['bounds', 'zoom', 'bounds']);
});

test('Eco prepares a single backup frame even if the minimize capture stalls', async (t) => {
  const { slots, capture } = ecoHost(t);
  const rt = slots.runtimes.get('a');
  slots.scheduleFirstPreview('a', rt);
  slots.scheduleFirstPreview('a', rt);
  t.mock.timers.tick(450);
  await nextTurn();
  const backup = slots.snapshots.get('a');
  assert.ok(backup);
  assert.equal(capture.mock.callCount(), 1);
  capture.mock.mockImplementation(() => new Promise(() => {}));
  slots.setHostVisible(false);
  t.mock.timers.tick(60000);
  await nextTurn();
  assert.equal(capture.mock.callCount(), 2);
  assert.equal(slots.snapshots.get('a'), backup);
});

test('Eco minimizes once, keeps the saved frame and reveals the live view after a valid frame', async (t) => {
  const { slots, view, capture } = ecoHost(t);
  slots.prepareHostHide();
  slots.setHostVisible(false);
  await nextTurn();
  assert.equal(capture.mock.callCount(), 1);
  assert.equal(view.shown, false);
  assert.ok(slots.snapshots.has('a'));
  const ready = Promise.withResolvers();
  capture.mock.mockImplementationOnce(async () => ecoImage(0));
  capture.mock.mockImplementation(() => ready.promise);
  slots.setHostVisible(true);
  await nextTurn();
  assert.equal(view.shown, false);
  ready.resolve(ecoImage());
  await nextTurn();
  assert.equal(view.shown, true);
});

test('Eco ignores blank captures and stale restore work after another minimize', async (t) => {
  const { slots, view, capture } = ecoHost(t);
  slots.snapshots.set('a', 'last');
  capture.mock.mockImplementation(async () => ecoImage(10));
  slots.setHostVisible(false);
  await nextTurn();
  assert.equal(slots.snapshots.get('a'), 'last');
  const late = Promise.withResolvers();
  capture.mock.mockImplementation(() => late.promise);
  slots.setHostVisible(true);
  slots.setHostVisible(false);
  late.resolve(ecoImage());
  await nextTurn();
  assert.equal(view.shown, false);
  assert.equal(slots.snapshots.get('a'), 'last');
});

test('Paused Eco tiles stay frozen while minimized and refresh on restore without exposing the view', async (t) => {
  const { slots, view, capture } = ecoHost(t, true);
  slots.snapshots.set('a', 'last');
  slots.syncEcoTimer();
  slots.setHostVisible(false);
  t.mock.timers.tick(60000);
  assert.equal(capture.mock.callCount(), 0);
  slots.setHostVisible(true);
  t.mock.timers.tick(300);
  await nextTurn();
  assert.equal(capture.mock.callCount(), 1);
  assert.notEqual(slots.snapshots.get('a'), 'last');
  assert.equal(view.shown, false);
});

test('A stalled Eco frame or capture cannot block the next slot or publish a late image', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const slots = createSlots();
  slots.applyEco = () => {};
  const late = Promise.withResolvers();
  const bounds = { x: 0, y: 0, width: 320, height: 240 };
  const image = ecoImage();
  for (const id of ['frames', 'capture', 'ok']) {
    const wc = {
      getZoomFactor: () => 1,
      isDestroyed: () => false,
      setBackgroundThrottling() {},
      executeJavaScript: () => (id === 'frames' ? new Promise(() => {}) : Promise.resolve(true)),
      capturePage: () => (id === 'capture' ? late.promise : Promise.resolve(image)),
    };
    const view = { webContents: wc, getBounds: () => bounds, setBounds() {}, setVisible() {} };
    slots.runtimes.set(id, { view, layoutGeneration: 0, zoomChangedAt: 0, boundsChangedAt: 0 });
    slots.rects.set(id, { id, ...bounds, ecoPaused: true });
  }
  const pending = slots.refreshEcoSnapshots();
  for (const ms of [250, 750, 250, 2000, 250]) {
    t.mock.timers.tick(ms);
    await nextTurn();
  }
  await pending;
  late.resolve(image);
  await nextTurn();
  assert.deepEqual([...slots.snapshots.keys()], ['ok']);
  assert.equal(slots.capturingEco, false);
});

function setup(t, ids = ['a']) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1000000 });
  const cookies = Object.assign(new EventEmitter(), { get: async () => [] });
  session.fromPartition = () => ({ cookies });
  const slots = new Map(
    ids.map((id) => [
      id,
      {
        id,
        name: id,
        streams: [{ id: 's', platform: 'kick', enabled: true, url: 'https://kick.com/demo' }],
      },
    ]),
  );
  const manager = new StreamManager({
    getSettings: () => ({ kickChannels: ['demo'], twitchChannels: [] }),
    getSlot: (id) => slots.get(id),
    getRunningIds: () => slots.keys(),
    isSlotRunning: (id) => slots.has(id),
    hostWin: { isDestroyed: () => false },
    partitionOf: (id) => id,
    preparePartition() {},
    onChange() {},
  });
  manager.attachToHiddenHost = () => {};
  t.after(() => manager.closeAll());
  return { manager, cookies, slots };
}

test('Avatar requests follow visible account demand, share live probes and expire', async (t) => {
  const { manager, slots } = setup(t, ['a', 'b']);
  slots.get('b').streams[0].url = 'https://kick.com/other';
  const calls = t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    json: async () => ({ livestream: {}, user: { profile_pic: 'https://cdn.example/avatar.jpg' } }),
  }));
  const status = () => manager.getStatusSnapshot([...slots.values()]);
  status();
  manager.setConnectionsContext(true, 'a');
  slots.get('a').streams[0].enabled = false;
  status();
  await nextTurn();
  assert.equal(calls.mock.callCount(), 0);
  slots.get('a').streams[0].enabled = true;
  status();
  status();
  assert.equal(await manager.isChannelLive('kick', 'https://kick.com/demo'), 'live');
  await nextTurn();
  assert.equal(calls.mock.callCount(), 1);
  assert.equal(status().a.items[0].avatarUrl, 'https://cdn.example/avatar.jpg');
  assert.equal(status().b.items[0].avatarUrl, undefined);
  manager.setConnectionsContext(false);
  t.mock.timers.tick(6 * 60 * 60_000);
  status();
  await nextTurn();
  assert.equal(calls.mock.callCount(), 1);
  manager.setConnectionsContext(true);
  assert.equal(status().a.items[0].avatarUrl, 'https://cdn.example/avatar.jpg');
  await nextTurn();
  assert.equal(calls.mock.callCount(), 2);
});

test('A stalled auth lookup preserves known cookies and releases the next refresh', async (t) => {
  const { manager, cookies } = setup(t);
  cookies.get = async ({ url }) => (url.includes('google') ? [{ name: 'SID', value: 'yes' }] : []);
  await manager.refreshAuth('a');
  cookies.get = () => new Promise(() => {});
  const pending = manager.refreshAuth('a');
  t.mock.timers.tick(3000);
  assert.equal((await pending).googleSessionDetected, true);
  assert.equal(manager.authInflight.size, 0);
  cookies.get = async ({ url }) => (url.includes('kick') ? [{ name: 'session_token', value: 'yes' }] : []);
  manager.resolveKickUser = () => new Promise(() => {});
  const lookup = manager.refreshAuth('a');
  await nextTurn();
  t.mock.timers.tick(6500);
  assert.equal((await lookup).kick, true);
  assert.equal(manager.authInflight.size, 0);
  manager.resolveKickUser = async () => 'current';
  assert.equal((await manager.refreshAuth('a')).kickUser, 'current');
});

test('Hub restore removes hidden CSS even if insertion finished after a rapid restore', async (t) => {
  const { manager } = setup(t);
  manager.syncAll();
  await nextTurn();
  const entry = manager.views.get('a:s');
  const wc = entry.view.webContents;
  manager.hubWin = { isVisible: () => true, isMinimized: () => false, isDestroyed: () => false };
  manager.activeHubKey = 'a:s';
  const removed = [];
  wc.insertCSS = async () => 'hidden';
  wc.removeInsertedCSS = async (key) => removed.push(key);
  manager.setConnectionsContext(true, 'a');
  manager.setConnectionsContext(false);
  await nextTurn();
  assert.equal(entry.hiddenCssKey, 'hidden');
  manager.setConnectionsContext(true);
  assert.equal(entry.hiddenCssKey, null);
  manager.setConnectionsContext(false);
  manager.setConnectionsContext(true);
  await nextTurn();
  assert.deepEqual(removed, ['hidden', 'hidden']);
  assert.equal(entry.hiddenCssKey, null);
});

test('Duplicate channel URLs and automatic selection share one player per account and platform', async (t) => {
  const { manager, slots } = setup(t, ['a', 'b']);
  const account = slots.get('a');
  account.streams.unshift({ id: 'auto', platform: 'kick', url: '', enabled: true });
  account.streams.push(
    { id: 'dup', platform: 'kick', url: 'https://www.kick.com/DeMo/?ref=home', enabled: true },
    { id: 'twitch', platform: 'twitch', url: 'https://www.twitch.tv/demo', enabled: true },
  );
  manager.isChannelLive = async () => 'live';
  manager.syncAll();
  manager.syncAll();
  await nextTurn();
  t.mock.timers.tick(5000);
  t.mock.timers.tick(5000);
  await nextTurn();
  assert.deepEqual([...manager.views.keys()].sort(), ['a:s', 'a:twitch', 'b:s']);
  assert.equal(
    manager.getStatusSnapshot([account]).a.items.every((item) => item.hasView),
    true,
  );
  assert.equal(manager.playerKey('a', 'auto'), 'a:s');
  assert.equal(manager.playerKey('a', 'dup'), 'a:s');
  const wc = manager.views.get('a:s').view.webContents;
  wc.reload = t.mock.fn();
  manager.controlHubView('a', { kind: 'stream', streamId: 'dup' }, 'reload');
  assert.equal(wc.reload.mock.callCount(), 1);
  manager.closeSlot('a');
  assert.equal(manager.sharedPlayers.size, 0);
  assert.deepEqual([...manager.views.keys()], ['b:s']);
});

test('A duplicate takes over when its owner is disabled', async (t) => {
  const { manager, slots } = setup(t);
  const account = slots.get('a');
  account.streams.push({ id: 'dup', platform: 'kick', url: 'https://kick.com/DEMO', enabled: true });
  manager.syncAll();
  await nextTurn();
  assert.deepEqual([...manager.views.keys()], ['a:s']);
  account.streams[0].enabled = false;
  manager.syncAll();
  await nextTurn();
  t.mock.timers.tick(5000);
  assert.deepEqual([...manager.views.keys()], ['a:dup']);
  assert.equal(manager.sharedPlayers.size, 0);
});

test('Kick player changes reuse the same view, partition and canonical channel for aliases', async (t) => {
  const { manager, slots } = setup(t);
  const account = slots.get('a');
  const direct = account.streams[0];
  direct.url = 'https://www.kick.com/Demo/?ref=user';
  account.streams.push({ id: 'auto', enabled: true, platform: 'kick', url: '', playerMode: 'embed' });
  manager.isChannelLive = async () => 'live';
  manager.syncAll();
  await nextTurn();
  const { view } = manager.views.get('a:s');
  assert.equal(view.webContents.loadedUrl, direct.url);
  assert.equal(view.options.webPreferences.partition, 'a');
  const load = t.mock.method(view.webContents, 'loadURL');
  direct.playerMode = 'embed';
  manager.syncAll();
  await nextTurn();
  manager.syncAll();
  await nextTurn();
  assert.equal(load.mock.callCount(), 1);
  assert.equal(view.webContents.loadedUrl, 'https://player.kick.com/demo?autoplay=true&muted=true');
  assert.equal(manager.views.size, 1);
  const status = manager.getStatusSnapshot([account]).a.items;
  for (const item of status) {
    assert.equal(item.playerMode, 'embed');
    assert.equal(item.activeUrl, direct.url);
    assert.equal(item.channel, 'Demo');
    assert.equal(item.hasView, true);
  }
  direct.playerMode = 'page';
  manager.syncAll();
  await nextTurn();
  assert.equal(manager.views.get('a:s').view, view);
  assert.equal(view.webContents.loadedUrl, direct.url);
  assert.equal(load.mock.callCount(), 2);
  assert.equal(manager.getStatusSnapshot([account]).a.items[1].playerMode, 'page');
});

test('An automatic Kick channel uses its resolved slug without rewriting the saved URL', async (t) => {
  const { manager, slots } = setup(t);
  const stream = slots.get('a').streams[0];
  stream.url = '';
  stream.playerMode = 'embed';
  manager.isChannelLive = async () => 'live';
  manager.syncAll();
  await nextTurn();
  const entry = manager.views.get('a:s');
  assert.equal(stream.url, '');
  assert.equal(entry.targetUrl, 'https://kick.com/demo');
  assert.equal(entry.view.webContents.loadedUrl, 'https://player.kick.com/demo?autoplay=true&muted=true');
});

test('Stream starts are staggered across accounts and cancel when a slot closes', async (t) => {
  const { manager, slots } = setup(t, ['a', 'b', 'c']);
  manager.syncAll();
  await nextTurn();
  assert.deepEqual([...manager.views.keys()], ['a:s']);
  slots.delete('b');
  manager.closeSlot('b');
  manager.syncAll();
  await nextTurn();
  t.mock.timers.tick(4999);
  assert.equal(manager.views.size, 1);
  t.mock.timers.tick(1);
  assert.deepEqual([...manager.views.keys()], ['a:s', 'c:s']);
});

test('Crash recovery pauses after five crashes until manual reset', async (t) => {
  const { manager } = setup(t);
  manager.ensureCheckTimer();
  manager.syncAll();
  await nextTurn();
  for (const delay of [5000, 15000, 45000, 45000, 60000]) {
    manager.views.get('a:s').view.webContents.emit('render-process-gone');
    t.mock.timers.tick(delay);
    await nextTurn();
  }
  assert.equal(manager.views.size, 0);
  assert.ok(manager.crashPaused.has('a:s'));
  manager.resetCrashState('a', 's');
  manager.syncSlot('a');
  await nextTurn();
  assert.ok(manager.views.has('a:s'));
});

test('A delayed account lookup cannot replace a newer Kick login', async (t) => {
  const { manager, cookies } = setup(t);
  let token = 'old';
  cookies.get = async ({ url }) => (url.includes('kick') ? [{ name: 'session_token', value: token }] : []);
  const delayed = Promise.withResolvers<string>();
  manager.resolveKickUser = async () => (token === 'old' ? delayed.promise : 'current');
  const first = manager.refreshAuth('a');
  await nextTurn();
  token = 'new';
  cookies.emit('changed', {}, { domain: '.kick.com', name: 'session_token' });
  t.mock.timers.tick(400);
  await nextTurn();
  delayed.resolve('previous');
  await first;
  assert.equal(manager.authCache.get('a').kickUser, 'current');
  manager.clearAuthCache('a');
  assert.equal(cookies.listenerCount('changed'), 0);
});

test('Player IPC accepts only valid samples from the selected platform and main frame', async (t) => {
  const { manager } = setup(t);
  manager.syncAll();
  await nextTurn();
  const entry = manager.views.get('a:s');
  const wc = entry.view.webContents;
  const report = (senderFrame, height) =>
    wc.emit('ipc-message', { senderFrame }, 'midgard:playback', 'watching', height);
  report({ ...wc.mainFrame }, 480);
  report(wc.mainFrame, -1);
  wc.mainFrame.url = 'https://twitch.tv/demo';
  report(wc.mainFrame, 480);
  assert.equal(entry.playback, undefined);
  wc.mainFrame.url = 'https://kick.com/demo';
  report(wc.mainFrame, 720);
  assert.equal(entry.videoHeight, 720);
  wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  assert.equal(entry.videoHeight, undefined);
});

test('Global channel probes are shared across slots and duplicate entries', async (t) => {
  const { manager } = setup(t, ['a', 'b']);
  manager.opts.getSettings = () => ({ kickChannels: ['demo', '@demo', 'other'] });
  const checked = [];
  manager.isChannelLive = async (_, url) => {
    checked.push(url);
    return 'live';
  };
  const stream = { platform: 'kick', url: '' };
  const results = await Promise.all([manager.resolveStreamUrl(stream), manager.resolveStreamUrl(stream)]);
  assert.deepEqual(checked, ['https://kick.com/demo', 'https://kick.com/other']);
  assert.deepEqual(results, ['https://kick.com/demo', 'https://kick.com/demo']);
});

test('Offline channels do not start views and fallback excludes removed channels', async (t) => {
  const { manager, slots } = setup(t);
  slots.get('a').streams[0].url = '';
  manager.isChannelLive = async () => 'offline';
  manager.syncAll();
  await nextTurn();
  assert.equal(manager.views.size, 0);
  assert.equal(manager.getStatusSnapshot([...slots.values()]).a.items[0].state, 'no-channel');
  manager.opts.getSettings = () => ({ kickChannels: ['other'], twitchChannels: [] });
  manager.isChannelLive = async () => 'unknown';
  assert.equal(await manager.resolveStreamUrl(slots.get('a').streams[0], 'https://kick.com/demo'), null);
});

test('Google and stream login views share only their account partition', (t) => {
  const { manager } = setup(t, ['a', 'b']);
  const google = manager.getOrCreateLoginView('a', 'google');
  const twitch = manager.getOrCreateLoginView('b', 'twitch');
  assert.equal(google.view.options.webPreferences.partition, 'a');
  assert.equal(twitch.view.options.webPreferences.partition, 'b');
  assert.equal(google.view.webContents.loadedUrl, 'https://accounts.google.com/');
  assert.equal(twitch.view.webContents.loadedUrl, 'https://www.twitch.tv/login');
  assert.equal(google.view.webContents.popupHandler({ url: 'https://example.com/' }).action, 'deny');
  const popup = twitch.view.webContents.popupHandler({ url: 'https://accounts.google.com/' });
  assert.equal(popup.overrideBrowserWindowOptions.webPreferences.partition, 'b');
});

test('Popup and player policies use exact origins and host boundaries', () => {
  assert.equal(streamOrigin('https://www.twitch.tv/channel'), 'twitch');
  assert.equal(allowedPopup('https://accounts.google.com/login', 'https://pokeidle.io'), true);
  assert.equal(allowedPopup('https://idlehub.io/vote', 'https://pokeidle.io'), true);
  assert.equal(allowedPopup('https://www.idlehub.io/vote', 'https://pokeidle.io'), true);
  assert.equal(allowedPopup('http://idlehub.io/vote', 'https://pokeidle.io'), false);
  assert.equal(allowedPopup('https://idlehub.io.fake.org/vote', 'https://pokeidle.io'), false);
  for (const url of [
    'https://kick.com.fake.org',
    'https://notkick.com',
    'http://kick.com',
    'https://kick.com:9000',
  ]) {
    assert.equal(streamOrigin(url), null);
    assert.equal(allowedPopup(url, 'https://pokeidle.io'), false);
  }
});
