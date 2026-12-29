import assert from 'node:assert/strict';
import test from 'node:test';
import { readOverviewTelemetry } from '../src/preload/gameOverview.ts';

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
