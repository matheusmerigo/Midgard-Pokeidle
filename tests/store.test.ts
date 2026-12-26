import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  cleanStreams,
  cleanUrl,
  normalizeStreamUrl,
  Store,
  sanitizeSettingsPatch,
} from '../src/main/storage/store';
import { MAX_CACHE_CLEAN_MINUTES } from '../src/shared/types';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'midgard-store-test-'));
}

test('Store: async write cannot overwrite a newer flushSync revision', async (t) => {
  const dir = makeTempDir();
  try {
    const store = new Store(dir);
    store.update((cfg) => {
      cfg.settings.memoryGuardMB = 100;
    });

    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const write = fs.promises.writeFile;
    t.mock.method(fs.promises, 'writeFile', async (...args: Parameters<typeof write>) => {
      await write(...args);
      started.resolve();
      await release.promise;
    });
    const internal = store as unknown as { writeAsync(): void; writeQueue: Promise<void> };
    internal.writeAsync();
    await started.promise;
    try {
      store.applyBackup(store.validateBackup({ settings: { memoryGuardMB: 200 } }));
    } finally {
      release.resolve();
      await internal.writeQueue;
    }
    assert.deepEqual(
      fs.readdirSync(dir).filter((f) => !f.endsWith('.bak')),
      ['midgard-config.json'],
    );

    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'midgard-config.json'), 'utf8')) as {
      settings: { memoryGuardMB: number };
    };
    assert.equal(store.get().settings.memoryGuardMB, 200);
    assert.equal(saved.settings.memoryGuardMB, 200);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Store: a delayed backup cannot replace the last valid configuration', async (t) => {
  const dir = makeTempDir();
  const file = path.join(dir, 'midgard-config.json');
  const store = new Store(dir);
  const save = (memoryGuardMB: number) =>
    store.applyBackup(store.validateBackup({ settings: { memoryGuardMB } }));
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const write = fs.promises.writeFile;
  const internal = store as unknown as { writeAsync(): void; writeQueue: Promise<void> };
  try {
    save(100);
    t.mock.method(fs.promises, 'writeFile', async (...args: Parameters<typeof write>) => {
      await write(...args);
      if (String(args[0]).endsWith('.bak.tmp')) {
        started.resolve();
        await release.promise;
      }
    });
    store.update((cfg) => {
      cfg.settings.memoryGuardMB = 200;
    });
    internal.writeAsync();
    await started.promise;
    save(300);
    save(400);
    release.resolve();
    await internal.writeQueue;
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).settings.memoryGuardMB, 400);
    assert.equal(JSON.parse(fs.readFileSync(`${file}.bak`, 'utf8')).settings.memoryGuardMB, 300);
  } finally {
    release.resolve();
    await internal.writeQueue;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Store: a busy-file retry cannot replace a newer imported configuration', async (t) => {
  const dir = makeTempDir();
  const file = path.join(dir, 'midgard-config.json');
  const store = new Store(dir);
  const original = fs.renameSync;
  let attempts = 0;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === file && !String(from).includes('.sync.') && ++attempts <= 3) {
      if (attempts === 3)
        queueMicrotask(() => {
          store.applyBackup(store.validateBackup({ settings: { memoryGuardMB: 900 } }));
        });
      throw Object.assign(new Error('locked'), { code: 'EBUSY' });
    }
    return original(from, to);
  });
  try {
    store.update((cfg) => {
      cfg.settings.memoryGuardMB = 400;
    });
    const internal = store as unknown as { writeAsync(): void; writeQueue: Promise<void> };
    internal.writeAsync();
    await internal.writeQueue;
    assert.equal(store.get().settings.memoryGuardMB, 900);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).settings.memoryGuardMB, 900);
    assert.equal(
      fs.readdirSync(dir).some((name) => name.endsWith('.tmp')),
      false,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Store: failed import reschedules edits still waiting for debounce', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(console, 'error', () => {});
  const dir = makeTempDir();
  t.after(() => {
    fs.rmSync(path.join(dir, 'midgard-config.json'), { force: true });
    fs.rmdirSync(dir);
  });
  const store = new Store(dir);
  store.update((cfg) => {
    cfg.settings.memoryGuardMB = 123;
  });
  const failure = t.mock.method(fs, 'renameSync', () => {
    throw new Error('busy');
  });
  assert.throws(() => store.applyBackup(store.validateBackup({ settings: { memoryGuardMB: 456 } })), /busy/);
  failure.mock.restore();
  assert.equal(store.get().settings.memoryGuardMB, 123);
  t.mock.timers.tick(121);
  await (store as unknown as { writeQueue: Promise<void> }).writeQueue;
  const data = JSON.parse(fs.readFileSync(path.join(dir, 'midgard-config.json'), 'utf8'));
  assert.equal(data.settings.memoryGuardMB, 123);
});

test('Store: malformed backups are rejected without losing existing slots', () => {
  const dir = makeTempDir();
  try {
    const store = new Store(dir);
    store.updateMemory((cfg) => {
      cfg.slots.push({
        id: 'slot-1',
        groupId: 'default',
        name: 'Main',
        url: 'https://pokeidle.io',
        running: true,
        muted: false,
        ecoMode: 'eco',
        zoomFactor: 1,
        focusZoomFactor: 1,
      });
    });

    assert.throws(() => store.validateBackup(null));
    assert.throws(() => store.validateBackup({ slots: 'invalid' }));
    assert.throws(() => store.validateBackup({ groups: [] }));
    assert.throws(() => store.validateBackup({ groups: [{ name: '' }] }));
    assert.throws(() => store.validateBackup({ slots: [{ url: 'not-a-valid-url://??' }] }));
    assert.throws(() => store.validateBackup({ settings: [] }));
    for (const slot of [
      { running: 'false' },
      { muted: 1 },
      { scripts: [{ enabled: 'true' }] },
      { extensions: {} },
      { streams: [{ platform: 'kick', enabled: 'false' }] },
      { streams: [{ platform: 'kick', url: 'https://twitch.tv/foo' }] },
    ])
      assert.throws(() => store.validateBackup({ slots: [slot] }));
    assert.throws(() => store.validateBackup({ settings: { closeToTray: 'false' } }));
    assert.equal(store.get().slots.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Store: partial settings backup preserves existing enabled scripts and extensions', () => {
  const dir = makeTempDir();
  try {
    const store = new Store(dir);
    store.updateMemory((cfg) => {
      cfg.slots.push({
        id: 'slot-1',
        groupId: 'default',
        name: 'Main',
        url: 'https://pokeidle.io',
        running: true,
        muted: false,
        ecoMode: 'eco',
        zoomFactor: 1,
        extensions: [{ id: 'ext1', name: 'Ext', path: 'C:/ext', enabled: true }],
        scripts: [{ id: 'scr1', name: 'Scr', path: 'C:/scr.js', enabled: true }],
      });
    });

    const validated = store.validateBackup({ settings: { muteAll: true } });
    assert.equal(validated.slots[0].extensions?.[0].enabled, true);
    assert.equal(validated.slots[0].scripts?.[0].enabled, true);

    const fullBackup = store.validateBackup({
      slots: [
        {
          id: 'slot-2',
          groupId: 'default',
          name: 'Imported',
          url: 'https://pokeidle.io',
          running: true,
          extensions: [{ id: 'ext2', name: 'Ext2', path: 'C:/ext2', enabled: true }],
          scripts: [{ id: 'scr2', name: 'Scr2', path: 'C:/scr2.js', enabled: true }],
        },
      ],
    });
    assert.equal(fullBackup.slots[0].extensions?.[0].enabled, false);
    assert.equal(fullBackup.slots[0].scripts?.[0].enabled, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Store: a full import disables automation scripts and extensions but a settings-only import keeps local choices', (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  assert.equal(store.get().settings.autoReloadMinutes, 180);
  const incoming = store.validateBackup({
    slots: [
      {
        id: 'a',
        running: true,
        extensions: [{ id: 'e1', name: 'Ext', path: 'C:/ext', enabled: true }],
      },
    ],
  });
  assert.equal(incoming.slots[0].extensions?.[0]?.enabled, false);
  store.applyBackup(incoming);
  store.updateMemory((cfg) => {
    if (cfg.slots[0].extensions?.[0]) cfg.slots[0].extensions[0].enabled = true;
  });
  store.applyBackup(store.validateBackup({ settings: { autoReloadMinutes: 240 } }));
  const reloaded = new Store(dir).get();
  assert.equal(reloaded.slots[0].extensions?.[0]?.enabled, true);
  assert.equal(reloaded.settings.autoReloadMinutes, 240);
});

test('Store: malformed JSON objects cannot replace a working backup on sync or async saves', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'midgard-config.json');
  const backup = JSON.stringify({ slots: [{ id: 'a', name: 'Account' }] });
  fs.writeFileSync(`${file}.bak`, backup);
  for (const malformed of [
    {},
    { slots: [null] },
    { slots: [], groups: 'invalid' },
    { slots: [], settings: [] },
  ]) {
    fs.writeFileSync(file, JSON.stringify(malformed));
    const store = new Store(dir);
    assert.equal(store.get().slots[0].id, 'a');
    store.update((cfg) => {
      cfg.settings.muteAll = true;
    });
    store.flushSync(true);
    assert.equal(fs.readFileSync(`${file}.bak`, 'utf8'), backup);
  }
  fs.writeFileSync(file, '{}');
  const store = new Store(dir);
  store.update((cfg) => {
    cfg.settings.muteAll = true;
  });
  const internal = store as unknown as { writeAsync(): void; writeQueue: Promise<void> };
  internal.writeAsync();
  await internal.writeQueue;
  store.flushSync(true);
  assert.equal(fs.readFileSync(`${file}.bak`, 'utf8'), backup);
  assert.equal(new Store(dir).get().slots[0].id, 'a');
});

test('Store: legacy proxy slot is forced to running=false on load/import', () => {
  const dir = makeTempDir();
  try {
    fs.writeFileSync(
      path.join(dir, 'midgard-config.json'),
      JSON.stringify({
        groups: [{ id: 'default', name: 'Principal' }],
        slots: [
          {
            id: 'legacy-1',
            groupId: 'default',
            name: 'Legacy',
            url: 'https://pokeidle.io',
            running: true,
            proxy: 'http://127.0.0.1:8080',
          },
        ],
      }),
      'utf8',
    );
    const store = new Store(dir);
    assert.equal(store.get().slots[0].running, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Store: sanitizeSettingsPatch enforces bounds and cleanStreams ensures unique IDs', () => {
  const dir = makeTempDir();
  try {
    const store = new Store(dir);
    const next = sanitizeSettingsPatch(store.get().settings, {
      autoCacheCleanMinutes: 999_999,
      memoryGuardMB: 50_000,
      closeToTray: 'nope',
      unknownKey: true,
    });
    assert.equal(next.autoCacheCleanMinutes, MAX_CACHE_CLEAN_MINUTES);
    assert.equal(next.memoryGuardMB, 16_384);
    assert.equal(next.closeToTray, store.get().settings.closeToTray);
    assert.equal('unknownKey' in next, false);

    const streams = cleanStreams([
      { id: 'dup', platform: 'twitch', url: 'https://www.twitch.tv/foo', enabled: true },
      { id: 'dup', platform: 'kick', url: 'https://kick.com/bar', enabled: true },
    ]);
    assert.equal(streams.length, 2);
    assert.notEqual(streams[0].id, streams[1].id);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('URLs reject credentials and non-web schemes but preserve local ports', () => {
  assert.equal(cleanUrl('localhost:8080/path'), 'https://localhost:8080/path');
  assert.equal(cleanUrl('http://127.0.0.1:9000'), 'http://127.0.0.1:9000/');
  for (const raw of [
    'mailto:user@example.org',
    'javascript:alert(1)',
    'file:///a',
    'https://user:pass@example.org',
  ]) {
    assert.equal(cleanUrl(raw), null);
  }
  assert.equal(normalizeStreamUrl('kick', 'https://kick.com:8080/foo'), '');
});

test('Store: cleans only its own orphan .tmp files on startup', () => {
  const dir = makeTempDir();
  try {
    const storeTmp = path.join(dir, 'midgard-config.json.1234.1.tmp');
    const otherTmp = path.join(dir, 'unrelated.tmp');
    fs.writeFileSync(storeTmp, '{}', 'utf8');
    fs.writeFileSync(otherTmp, 'keep', 'utf8');
    new Store(dir);
    assert.equal(fs.existsSync(storeTmp), false);
    assert.equal(fs.existsSync(otherTmp), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Store: falls back to .bak when primary config is corrupted and sets schemaVersion', () => {
  const dir = makeTempDir();
  try {
    const store1 = new Store(dir);
    store1.update((cfg) => {
      cfg.settings.memoryGuardMB = 512;
    });
    store1.flushSync(true);
    store1.update((cfg) => {
      cfg.settings.memoryGuardMB = 768;
    });
    store1.flushSync(true);
    assert.equal(fs.existsSync(path.join(dir, 'midgard-config.json.bak')), true);

    fs.writeFileSync(path.join(dir, 'midgard-config.json'), '{corrupted-json', 'utf8');
    const store2 = new Store(dir);
    assert.equal(store2.get().schemaVersion, 1);
    assert.equal(store2.get().settings.memoryGuardMB, 512);

    // A write while primary is still corrupted on disk must not overwrite .bak with corrupt JSON.
    fs.writeFileSync(path.join(dir, 'midgard-config.json'), '{corrupted-json', 'utf8');
    store2.update((cfg) => {
      cfg.settings.memoryGuardMB = 640;
    });
    store2.flushSync(true);
    const bakAfter = JSON.parse(fs.readFileSync(path.join(dir, 'midgard-config.json.bak'), 'utf8')) as {
      settings: { memoryGuardMB: number };
    };
    assert.equal(bakAfter.settings.memoryGuardMB, 512);

    // Higher schemaVersion from a newer build must not be downgraded.
    const preserved = store2.sanitizeConfig({
      schemaVersion: 99,
      groups: [{ id: 'g', name: 'G' }],
      slots: [],
    });
    assert.equal(preserved.schemaVersion, 99);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Store: rejects empty {} and empty-groups JSON without overwriting .bak', () => {
  const dir = makeTempDir();
  try {
    const store1 = new Store(dir);
    store1.update((cfg) => {
      cfg.settings.memoryGuardMB = 512;
    });
    store1.flushSync(true);
    store1.update((cfg) => {
      cfg.settings.memoryGuardMB = 640;
    });
    store1.flushSync(true);

    // Writing {} or {"slots": []} on disk must fall back to .bak instead of wiping config.
    for (const invalidJson of ['{}', '{"slots":[]}']) {
      fs.writeFileSync(path.join(dir, 'midgard-config.json'), invalidJson, 'utf8');
      const recovered = new Store(dir);
      assert.equal(recovered.get().settings.memoryGuardMB, 512);
    }

    const imported = store1.validateBackup({
      groups: [{ id: 'g1', name: 'Grupo 1' }],
      slots: [
        {
          id: 's1',
          groupId: 'g1',
          name: 'Conta 1',
          url: 'https://pokeidle.io/app',
          running: true,
        },
      ],
    });
    assert.equal(imported.slots[0]?.name, 'Conta 1');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
