import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isEmptyPokeIdleCardStatus,
  isGameReadyForEco,
  isPokeIdleUrl,
  isReadyPokeIdleCardStatus,
  normalizeGameReadiness,
} from '../src/shared/gameReadiness.ts';

test('PokeIdle card readiness requires both trainer and Pokémon levels', () => {
  assert.equal(isReadyPokeIdleCardStatus('Nv 721 · Shedinja · nível 500'), true);
  assert.equal(isReadyPokeIdleCardStatus('Lv 721 · Shedinja · level 500'), true);
  assert.equal(isReadyPokeIdleCardStatus('Nv 721 · Shedinja · nivel 500'), true);
  assert.equal(isReadyPokeIdleCardStatus('Abrindo...'), false);
  assert.equal(isReadyPokeIdleCardStatus('Nv 721 · Shedinja'), false);
  assert.equal(isReadyPokeIdleCardStatus('Shedinja · nível 500'), false);
  for (const status of [
    'Confirme que você é humano',
    'Há um aviso para você',
    'Aberta em outro lugar',
    'Reconectando…',
    'Não abriu. Tentando de novo…',
  ]) {
    assert.equal(isReadyPokeIdleCardStatus(status), false, status);
    assert.equal(isEmptyPokeIdleCardStatus(status), false, status);
  }
});

test('PokeIdle login placeholder is an empty slot, not a loading account', () => {
  assert.equal(isEmptyPokeIdleCardStatus('Esperando o login'), true);
  assert.equal(isEmptyPokeIdleCardStatus('esperando o login'), true);
  assert.equal(isEmptyPokeIdleCardStatus('Esperando login...'), true);
  assert.equal(isEmptyPokeIdleCardStatus('Waiting for the login'), true);
  assert.equal(isEmptyPokeIdleCardStatus('Esperando el inicio de sesión'), true);
  assert.equal(isEmptyPokeIdleCardStatus('Abrindo...'), false);
  assert.equal(isEmptyPokeIdleCardStatus('Nv 721 · Shedinja · nível 500'), false);
});

test('readiness payload normalization fails closed for malformed or incomplete counts', () => {
  assert.deepEqual(normalizeGameReadiness({ state: 'ready', occupied: 4, ready: 4 }), {
    state: 'ready',
    occupied: 4,
    ready: 4,
  });
  assert.deepEqual(normalizeGameReadiness({ state: 'ready', occupied: 4, ready: 3 }), {
    state: 'loading',
    occupied: 4,
    ready: 3,
  });
  assert.equal(normalizeGameReadiness({ state: 'ready', occupied: 5, ready: 5 }), null);
  assert.equal(normalizeGameReadiness({ state: 'loading', occupied: 2, ready: 3 }), null);
  assert.equal(normalizeGameReadiness(null), null);
});

test('Eco readiness expires if the preload heartbeat stops', () => {
  const ready = normalizeGameReadiness({ state: 'ready', occupied: 2, ready: 2 });
  assert.equal(isGameReadyForEco(ready, 10_000, 14_999), true);
  assert.equal(isGameReadyForEco(ready, 10_000, 15_001), false);
  assert.equal(
    isGameReadyForEco(normalizeGameReadiness({ state: 'unknown', occupied: 0, ready: 0 }), 10_000),
    false,
  );
});

test('PokeIdle Eco readiness only applies to the game domain', () => {
  assert.equal(isPokeIdleUrl('https://pokeidle.io/multi'), true);
  assert.equal(isPokeIdleUrl('https://www.pokeidle.io/app'), true);
  assert.equal(isPokeIdleUrl('https://pokeidle.io.example.com/multi'), false);
  assert.equal(isPokeIdleUrl('not a URL'), false);
});
