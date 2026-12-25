import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

test('ECO_RAF_SCRIPT: shares one timer, preserves this binding, and honors same-frame cancel', () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), 'src/main/runtime/slots.ts'), 'utf8');
  const startMarker = 'const ECO_RAF_SCRIPT = `';
  const s = src.indexOf(startMarker);
  const e = src.indexOf('`;', s + startMarker.length);
  assert.ok(s >= 0 && e > s, 'ECO_RAF_SCRIPT not found');
  const script = src.slice(s + startMarker.length, e);

  let rafCalls = 0;
  let timerCalls = 0;
  let pendingRaf: ((ts: number) => void) | null = null;
  let pendingTimer: (() => void) | null = null;

  const win = {
    requestAnimationFrame(cb: (ts: number) => void) {
      rafCalls += 1;
      pendingRaf = cb;
      return 1;
    },
    cancelAnimationFrame() {
      pendingRaf = null;
    },
    setTimeout(fn: () => void) {
      timerCalls += 1;
      pendingTimer = fn;
      return 2;
    },
    clearTimeout() {
      pendingTimer = null;
    },
    __midgardEco: undefined as { intervalMs: number } | undefined,
  };
  const perf = { now: () => 0 };
  new Function('window', 'performance', script)(win, perf);
  assert.ok(win.__midgardEco);
  win.__midgardEco.intervalMs = 67;

  const ran: string[] = [];
  let idB = 0;
  win.requestAnimationFrame(function (this: unknown) {
    ran.push(`A:${this === undefined || this === globalThis ? 'ok' : 'bad'}`);
    win.cancelAnimationFrame(idB);
  });
  idB = win.requestAnimationFrame(function () {
    ran.push('B');
  });

  assert.equal(timerCalls, 1);
  assert.ok(pendingTimer);
  pendingTimer();
  assert.equal(rafCalls, 1);
  assert.ok(pendingRaf);
  pendingRaf(100);
  assert.deepEqual(ran, ['A:ok']);
});
