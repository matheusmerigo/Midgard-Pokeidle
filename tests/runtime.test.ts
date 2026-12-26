import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  BOUNDS_SETTLE_MS,
  isRuntimeGeometrySettled,
  isRuntimeViewSettled,
  normalizeLayoutBounds,
  VISIBLE_SETTLE_MS,
  ZOOM_SETTLE_MS,
} from '../src/main/runtime/slotGeometry.ts';
import { GRID_PRESETS, isGridPreset, resolveGridDimensions } from '../src/shared/grid.ts';

test('Grid presets bound page height and keep every account reachable', () => {
  for (const { value } of GRID_PRESETS) {
    assert.ok(isGridPreset(value));
    for (const count of [1, 4, 10, 64]) {
      const grid = resolveGridDimensions(value, count);
      assert.ok(grid.rows <= 4 && grid.cols <= 4);
      assert.ok(grid.capacity * grid.pages >= count);
      assert.ok((grid.pages - 1) * grid.capacity < count);
    }
  }
  assert.equal(resolveGridDimensions('1x4', 10).pages, 3);
  for (const invalid of ['0x0', '99999x99999', '1x1', null, {}]) assert.equal(isGridPreset(invalid), false);
});

test('normalizeLayoutBounds: preserves outer edges without fractional +1 DIP drift', () => {
  const b = normalizeLayoutBounds(66.4, 89.6, 721.6, 333.6);
  assert.deepEqual(b, { x: 66, y: 90, width: 722, height: 333 });
  assert.equal(normalizeLayoutBounds(0, 0, 0, 100), null);
  assert.equal(normalizeLayoutBounds(Number.NaN, 10, 100, 100), null);
  assert.equal(normalizeLayoutBounds(0, 0, 1e40, 30), null);
  assert.equal(normalizeLayoutBounds(2147483640, 0, 100, 30), null);
});

test('isRuntimeViewSettled: blocks capture during zoom, bounds, visible, or loading transitions', () => {
  const now = 10_000;
  const settled = {
    loading: false,
    warming: false,
    visibleSince: now - VISIBLE_SETTLE_MS,
    zoomChangedAt: now - ZOOM_SETTLE_MS,
    boundsChangedAt: now - BOUNDS_SETTLE_MS,
  };
  assert.equal(isRuntimeGeometrySettled(settled, now), true);
  assert.equal(isRuntimeViewSettled(settled, now), true);

  assert.equal(
    isRuntimeGeometrySettled({ ...settled, zoomChangedAt: now - (ZOOM_SETTLE_MS - 1) }, now),
    false,
  );
  assert.equal(
    isRuntimeGeometrySettled({ ...settled, boundsChangedAt: now - (BOUNDS_SETTLE_MS - 1) }, now),
    false,
  );
  assert.equal(isRuntimeViewSettled({ ...settled, visibleSince: now - (VISIBLE_SETTLE_MS - 1) }, now), false);
  assert.equal(isRuntimeViewSettled({ ...settled, loading: true }, now), false);
  assert.equal(isRuntimeViewSettled({ ...settled, warming: true }, now), false);
});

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
  idB = win.requestAnimationFrame(() => {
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
