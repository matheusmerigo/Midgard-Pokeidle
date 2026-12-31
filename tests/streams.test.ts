import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { allowedPopup, streamOrigin } from '../src/main/runtime/origins';
import { MetricsLogger, processMemoryMB, summarizeStreamMetricsLog } from '../src/main/storage/metricsLogger';
import { DEFAULT_STREAM_FLAGS } from '../src/shared/streamFlags';

const electronMock = `
  import { EventEmitter } from 'node:events';
  export const session = {}, dialog = {};
  export const ipcMain = Object.assign(new EventEmitter(), {
    handlers: new Map(),
    handle(name, handler) { this.handlers.set(name, handler); }
  });
  export const app = { getPath: () => '', getVersion: () => 'test', isPackaged: true };
  export const nativeImage = {}, net = {}, powerMonitor = {}, utilityProcess = {}, webFrameMain = { fromId: () => null };
  export const screen = { getDisplayMatching: () => ({ scaleFactor: 1 }) };
  export class BrowserWindow {}
  export class BaseWindow {}
  let id = 0;
  export class WebContentsView {
    constructor(options) { this.options = options; this.visible = true; }
    webContents = Object.assign(new EventEmitter(), {
      id: ++id, mainFrame: { url: 'https://kick.com/demo' },
      throttled: false, muted: true, sentMessages: [],
      setBackgroundThrottling(v) { this.throttled = v; },
      setAudioMuted(v) { this.muted = v; },
      send(channel, payload) { this.sentMessages.push([channel, payload]); },
      getOSProcessId() { return 1000 + this.id; },
      setWindowOpenHandler(handler) { this.popupHandler = handler; },
      getURL() { return this.loadedUrl || ''; },
      async loadURL(url) { this.loadedUrl = url; }, isDestroyed: () => false, stop() {}, close() {},
    });
    setVisible(v) { this.visible = v; }
    setBounds(b) { this.bounds = b; }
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

function createSlots(onSnapshots?: ConstructorParameters<typeof Slots>[0]['onSnapshots']) {
  return new Slots({
    win: { isVisible: () => true, isMinimized: () => false, getBounds: () => ({}) },
    getSlot: (id) => ({ id, zoomFactor: 1 }),
    getViewMode: () => 'grid',
    onSnapshots,
    onChange: () => {},
  });
}

test('Stopping a login-only slot closes just its own connection view', () => {
  const slots = createSlots();
  slots.prepareSession = () => {};
  const streams = slots.streams;
  streams.getOrCreateLoginView('a', 'google');
  streams.getOrCreateLoginView('b', 'google');
  slots.stop('a');
  assert.deepEqual([...streams.loginViews.keys()], ['b:login:google:default']);
  streams.closeAll();
});

const ecoBounds = { x: 0, y: 0, width: 320, height: 240 };
function ecoImage(color = 180) {
  return {
    isEmpty: () => false,
    getSize: () => ecoBounds,
    resize: () => ({ toBitmap: () => Buffer.from([color, color, color, 255]) }),
    toBitmap: () => Buffer.from([color, color, color, 255]),
    toPNG: () => Buffer.from([color]),
  };
}

function ecoHost(t, paused = false, url = 'https://example.org/') {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 10000 });
  let slots: ReturnType<typeof createSlots>;
  slots = createSlots((changes) => {
    for (const [id, frame] of Object.entries(changes)) {
      if (frame) slots.acknowledgeSnapshot(id, frame.revision);
    }
  });
  slots.applyEco = () => {};
  slots.getSlot = (id) => ({ id, zoomFactor: 1, ecoMode: 'eco' });
  let focused = false;
  const capture = t.mock.fn(async () => ecoImage());
  const view = {
    webContents: {
      capturePage: capture,
      invalidate() {},
      getZoomFactor: () => 1,
      getURL: () => url,
      isFocused: () => focused,
      isDestroyed: () => false,
      send() {},
    },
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
    ecoGeneration: 0,
    ecoState: 'live',
    gameReadiness: null,
    gameReadinessAt: 0,
    ecoReadinessActive: false,
    snapW: 320,
    snapH: 240,
  });
  slots.rects.set('a', { id: 'a', ...ecoBounds, ecoPaused: paused });
  return {
    slots,
    view,
    capture,
    setFocused(value: boolean) {
      focused = value;
      slots.refresh();
    },
  };
}

test('PokeIdle Eco waits until every occupied multi card is ready, then keeps the defocus cooldown', async (t) => {
  const { slots, capture } = ecoHost(t, false, 'https://pokeidle.io/multi');
  const sender = slots.runtimes.get('a').view.webContents;
  slots.setLayout([{ id: 'a', ...ecoBounds, ecoPaused: true }]);
  slots.handleGameReadiness(sender, { state: 'loading', occupied: 4, ready: 3 });
  t.mock.timers.tick(12_000);
  await nextTurn();
  assert.equal(capture.mock.callCount(), 0);

  const readyPayload = { state: 'ready', occupied: 4, ready: 4 };
  slots.handleGameReadiness(sender, readyPayload);
  const heartbeat = setInterval(() => slots.handleGameReadiness(sender, readyPayload), 2_000);
  t.mock.timers.tick(11_999);
  await nextTurn();
  assert.equal(capture.mock.callCount(), 0);
  t.mock.timers.tick(1);
  await nextTurn();
  clearInterval(heartbeat);
  assert.equal(capture.mock.callCount(), 1);
});

test('Eco waits through the defocus cooldown and cancels when the view regains focus', async (t) => {
  const { slots, view, capture, setFocused } = ecoHost(t);
  slots.setLayout([{ id: 'a', ...ecoBounds, ecoPaused: false }]);
  t.mock.timers.tick(11_999);
  await nextTurn();
  assert.equal(capture.mock.callCount(), 0);
  assert.equal(view.shown, true);

  setFocused(true);
  t.mock.timers.tick(1_000);
  await nextTurn();
  assert.equal(capture.mock.callCount(), 0);
  assert.equal(view.shown, true);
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

test('Minimize captures one valid Eco snapshot and restore exposes the live view', async (t) => {
  const { slots, view, capture } = ecoHost(t);
  slots.setHostVisible(false);
  await nextTurn();
  await nextTurn();
  assert.equal(capture.mock.callCount(), 1);
  assert.ok(slots.snapshots.has('a'));
  assert.equal(view.shown, false);

  const restored = Promise.withResolvers();
  capture.mock.mockImplementation(() => restored.promise);
  slots.runtimes.get('a').view.webContents.isFocused = () => true;
  slots.setHostVisible(true);
  await nextTurn();
  restored.resolve(ecoImage());
  await nextTurn();
  await nextTurn();
  assert.equal(view.shown, true);
  assert.equal(slots.snapshots.has('a'), false);
});

test('A minimize capture finishing after restore cannot publish or hide a stale snapshot', async (t) => {
  const { slots, view, capture, setFocused } = ecoHost(t);
  const late = Promise.withResolvers();
  capture.mock.mockImplementation(() => late.promise);
  slots.setHostVisible(false);
  setFocused(true);
  slots.setHostVisible(true);
  late.resolve(ecoImage());
  await nextTurn();
  await nextTurn();
  assert.equal(slots.snapshots.has('a'), false);
  assert.equal(view.shown, true);
});

test('Eco does not capture an already paused tile while minimized', async (t) => {
  const { slots, view, capture } = ecoHost(t, true);
  slots.setHostVisible(false);
  await nextTurn();
  assert.equal(capture.mock.callCount(), 0);
  assert.equal(view.shown, false);

  slots.setHostVisible(true);
  t.mock.timers.tick(12_000);
  await nextTurn();
  await nextTurn();
  assert.equal(capture.mock.callCount(), 1);
  assert.equal(view.shown, false);
});

test('Eco pauses again when recaptured frame matches existing snapshot', async (t) => {
  const { slots, view, capture, setFocused } = ecoHost(t);
  slots.setLayout([{ id: 'a', ...ecoBounds, ecoPaused: true }]);
  t.mock.timers.tick(12_000);
  await nextTurn();
  await nextTurn();
  assert.equal(capture.mock.callCount(), 1);
  assert.equal(view.shown, false);
  assert.equal(slots.runtimes.get('a').ecoState, 'snapshot');

  setFocused(true);
  slots.setLayout([{ id: 'a', ...ecoBounds, ecoPaused: false }]);
  await nextTurn();
  assert.equal(view.shown, true);

  setFocused(false);
  slots.setLayout([{ id: 'a', ...ecoBounds, ecoPaused: true }]);
  t.mock.timers.tick(12_000);
  await nextTurn();
  await nextTurn();
  assert.equal(capture.mock.callCount(), 3);
  assert.equal(slots.runtimes.get('a').ecoState, 'snapshot');
  assert.equal(view.shown, false);
});

test('Leaving the layout before an Eco frame is acknowledged schedules a fresh capture on return', async (t) => {
  const { slots, view } = ecoHost(t);
  const acknowledge = slots.acknowledgeSnapshot;
  slots.acknowledgeSnapshot = () => {};
  slots.setLayout([{ id: 'a', ...ecoBounds, ecoPaused: true }]);
  t.mock.timers.tick(12_000);
  await nextTurn();
  await nextTurn();
  assert.equal(slots.runtimes.get('a').ecoState, 'capturing');

  slots.setLayout([]);
  slots.acknowledgeSnapshot = acknowledge;
  slots.runtimes.get('a').view.webContents.capturePage = async () => ecoImage(90);
  slots.setLayout([{ id: 'a', ...ecoBounds, ecoPaused: true }]);
  t.mock.timers.tick(12_000);
  await nextTurn();
  await nextTurn();
  assert.equal(slots.runtimes.get('a').ecoState, 'snapshot');
  assert.equal(view.shown, false);
});

test('A stalled minimize capture does not block snapshots for other accounts', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const slots = createSlots();
  slots.applyEco = () => {};
  slots.getSlot = (id) => ({ id, zoomFactor: 1, ecoMode: 'eco' });
  const late = Promise.withResolvers();
  const bounds = { x: 0, y: 0, width: 320, height: 240 };
  const captures = new Map();
  for (const id of ['stalled', 'fast-a', 'fast-b']) {
    const capture = t.mock.fn(() => (id === 'stalled' ? late.promise : Promise.resolve(ecoImage())));
    captures.set(id, capture);
    const wc = {
      getZoomFactor: () => 1,
      isFocused: () => false,
      isDestroyed: () => false,
      capturePage: capture,
    };
    const view = { webContents: wc, getBounds: () => bounds, setBounds() {}, setVisible() {} };
    slots.runtimes.set(id, {
      view,
      visible: true,
      ecoState: 'live',
      ecoGeneration: 0,
      layoutGeneration: 0,
      zoomChangedAt: 0,
      boundsChangedAt: 0,
      boundsKey: '0,0,320,240',
    });
    slots.rects.set(id, { id, ...bounds, ecoPaused: true });
  }

  slots.setHostVisible(false);
  await nextTurn();
  await nextTurn();
  assert.deepEqual([...slots.snapshots.keys()].sort(), ['fast-a', 'fast-b']);
  assert.deepEqual(
    [...captures].map(([, capture]) => capture.mock.callCount()),
    [1, 1, 1],
  );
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
    getSettings: () => ({
      kickChannels: ['demo'],
      twitchChannels: [],
      streamFlags: { ...DEFAULT_STREAM_FLAGS, liveOnly: false },
    }),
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
  let ecoCss = false;
  manager.opts.getSettings = () => ({
    kickChannels: ['demo'],
    twitchChannels: [],
    streamFlags: { ...DEFAULT_STREAM_FLAGS, liveOnly: false, ecoCss },
  });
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
  assert.equal(entry.hiddenCssKey, null);

  ecoCss = true;
  manager.syncFlags();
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

test('Identical channels assigned to different connections keep separate players and sessions', async (t) => {
  const { manager, slots } = setup(t);
  const account = slots.get('a');
  account.streams[0].connectionId = 'kick-one';
  account.streams.push({
    id: 'second',
    platform: 'kick',
    url: 'https://kick.com/demo',
    connectionId: 'kick-two',
    enabled: true,
  });

  manager.syncAll();
  await nextTurn();
  t.mock.timers.tick(5000);
  await nextTurn();

  assert.deepEqual([...manager.views.keys()].sort(), ['a:s', 'a:second']);
  assert.equal(manager.sharedPlayers.size, 0);
  assert.equal(
    manager.views.get('a:s').view.options.webPreferences.partition,
    'persist:midgard-stream-kick-one',
  );
  assert.equal(
    manager.views.get('a:second').view.options.webPreferences.partition,
    'persist:midgard-stream-kick-two',
  );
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

test('Changing a stream connection recreates its view with the new session partition', async (t) => {
  const { manager, slots } = setup(t);
  const stream = slots.get('a').streams[0];
  stream.connectionId = 'account-old';
  manager.syncAll();
  await nextTurn();
  const oldEntry = manager.views.get('a:s');
  assert.equal(oldEntry.view.options.webPreferences.partition, 'persist:midgard-stream-account-old');

  stream.connectionId = 'account-new';
  manager.syncAll();
  await nextTurn();
  assert.equal(manager.views.has('a:s'), false);
  t.mock.timers.tick(5000);
  await nextTurn();
  const nextEntry = manager.views.get('a:s');
  assert.ok(nextEntry);
  assert.notEqual(nextEntry, oldEntry);
  assert.equal(nextEntry.view.options.webPreferences.partition, 'persist:midgard-stream-account-new');
});

test('Automatic Kick streams use the normal channel page', async (t) => {
  const { manager, slots } = setup(t);
  const stream = slots.get('a').streams[0];
  stream.url = '';
  manager.isChannelLive = async () => 'live';
  manager.syncAll();
  await nextTurn();
  const entry = manager.views.get('a:s');
  assert.equal(stream.url, '');
  assert.equal(entry.targetUrl, 'https://kick.com/demo');
  assert.equal(entry.view.webContents.loadedUrl, 'https://kick.com/demo');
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
  assert.equal(cookies.listenerCount('changed'), 1);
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
  assert.equal(google.view.options.webPreferences.partition, 'persist:midgard-google');
  assert.equal(twitch.view.options.webPreferences.partition, 'b');
  assert.equal(google.view.webContents.loadedUrl, 'https://myaccount.google.com/?hl=en');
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

test('Stream flags default to false (except liveOnly) and blockResources only filters non-essential assets on live views', async (t) => {
  assert.equal(DEFAULT_STREAM_FLAGS.liveOnly, true);
  assert.equal(DEFAULT_STREAM_FLAGS.blockResources, false);
  const { manager } = setup(t);
  let flags = { ...DEFAULT_STREAM_FLAGS, liveOnly: false };
  manager.opts.getSettings = () => ({ kickChannels: ['demo'], twitchChannels: [], streamFlags: flags });
  manager.syncAll();
  await nextTurn();

  const entry = manager.views.get('a:s');
  const login = manager.getOrCreateLoginView('a', 'google');
  const emoteUrl = 'https://cdn.7tv.app/emote/123/1x.webp';
  const avatarUrl = 'https://static-cdn.jtvnw.net/jtv_user_pictures/abc-profile_image-70x70.png';
  const thumbUrl = 'https://static-cdn.jtvnw.net/previews-ttv/live_user_demo-320x180.jpg';

  assert.equal(manager.shouldBlockRequest(entry.wcId, 'image', emoteUrl), false);
  assert.equal(manager.shouldBlockRequest(entry.wcId, 'font', 'https://twitch.tv/roobert.woff2'), false);

  flags = { ...DEFAULT_STREAM_FLAGS, blockResources: true };
  assert.equal(manager.shouldBlockRequest(entry.wcId, 'image', emoteUrl), true);
  assert.equal(manager.shouldBlockRequest(entry.wcId, 'image', avatarUrl), true);
  assert.equal(manager.shouldBlockRequest(entry.wcId, 'image', thumbUrl), true);
  assert.equal(manager.shouldBlockRequest(entry.wcId, 'font', 'https://twitch.tv/roobert.woff2'), true);

  // Never block video segments, APIs, WebSockets, pings/telemetry, or login/game views.
  assert.equal(
    manager.shouldBlockRequest(entry.wcId, 'media', 'https://video-weaver.jtvnw.net/chunk.ts'),
    false,
  );
  assert.equal(manager.shouldBlockRequest(entry.wcId, 'xhr', 'https://gql.twitch.tv/gql'), false);
  assert.equal(manager.shouldBlockRequest(entry.wcId, 'ping', 'https://spade.twitch.tv/track'), false);
  assert.equal(manager.shouldBlockRequest(entry.wcId, 'websocket', 'wss://pubsub-edge.twitch.tv/v1'), false);
  assert.equal(
    manager.shouldBlockRequest(login.view.webContents.id, 'font', 'https://fonts.gstatic.com/a.woff2'),
    false,
  );
  assert.equal(manager.shouldBlockRequest(999999, 'font', 'https://pokeidle.io/font.woff2'), false);
});

test('hideView, backgroundThrottling, audio toggle and minQuality flags act independently and restore in Hub', async (t) => {
  const { manager, slots } = setup(t);
  const flags = {
    ...DEFAULT_STREAM_FLAGS,
    liveOnly: false,
    hideView: true,
    backgroundThrottling: true,
    audioMuteWebContents: true,
    minQuality: true,
  };
  manager.opts.getSettings = () => ({ kickChannels: ['demo'], twitchChannels: [], streamFlags: flags });
  delete manager.attachToHiddenHost;
  manager.getOrCreateHiddenHost = () => ({
    contentView: { addChildView() {}, removeChildView() {} },
    isDestroyed: () => false,
  });

  manager.syncAll();
  await nextTurn();
  const entry = manager.views.get('a:s');
  const wc = entry.view.webContents;

  assert.equal(entry.view.visible, false);
  assert.equal(wc.throttled, true);
  assert.equal(wc.muted, true);
  assert.ok(
    entry.view.options.webPreferences.additionalArguments.some((arg) => arg.includes('"minQuality":true')),
  );

  // Opening in Hub restores visibility and disables background throttling.
  const hubWin = {
    isVisible: () => true,
    isMinimized: () => false,
    isDestroyed: () => false,
    contentView: { addChildView() {}, removeChildView() {} },
  };
  manager.setConnectionsContext(true, 'a');
  manager.setHubView(hubWin, 'a', { kind: 'stream', streamId: 's' }, { x: 0, y: 0, width: 640, height: 360 });
  assert.equal(entry.view.visible, true);
  assert.equal(wc.throttled, false);

  // User audio toggle unmutes and re-mutes cleanly.
  manager.controlHubView('a', { kind: 'stream', streamId: 's' }, 'toggle-audio');
  assert.equal(wc.muted, false);
  assert.equal(manager.getStatusSnapshot([...slots.values()]).a.items[0].audioMuted, false);
  manager.controlHubView('a', { kind: 'stream', streamId: 's' }, 'toggle-audio');
  assert.equal(wc.muted, true);

  // Closing Hub returns view to hidden + throttled background state.
  manager.clearHubView();
  assert.equal(entry.view.visible, false);
  assert.equal(wc.throttled, true);
});

test('liveOnly flag skips offline channels, closes views on raid/offline, and backs off on errors', async (t) => {
  const { manager, slots } = setup(t);
  slots.get('a').streams[0] = {
    id: 's',
    platform: 'twitch',
    enabled: true,
    url: 'https://www.twitch.tv/target',
  };
  manager.opts.getSettings = () => ({
    kickChannels: [],
    twitchChannels: [],
    streamFlags: { ...DEFAULT_STREAM_FLAGS, liveOnly: true },
  });

  let liveState: 'live' | 'offline' | 'unknown' = 'offline';
  let probeCalls = 0;
  manager.isChannelLive = async () => {
    probeCalls++;
    return liveState;
  };

  manager.syncAll();
  await nextTurn();
  assert.equal(manager.views.size, 0);
  assert.equal(manager.getStatusSnapshot([...slots.values()]).a.items[0].state, 'no-channel');

  // Channel comes online after cache TTL.
  liveState = 'live';
  t.mock.timers.tick(65_000);
  manager.syncAll();
  await nextTurn();
  assert.equal(manager.views.size, 1);

  // Raid redirect to another streamer closes the view and re-probes target (now offline).
  const wc = manager.views.get('a:s').view.webContents;
  liveState = 'offline';
  wc.emit('did-navigate', {}, 'https://www.twitch.tv/raided_stranger?referrer=raid');
  await nextTurn();
  assert.equal(manager.views.size, 0);

  // Unknown probe failures apply backoff instead of hammering on immediate re-sync.
  liveState = 'unknown';
  const beforeBackoffCalls = probeCalls;
  t.mock.timers.tick(65_000);
  manager.syncAll();
  await nextTurn();
  manager.syncAll();
  await nextTurn();
  assert.equal(probeCalls, beforeBackoffCalls + 1);
});

test('A queued connection follows channel changes before creating the player', async (t) => {
  const { manager } = setup(t, []);
  const connection = {
    id: 'cid',
    platform: 'kick' as const,
    name: 'Kick',
    enabled: true,
    watchMode: 'fixed' as const,
    channels: ['alpha'],
  };
  manager.opts.getConnections = () => [connection];
  manager.nextStartAt = Date.now() + 5000;
  manager.syncConnections();
  await nextTurn();
  assert.equal(manager.startQueue.size, 1);
  connection.channels[0] = 'bravo';
  manager.nextStartAt = 0;
  clearTimeout(manager.startTimer);
  manager.startTimer = null;
  manager.drainStarts();
  await nextTurn();
  assert.equal(manager.views.get('conn:cid')?.targetUrl, 'https://kick.com/bravo');
  assert.equal(manager.views.size, 1);
});

test('Memory Guard keeps private allocations visible after working set trimming', () => {
  assert.equal(processMemoryMB({ workingSetSize: 128 * 1024, privateBytes: 1500 * 1024 }), 1500);
  assert.equal(processMemoryMB({ workingSetSize: 128 * 1024, privateBytes: 0 }), 128);
  assert.equal(processMemoryMB({ workingSetSize: 128 * 1024 }), 128);
});

test('MetricsLogger records streamViews, gameViews and GPU breakdown per active flag set', () => {
  const lines: string[] = [];
  const logger = new MetricsLogger('unused');
  logger.appendLine = (line) => lines.push(line);

  const sample = [
    {
      pid: 10,
      type: 'Browser',
      cpu: { percentCPUUsage: 1.2 },
      memory: { workingSetSize: 90 * 1024, privateBytes: 80 * 1024 },
    },
    {
      pid: 20,
      type: 'GPU',
      cpu: { percentCPUUsage: 3.0 },
      memory: { workingSetSize: 120 * 1024, privateBytes: 110 * 1024 },
    },
    {
      pid: 30,
      type: 'Tab',
      cpu: { percentCPUUsage: 2.0 },
      memory: { workingSetSize: 150 * 1024, privateBytes: 140 * 1024 },
    },
    {
      pid: 40,
      type: 'Tab',
      cpu: { percentCPUUsage: 8.5 },
      memory: { workingSetSize: 260 * 1024, privateBytes: 240 * 1024 },
    },
  ];

  const baselineFlags = { ...DEFAULT_STREAM_FLAGS, liveOnly: false, minQuality: false };
  logger.logMetrics(sample, { streamPids: [40], gamePids: [30], streamFlags: baselineFlags });
  logger.logMetrics(
    sample.map((p) =>
      p.pid === 40
        ? {
            ...p,
            cpu: { percentCPUUsage: 4.5 },
            memory: { workingSetSize: 180 * 1024, privateBytes: 160 * 1024 },
          }
        : p,
    ),
    { streamPids: [40], gamePids: [30], streamFlags: { ...baselineFlags, blockResources: true } },
  );

  const summary = summarizeStreamMetricsLog(lines);
  assert.equal(summary.length, 2);
  assert.deepEqual(
    summary.map((s) => ({ flag: s.flagLabel, streamMB: s.avgStreamPrivateMB, streamCpu: s.avgStreamCpu })),
    [
      { flag: 'baseline', streamMB: 240, streamCpu: 8.5 },
      { flag: 'blockResources', streamMB: 160, streamCpu: 4.5 },
    ],
  );
});

test('Connections manage independent live views across fixed, list and global watch modes', async (t) => {
  const { manager } = setup(t, []);
  const connections = [
    {
      id: 'c1',
      platform: 'twitch' as const,
      name: 'Twitch 1',
      enabled: true,
      watchMode: 'fixed' as const,
      channels: ['https://www.twitch.tv/alpha'],
    },
    {
      id: 'c2',
      platform: 'twitch' as const,
      name: 'Twitch 2',
      enabled: true,
      watchMode: 'list' as const,
      channels: ['https://www.twitch.tv/offline_one', 'https://www.twitch.tv/bravo'],
    },
    {
      id: 'c3',
      platform: 'twitch' as const,
      name: 'Twitch 3',
      enabled: false,
      watchMode: 'global' as const,
      channels: [],
    },
  ];
  manager.opts.getConnections = () => connections;
  manager.opts.getSettings = () => ({
    kickChannels: [],
    twitchChannels: ['charlie'],
    streamFlags: { ...DEFAULT_STREAM_FLAGS, liveOnly: true },
  });
  manager.isChannelLive = async (_platform, url) => (url.includes('offline_one') ? 'offline' : 'live');

  manager.syncAll();
  await nextTurn();
  t.mock.timers.tick(5000);
  await nextTurn();

  assert.deepEqual([...manager.views.keys()].sort(), ['conn:c1', 'conn:c2']);
  assert.equal(manager.views.get('conn:c1').targetUrl, 'https://www.twitch.tv/alpha');
  assert.equal(manager.views.get('conn:c2').targetUrl, 'https://www.twitch.tv/bravo');

  const status = manager.getConnectionStatusSnapshot(connections);
  assert.equal(status.c1.channel, 'alpha');
  assert.equal(status.c1.hasView, true);
  assert.equal(status.c2.channel, 'bravo');
  assert.equal(status.c3.state, 'off');

  connections[2].enabled = true;
  manager.syncAll();
  await nextTurn();
  t.mock.timers.tick(5000);
  await nextTurn();
  assert.equal(manager.views.get('conn:c3')?.targetUrl, 'https://www.twitch.tv/charlie');
});

test('Official game stream list prioritizes live channels with active points for global connections', async (t) => {
  const { manager } = setup(t, []);
  const connections = [
    {
      id: 'c1',
      platform: 'twitch' as const,
      name: 'Twitch 1',
      enabled: true,
      watchMode: 'global' as const,
      channels: [],
    },
    {
      id: 'c2',
      platform: 'kick' as const,
      name: 'Kick 1',
      enabled: true,
      watchMode: 'global' as const,
      channels: [],
    },
  ];
  manager.opts.getConnections = () => connections;
  manager.opts.getSettings = () => ({
    kickChannels: [],
    twitchChannels: ['fallback_channel'],
    streamFlags: { ...DEFAULT_STREAM_FLAGS, liveOnly: true },
  });

  manager.updateOfficialStreams({
    twitch: [
      {
        platform: 'twitch',
        slug: 'no_points_streamer',
        name: 'NoPoints',
        live: true,
        pointsActive: false,
        viewers: 5000,
      },
      { platform: 'twitch', slug: 'Kennzy', name: 'Kennzy', live: true, pointsActive: true, viewers: 2390 },
      { platform: 'twitch', slug: 'Rodil', name: 'Rodil', live: true, pointsActive: true, viewers: 1606 },
    ],
    kick: [{ platform: 'kick', slug: 'AxT', name: 'AxT', live: true, pointsActive: true, viewers: 12426 }],
  });

  await nextTurn();
  t.mock.timers.tick(5000);
  await nextTurn();

  assert.equal(manager.views.get('conn:c1')?.targetUrl, 'https://www.twitch.tv/Kennzy');
  assert.equal(manager.views.get('conn:c2')?.targetUrl, 'https://kick.com/AxT');
});

test('bonus updates and points polling share one redemption cycle', async (t) => {
  const { manager } = setup(t, []);
  let calls = 0;
  let finish!: () => void;
  manager.redeemAvailableBonus = () => {
    calls++;
    return new Promise<void>((resolve) => {
      finish = resolve;
    });
  };
  manager.updateGameBonus({ active: {}, outland: false });
  assert.equal(manager.getGameBonus().updatedAt, 0);
  manager.updateGameBonus({ active: { xp: null, capture: null, shiny: null }, outland: false });
  await manager.maybeAutoRedeemBonuses();
  assert.equal(calls, 1);
  finish();
  await nextTurn();
  const cycle = manager.maybeAutoRedeemBonuses();
  assert.equal(calls, 2);
  finish();
  await cycle;
});

test('redemption skips visible players and reads unavailable rewards once per cycle', async (t) => {
  const { manager } = setup(t, []);
  const url = 'https://kick.com/demo';
  const entry = {
    key: 'conn:c1',
    connectionId: 'c1',
    platform: 'kick',
    targetUrl: url,
    view: { webContents: { isDestroyed: () => false, getURL: () => url } },
  };
  manager.views.set(entry.key, entry);
  manager.opts.getSettings = () => ({
    autoBonus: { enabled: true, kinds: { xp: true, capture: true, shiny: true }, minReserve: 0 },
  });
  manager.gameBonus = {
    updatedAt: Date.now(),
    outland: false,
    active: { xp: null, capture: null, shiny: null },
  };
  let reads = 0;
  manager.getCachedRewards = async () => {
    reads++;
    return null;
  };
  manager.isDisplayedInHub = () => true;
  await manager.maybeAutoRedeemBonuses();
  assert.equal(reads, 0);
  manager.isDisplayedInHub = () => false;
  await manager.maybeAutoRedeemBonuses();
  assert.equal(reads, 1);
  manager.views.delete(entry.key);
});

test('Eco drops an old capture after timeout and runtime replacement', async (t) => {
  const { slots, capture } = ecoHost(t);
  const old = slots.runtimes.get('a');
  const late = Promise.withResolvers();
  capture.mock.mockImplementationOnce(() => late.promise);
  const first = slots.captureViewImage('a', old);
  t.mock.timers.tick(2100);
  assert.equal(await first, false);
  const next = { ...old };
  slots.runtimes.set('a', next);
  const second = slots.captureViewImage('a', next);
  late.resolve(ecoImage(90));
  assert.equal(await second, true);
  assert.equal(capture.mock.callCount(), 2);
  assert.equal(slots.snapshots.get('a').dataUrl, 'data:image/png;base64,tA==');
});

test('late channel checks cannot refill closed caches and rotation stays bounded', async (t) => {
  const { manager } = setup(t, []);
  const late = Promise.withResolvers();
  manager.isChannelLive = () => late.promise;
  const pending = manager.probeDirectChannelLive('kick', 'https://kick.com/demo');
  manager.closeAll();
  late.resolve('live');
  await pending;
  assert.equal(manager.directLiveCache.size, 0);
  manager.isChannelLive = async () => 'offline';
  for (let i = 0; i < 500; i++) {
    await manager.probeDirectChannelLive('kick', `https://kick.com/a${i}`);
    await manager.resolveChannelList('kick', [`a${i}`]);
  }
  assert.equal(manager.directLiveCache.size, 256);
  assert.equal(manager.liveChannelCache.size, 256);
});

test('Multi waits for all accounts and preserves other active bonuses and Outland', (t) => {
  const { manager } = setup(t, []);
  const empty = { active: { xp: null, capture: null, shiny: null }, outland: false };
  const until = Date.now() + 500000;
  manager.updateGameBonus({ ...empty, account: 1, occupied: 2 }, 'a');
  assert.equal(manager.getGameBonus().updatedAt, 0);
  manager.updateGameBonus(empty, 'b');
  assert.equal(manager.getGameBonus().updatedAt, 0);
  manager.updateGameBonus(
    { ...empty, account: 2, occupied: 2, active: { ...empty.active, xp: until }, outland: true },
    'a',
  );
  manager.updateGameBonus({ ...empty, account: 1, occupied: 2 }, 'a');
  assert.equal(manager.getGameBonus().active.xp, until);
  assert.equal(manager.getGameBonus().outland, true);
  manager.clearGameBonus('a');
  assert.equal(manager.getGameBonus().active.xp, null);
  manager.clearGameBonus('b');
  assert.equal(manager.getGameBonus().updatedAt, 0);
});

test('IPC preserves running slots on failed import and releases the last connection on removal', async (t) => {
  const { manager } = setup(t, []);
  const { registerIpc } = await import('../src/main/ipc/registerIpc');
  const { ipcMain, dialog } = await import('electron');
  const connection = { id: 'cid', enabled: true, platform: 'kick', watchMode: 'fixed', channels: ['demo'] };
  const config = { connections: [connection], slots: [] };
  manager.opts.getConnections = () => config.connections;
  const slots = createSlots();
  slots.streams = manager;
  const sender = { mainFrame: { url: pathToFileURL(`${globalThis.__dirname}/../../dist/index.html`).href } };
  const store = {
    get: () => config,
    update: (fn) => fn(config),
    validateBackup: () => config,
    applyBackup: () => {
      throw Error('save failed');
    },
  };
  const beforeStop = t.mock.method(slots, 'stopAll');
  registerIpc({
    getSlots: () => slots,
    getStore: () => store,
    getMainWindow: () => ({ isDestroyed: () => false, webContents: sender }),
    pushState() {},
    clearAllPendingStarts() {},
  });
  const invoke = (name, ...args) =>
    ipcMain.handlers.get(`midgard:${name}`)({ sender, senderFrame: sender.mainFrame }, ...args);
  dialog.showOpenDialog = async () => ({ filePaths: ['package.json'] });
  assert.equal((await invoke('importConfig')).error, 'save failed');
  assert.equal(beforeStop.mock.callCount(), 0);
  manager.crashPaused.add('conn:cid');
  invoke('updateStreamConnection', 'cid', { enabled: false });
  invoke('updateStreamConnection', 'cid', { enabled: true });
  await nextTurn();
  assert.ok(manager.views.has('conn:cid'));
  const release = t.mock.fn();
  session.fromPartition = () => ({
    webRequest: { onBeforeRequest: release },
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    clearStorageData: async () => {},
  });
  slots.preparedPartitions.add('persist:midgard-stream-cid');
  invoke('removeStreamConnection', 'cid');
  assert.equal(release.mock.callCount(), 1);
  assert.equal(manager.views.size, 0);
  assert.equal(manager.checkTimer, null);
  assert.equal(manager.pointsCheckTimer, null);
  assert.equal(manager.cookieWatchers.has('persist:midgard-stream-cid'), false);
});
