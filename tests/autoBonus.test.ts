import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import type { WebContents } from 'electron';
import {
  type ChannelReward,
  classifyBonusReward,
  parsePointsNumber,
  pickBestRewardForBonus,
  readChannelBalance,
  redeemChannelReward,
} from '../src/main/runtime/autoBonus';
import { OFFICIAL_STREAMS_WS_TAP } from '../src/shared/gameStreamTap';

function reward(overrides: Partial<ChannelReward> = {}): ChannelReward {
  return {
    title: '+15% XP PokeIdle (1h)',
    cost: 300,
    enabled: true,
    paused: false,
    outOfStock: false,
    cooldownUntil: 0,
    requiresInput: false,
    subOnly: false,
    bitsOnly: false,
    ...overrides,
  };
}

test('parsePointsNumber parses localized integers, K/mil/mi suffixes and rejects invalid bounds', () => {
  assert.equal(parsePointsNumber('1.250'), 1250);
  assert.equal(parsePointsNumber('1,5 mil'), 1500);
  assert.equal(parsePointsNumber('2.4K'), 2400);
  assert.equal(parsePointsNumber('1,2 mi'), 1_200_000);
  assert.equal(parsePointsNumber('55000000'), null);
  assert.equal(parsePointsNumber('offline'), null);
});

test('classifyBonusReward identifies xp, capture and shiny PokeIdle boosts', () => {
  assert.equal(classifyBonusReward('Bônus +15% XP PokeIdle (1h)'), 'xp');
  assert.equal(classifyBonusReward('+15% Capture Boost (3h)'), 'capture');
  assert.equal(classifyBonusReward('Shiny Secret Lure +15%'), 'shiny');
  assert.equal(classifyBonusReward('Shiny Boost PokeIdle'), 'shiny');
  assert.equal(classifyBonusReward('Hidrate-se!'), null);
});

test('pickBestRewardForBonus selects cheapest available reward respecting minReserve and filters', () => {
  const now = 10_000;
  const list: ChannelReward[] = [
    reward({ title: '+15% XP PokeIdle (5h)', cost: 1500 }),
    reward({ title: '+15% XP PokeIdle (1h)', cost: 300, paused: true }),
    reward({ title: '+15% XP PokeIdle (3h)', cost: 900 }),
    reward({ title: '+15% XP PokeIdle (10h)', cost: 3000, subOnly: true }),
    reward({ title: '+15% Capture Boost', cost: 500 }),
  ];

  // With 1200 balance and 400 reserve -> max spend is 800, so 900 is blocked.
  assert.equal(pickBestRewardForBonus(list, 'xp', 1200, 400, now), null);

  // With 1300 balance and 400 reserve -> 900 fits (300 is paused).
  const picked = pickBestRewardForBonus(list, 'xp', 1300, 400, now);
  assert.equal(picked?.title, '+15% XP PokeIdle (3h)');
  assert.equal(picked?.cost, 900);

  // Capture reward ignores XP rewards and picks 500.
  assert.equal(pickBestRewardForBonus(list, 'capture', 600, 0, now)?.cost, 500);
});

test('rounded balances can be displayed but cannot authorize spending', async () => {
  const document = {
    querySelector: () => ({ querySelector: () => ({ innerText: '1.2K' }) }),
  };
  const wc = {
    isDestroyed: () => false,
    executeJavaScript: (script: string) => runInNewContext(script, { document }),
  } as unknown as WebContents;
  assert.equal(await readChannelBalance(wc, 'twitch'), 1200);
  assert.equal(await readChannelBalance(wc, 'twitch', true), null);
  assert.equal(parsePointsNumber('1.2.3K'), null);
  assert.equal(classifyBonusReward('Explorar o canal'), null);
});

test('redemption rechecks authorization before confirming and propagates missing controls', async () => {
  const calls: string[] = [];
  const wc = {
    isDestroyed: () => false,
    executeJavaScript: (script: string) => {
      if (script.includes('community-points-summary') && !script.includes('rewardTitle')) return '1000';
      calls.push(script);
      return calls.length === 1 ? { ok: true } : { ok: false, reason: 'confirmation-missing' };
    },
  } as unknown as WebContents;
  assert.equal(
    (await redeemChannelReward(wc, 'kick', 'Boost XP', 300, () => !calls.length, 1000)).reason,
    'state-changed',
  );
  assert.equal(calls.length, 1);
  calls.length = 0;
  assert.equal(
    (await redeemChannelReward(wc, 'kick', 'Boost XP', 300, () => true, 1000)).reason,
    'confirmation-missing',
  );
  assert.equal(calls.length, 2);
  calls.length = 0;
  const changed = await redeemChannelReward(wc, 'kick', 'Boost XP', 300, () => true, 1100);
  assert.equal(changed.reason, 'balance-changed');
  assert.equal(calls.length, 1);
});

test('partial WebSocket updates cannot clear a complete game bonus', () => {
  const messages: unknown[] = [];
  let receive!: (event: { data: string }) => void;
  const window = {
    location: { origin: 'https://pokeidle.io' },
    postMessage: (message: unknown) => messages.push(message),
    WebSocket: class {
      addEventListener(_name: string, listener: typeof receive) {
        receive = listener;
      }
    },
  };
  runInNewContext(OFFICIAL_STREAMS_WS_TAP, { window });
  new window.WebSocket();
  const eu = { bonusXp: { partes: [{ id: 'xp', ate: Date.now() + 60000 }] }, emOutland: true };
  const loja = { boosts: {} };
  for (const estado of [{ eu, loja }, { loja }, { eu }]) receive({ data: JSON.stringify({ estado }) });
  assert.equal(messages.length, 1);
});
