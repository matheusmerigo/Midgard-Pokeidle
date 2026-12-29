import type { SlotOverviewInfo } from './types';

function isSameGameAccount(
  a: SlotOverviewInfo['accounts'][number],
  b: SlotOverviewInfo['accounts'][number],
): boolean {
  if (
    a.index !== b.index ||
    a.loading !== b.loading ||
    a.pokemonName !== b.pokemonName ||
    a.pokemonSprite !== b.pokemonSprite ||
    a.pokemonLevel !== b.pokemonLevel ||
    a.pokemonPower !== b.pokemonPower ||
    a.pokemonPotential !== b.pokemonPotential ||
    a.pokemonQuality !== b.pokemonQuality ||
    a.pokemonIv !== b.pokemonIv ||
    a.pokemonGrade !== b.pokemonGrade ||
    a.pokemonXpText !== b.pokemonXpText ||
    a.pokemonXpPercent !== b.pokemonXpPercent ||
    a.trainerName !== b.trainerName ||
    a.trainerSprite !== b.trainerSprite ||
    a.trainerLevel !== b.trainerLevel ||
    a.xpPercent !== b.xpPercent ||
    a.trainerXpText !== b.trainerXpText ||
    a.trainerXpTooltip !== b.trainerXpTooltip ||
    a.xpPerHour !== b.xpPerHour ||
    a.goldPerHour !== b.goldPerHour ||
    a.killsPerHour !== b.killsPerHour ||
    a.capturesPerHour !== b.capturesPerHour
  ) {
    return false;
  }
  const aTypes = a.pokemonTypes ?? [];
  const bTypes = b.pokemonTypes ?? [];
  if (aTypes.length !== bTypes.length) return false;
  for (let i = 0; i < aTypes.length; i++) {
    if (aTypes[i] !== bTypes[i]) return false;
  }
  return true;
}

export function isSameOverview(a: SlotOverviewInfo, b: SlotOverviewInfo): boolean {
  if (a.isMulti !== b.isMulti || a.accounts.length !== b.accounts.length) return false;
  for (let i = 0; i < a.accounts.length; i++) {
    if (!isSameGameAccount(a.accounts[i]!, b.accounts[i]!)) return false;
  }
  return true;
}
