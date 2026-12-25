import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { allowedPopup, streamOrigin } from '../src/main/runtime/origins';

const electronMock = `
  import { EventEmitter } from 'node:events';
  export const session = {};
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
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(electronMock) };
    return next(specifier, context);
  },
});
globalThis.__dirname = import.meta.dirname;
const { StreamManager } = await import('../src/main/runtime/streams');
const { session } = await import('electron');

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
  manager.ensureAvatar = () => undefined;
  t.after(() => manager.closeAll());
  return { manager, cookies, slots };
}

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
