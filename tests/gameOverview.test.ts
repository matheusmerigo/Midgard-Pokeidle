import assert from 'node:assert/strict';
import test from 'node:test';
import { readOverviewTelemetry } from '../src/preload/gameOverview.ts';
import { isSameOverview } from '../src/shared/overview.ts';

test('overview publishes a loading or empty snapshot instead of keeping stale account data', () => {
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const locationDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const documentStub = {
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  } as unknown as Document;

  try {
    Object.defineProperty(globalThis, 'document', { configurable: true, value: documentStub });
    Object.defineProperty(globalThis, 'location', {
      configurable: true,
      value: { pathname: '/app' },
    });
    const loading = readOverviewTelemetry();
    assert.equal(loading?.isMulti, false);
    assert.equal(loading?.accounts.length, 1);
    assert.equal(loading?.accounts[0]?.loading, true);

    Object.defineProperty(globalThis, 'location', {
      configurable: true,
      value: { pathname: '/login' },
    });
    assert.deepEqual(readOverviewTelemetry(), { isMulti: false, accounts: [] });
  } finally {
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
    else Reflect.deleteProperty(globalThis, 'document');
    if (locationDescriptor) Object.defineProperty(globalThis, 'location', locationDescriptor);
    else Reflect.deleteProperty(globalThis, 'location');
  }
});

test('overview deduplication detects changed sprites, rates, types and account order', () => {
  const account = { index: 1, pokemonTypes: ['grass'], trainerSprite: 'a', killsPerHour: '0' };
  const original = { isMulti: true, accounts: [account, { index: 2 }] };
  assert.ok(isSameOverview(original, structuredClone(original)));
  for (const patch of [{ trainerSprite: 'b' }, { killsPerHour: '1' }, { pokemonTypes: ['fire'] }]) {
    assert.equal(
      isSameOverview(original, { ...original, accounts: [{ ...account, ...patch }, { index: 2 }] }),
      false,
    );
  }
  assert.equal(isSameOverview(original, { ...original, accounts: [...original.accounts].reverse() }), false);
});
