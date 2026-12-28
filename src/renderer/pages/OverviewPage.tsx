import { Icon } from '@iconify/react';
import bannerUrl from '../../../assets/banner.png';
import pokeidleGoldIconUrl from '../../../assets/pokeidle-gold.png';
import { formatCompactMetric } from '../../shared/formatCompact';
import type { AppSnapshot, Slot, SlotGameAccountInfo, SlotRuntime } from '../../shared/types';
import { useTotalMetrics } from '../state/metricsStore';

function TotalMetricValue({ kind }: { kind: 'ram' | 'cpu' }) {
  const metrics = useTotalMetrics();
  return <>{kind === 'ram' ? metrics.totalMemoryMB : metrics.totalCpu.toFixed(1)}</>;
}

function PokeIdleXpIcon() {
  return (
    <span
      aria-label="XP por hora"
      role="img"
      className="inline-flex h-3.5 min-w-5 items-center justify-center rounded-[3px] bg-[#429de0] px-1 text-[8px] font-extrabold leading-none text-white shadow-[inset_0_1px_0_#ffffff66]"
    >
      XP
    </span>
  );
}

function PokeIdleGoldIcon() {
  return <img src={pokeidleGoldIconUrl} alt="Ouro por hora" className="h-3.5 w-3.5 object-contain" />;
}

interface OverviewPageProps {
  snapshot: AppSnapshot;
  onOpenAccount: (slotId: string) => void;
}

interface OverviewAccountCardProps {
  slot: Slot;
  runtime?: SlotRuntime;
  account?: SlotGameAccountInfo;
  isMulti: boolean;
  onOpenAccount: (slotId: string) => void;
}

function compactPokemonXp(value?: string): string {
  return formatCompactMetric(value)
    .replace(/\s*xp\s*$/i, '')
    .trim();
}

const POKEMON_TYPE_COLORS: Record<string, string> = {
  NORMAL: '#9a9a72',
  FIRE: '#e8622a',
  WATER: '#4a86e8',
  ELECTRIC: '#dcb414',
  GRASS: '#5aa93e',
  ICE: '#5cc6d0',
  FIGHTING: '#a8321e',
  POISON: '#8a3a92',
  GROUND: '#c4a352',
  FLYING: '#7f9ce0',
  PSYCHIC: '#e04a7c',
  BUG: '#93a81a',
  ROCK: '#a48f30',
  GHOST: '#5c4a90',
  DRAGON: '#6a3ce0',
  DARK: '#5a4436',
  STEEL: '#8f8fa4',
  FAIRY: '#dc84c4',
};

function pokemonTypeBadgeStyle(type: string) {
  return { backgroundColor: POKEMON_TYPE_COLORS[type.trim().toUpperCase()] ?? '#6a6a6a' };
}

const POTENTIAL_BADGE_CLASSES: Record<number, string> = {
  1: 'border-[#70666a]/50 bg-[#b9aeb3]/10 text-[#ded6da]',
  2: 'border-[#2c7a36]/50 bg-[#6bc96b]/10 text-[#a9e8a2]',
  3: 'border-[#0a5496]/50 bg-[#1fa5f5]/10 text-[#b6e6ff]',
  4: 'border-[#5c13a8]/50 bg-[#be66ff]/10 text-[#ebcaff]',
  5: 'border-[#9a6210]/50 bg-[#ffc02e]/10 text-[#fff0b4]',
};

const QUALITY_BANDS = [
  { min: 0.8, max: 0.9, chance: 5 },
  { min: 0.9, max: 1, chance: 5 },
  { min: 1, max: 1.1, chance: 34.03846 },
  { min: 1.1, max: 1.2, chance: 20 },
  { min: 1.2, max: 1.3, chance: 10 },
  { min: 1.3, max: 1.4, chance: 10 },
  { min: 1.4, max: 1.5, chance: 10 },
  { min: 1.5, max: 1.6, chance: 5 },
  { min: 1.7, max: 1.8, chance: 0.67308 },
  { min: 1.8, max: 1.8, chance: 0.28846 },
];

function qualityTier(value: number): number {
  const quality = Math.max(0.8, Math.min(1.8, value));
  let percentile = 0;

  for (const band of QUALITY_BANDS) {
    if (quality < band.min) break;
    if (quality >= band.max) {
      percentile += band.chance;
      continue;
    }
    if (band.max > band.min) percentile += band.chance * ((quality - band.min) / (band.max - band.min));
    break;
  }

  const normalizedPercentile = percentile / 100;
  return (
    1 +
    Number(normalizedPercentile >= 0.44) +
    Number(normalizedPercentile >= 0.74) +
    Number(normalizedPercentile >= 0.94) +
    Number(normalizedPercentile >= 0.99)
  );
}

function parseQuality(detail: string): number | undefined {
  const value = detail.match(/^Q\s*([\d.,]+)$/i)?.[1];
  if (!value) return undefined;
  const parsed = Number(value.replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseBadgeNumber(detail: string, prefix: 'IV' | 'N'): number | undefined {
  const value = detail.match(new RegExp(`^${prefix}\\s*([\\d.,]+)$`, 'i'))?.[1];
  if (!value) return undefined;
  const parsed = Number(value.replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : undefined;
}

function tierFromCuts(value: number, cuts: number[]): number {
  return 1 + cuts.filter((cut) => value >= cut).length;
}

function pokemonDetailBadgeClasses(detail: string): string {
  const normalized = detail.trim().toUpperCase();
  const potential = normalized.match(/^P([1-5])\b/);
  if (potential)
    return POTENTIAL_BADGE_CLASSES[Number(potential[1])] ?? 'border-white/10 bg-white/[0.04] text-white/60';
  if (normalized.startsWith('PODER')) return 'border-amber-400/20 bg-amber-500/10 text-amber-300';
  const iv = parseBadgeNumber(normalized, 'IV');
  if (iv !== undefined) {
    const percentile = Math.max(0, Math.min(1, (iv - 6) / (192 - 6)));
    return (
      POTENTIAL_BADGE_CLASSES[tierFromCuts(percentile, [0.5, 0.7, 0.85, 0.95])] ??
      'border-white/10 bg-white/[0.04] text-white/60'
    );
  }
  const quality = parseQuality(normalized);
  if (quality !== undefined) {
    return POTENTIAL_BADGE_CLASSES[qualityTier(quality)] ?? 'border-white/10 bg-white/[0.04] text-white/60';
  }
  const grade = parseBadgeNumber(normalized, 'N');
  if (grade !== undefined) {
    return (
      POTENTIAL_BADGE_CLASSES[tierFromCuts(grade, [3.5, 5.5, 7, 8.5])] ??
      'border-white/10 bg-white/[0.04] text-white/60'
    );
  }
  return 'border-white/10 bg-white/[0.04] text-white/60';
}

function pokemonDetailNativeClasses(detail: string): string {
  const normalized = detail.trim().toUpperCase();
  const potential = normalized.match(/^P([1-5])\b/);
  if (potential) return `cm-pot p${potential[1]}`;
  if (normalized.startsWith('PODER')) return 'pk-selo pk-selo-poder';
  const iv = parseBadgeNumber(normalized, 'IV');
  if (iv !== undefined) {
    const percentile = Math.max(0, Math.min(1, (iv - 6) / (192 - 6)));
    return `pk-selo pk-selo-iv t${tierFromCuts(percentile, [0.5, 0.7, 0.85, 0.95])}`;
  }
  const quality = parseQuality(normalized);
  if (quality !== undefined) return `pk-selo pk-selo-q t${qualityTier(quality)}`;
  const grade = parseBadgeNumber(normalized, 'N');
  if (grade !== undefined) return `pk-selo pk-selo-n t${tierFromCuts(grade, [3.5, 5.5, 7, 8.5])}`;
  return 'pk-selo';
}

function OverviewAccountCard({ slot, runtime, account, isMulti, onOpenAccount }: OverviewAccountCardProps) {
  const running = Boolean(runtime);
  const accountReady = Boolean(account && !account.loading);
  const title = (
    <>
      {slot.name}
      {isMulti && account ? <> · Conta {account.index}</> : null}
    </>
  );
  const detailBadges = accountReady
    ? [
        account?.pokemonPotential,
        account?.pokemonPower ? `Poder ${account.pokemonPower}` : undefined,
        account?.pokemonIv,
        account?.pokemonQuality,
        account?.pokemonGrade,
      ].filter((value): value is string => Boolean(value))
    : [];

  return (
    <button
      type="button"
      onClick={() => onOpenAccount(slot.id)}
      className="h-full min-h-0 overflow-hidden rounded-md bg-[#0A0A0A]/80 hover:bg-[#0A0A0A] border border-white/[0.06] hover:border-white/[0.14] p-3 flex flex-col gap-3 text-left transition-colors cursor-pointer"
    >
      <div className="flex items-center gap-2 min-w-0">
        <span
          className={
            running
              ? 'h-2 w-2 rounded-full shrink-0 bg-emerald-400'
              : 'h-2 w-2 rounded-full shrink-0 bg-white/25'
          }
        />
        <span className="text-xs font-semibold text-white truncate">{title}</span>
      </div>

      <div className="flex min-w-0 gap-3 rounded-md bg-[#141414] border border-white/[0.05] p-3">
        <div className="h-20 w-20 shrink-0 rounded-md bg-[#0A0A0A]/70 flex items-center justify-center">
          {accountReady && account?.pokemonSprite ? (
            <img
              src={account.pokemonSprite}
              alt={account.pokemonName ?? ''}
              className="h-16 w-16 object-contain [image-rendering:pixelated]"
            />
          ) : (
            <Icon icon="solar:gallery-bold-duotone" className="h-9 w-9 text-white/25" />
          )}
        </div>
        <div className="min-w-0 flex-1 self-center">
          <div className="truncate text-sm font-semibold text-white">
            {accountReady && account?.pokemonName ? (
              <>
                {account.pokemonName}
                {account.pokemonLevel ? <> · Nv {account.pokemonLevel}</> : null}
              </>
            ) : account?.loading || (running && !account) ? (
              '—'
            ) : (
              '—'
            )}
          </div>
          {accountReady && account?.pokemonTypes && account.pokemonTypes.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {account.pokemonTypes.map((type) => (
                <span
                  key={type}
                  className={`tipo ${type.trim().toUpperCase()} inline-block rounded-[4px] px-[6px] py-px text-[9px] font-extrabold uppercase tracking-[0.6px] text-white [text-shadow:0_1px_1px_#0007]`}
                  style={pokemonTypeBadgeStyle(type)}
                >
                  {type}
                </span>
              ))}
            </div>
          )}
          {detailBadges.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {detailBadges.map((detail) => (
                <span
                  key={detail}
                  className={`${pokemonDetailNativeClasses(detail)} rounded-[4px] border px-[6px] py-px text-[9px] font-bold leading-[1.2] tabular-nums ${pokemonDetailBadgeClasses(detail)}`}
                >
                  {detail}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div className="min-w-0 rounded bg-[#141414] border border-white/[0.04] px-2 py-1.5">
          <div className="flex min-w-0 items-center justify-between gap-2 text-[10px] text-white/55">
            <span className="shrink-0 whitespace-nowrap">Vida</span>
            <span
              title={accountReady ? (account?.pokemonHpText ?? '—') : '—'}
              className="min-w-0 flex-1 truncate text-right tabular-nums"
            >
              {accountReady ? (account?.pokemonHpText ?? '—') : '—'}
            </span>
          </div>
          <progress
            max={100}
            value={accountReady ? (account?.pokemonHpPercent ?? 0) : 0}
            aria-label="Vida do Pokémon"
            className="mt-1 h-1 w-full overflow-hidden rounded-full accent-emerald-400"
          />
        </div>
        <div className="min-w-0 rounded bg-[#141414] border border-white/[0.04] px-2 py-1.5">
          <div className="flex min-w-0 items-center justify-between gap-2 text-[10px] text-white/55">
            <span className="shrink-0 whitespace-nowrap">XP Pokémon</span>
            <span
              title={accountReady ? (account?.pokemonXpText ?? '—') : '—'}
              className="min-w-0 flex-1 truncate text-right tabular-nums"
            >
              {compactPokemonXp(accountReady ? account?.pokemonXpText : undefined)}
            </span>
          </div>
          <progress
            max={100}
            value={accountReady ? (account?.pokemonXpPercent ?? 0) : 0}
            aria-label="XP do Pokémon"
            className="mt-1 h-1 w-full overflow-hidden rounded-full accent-sky-400"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 text-center">
        <div className="min-w-0 rounded bg-[#141414] border border-white/[0.04] px-2 py-1.5">
          <div
            title={accountReady ? (account?.xpPerHour ?? '—') : '—'}
            className="min-w-0 truncate text-xs font-semibold text-white tabular-nums"
          >
            {formatCompactMetric(accountReady ? account?.xpPerHour : undefined)}
          </div>
          <div className="flex justify-center" title="XP por hora">
            <PokeIdleXpIcon />
          </div>
        </div>
        <div className="min-w-0 rounded bg-[#141414] border border-white/[0.04] px-2 py-1.5">
          <div
            title={accountReady ? (account?.goldPerHour ?? '—') : '—'}
            className="min-w-0 truncate text-xs font-semibold text-white tabular-nums"
          >
            {formatCompactMetric(accountReady ? account?.goldPerHour : undefined)}
          </div>
          <div className="flex justify-center" title="Ouro por hora">
            <PokeIdleGoldIcon />
          </div>
        </div>
      </div>

      <div className="space-y-1">
        <div className="flex items-center justify-between text-[11px] text-white/60 tabular-nums">
          <span>
            {accountReady && account?.trainerLevel ? <>Treinador Nv {account.trainerLevel}</> : 'Nv —'}
          </span>
          <span>
            {accountReady && account?.xpPercent !== undefined ? <>{account.xpPercent.toFixed(1)}% XP</> : '—'}
          </span>
        </div>
        <progress
          max={100}
          value={accountReady ? (account?.xpPercent ?? 0) : 0}
          aria-label="XP do treinador"
          className="h-1.5 w-full overflow-hidden rounded-full accent-amber-400"
        />
      </div>
    </button>
  );
}

export function OverviewPage({ snapshot, onOpenAccount }: OverviewPageProps) {
  const detectedGameAccounts = snapshot.slots.reduce(
    (total, slot) => total + (snapshot.overview[slot.id]?.accounts.length ?? 0),
    0,
  );
  const expectedGameAccounts = snapshot.slots.reduce((total, slot) => {
    const overview = snapshot.overview[slot.id];
    return total + (overview ? (overview.isMulti ? 4 : 1) : 0);
  }, 0);
  const undetectedGameAccounts = Math.max(expectedGameAccounts - detectedGameAccounts, 0);
  const accountCards = snapshot.slots.flatMap<{
    key: string;
    slot: Slot;
    runtime: SlotRuntime | undefined;
    account?: SlotGameAccountInfo;
    isMulti: boolean;
  }>((slot) => {
    const runtime = snapshot.runtime[slot.id];
    const overview = snapshot.overview[slot.id];
    const accounts = overview?.accounts ?? [];

    if (overview?.isMulti) {
      const accountsByIndex = new Map(accounts.map((account) => [account.index, account]));
      return Array.from({ length: 4 }, (_, position) => {
        const index = position + 1;
        return {
          key: `${slot.id}:${index}`,
          slot,
          runtime,
          account: accountsByIndex.get(index) ?? { index, loading: true },
          isMulti: true,
        };
      });
    }

    if (accounts.length > 0) {
      return accounts.map((account) => ({
        key: `${slot.id}:${account.index}`,
        slot,
        runtime,
        account,
        isMulti: false,
      }));
    }

    return [
      {
        key: slot.id,
        slot,
        runtime,
        isMulti: false,
      },
    ];
  });

  return (
    <div className="h-full w-full flex flex-col gap-2 overflow-hidden">
      <div className="w-full aspect-[6.4/1] shrink-0 overflow-hidden rounded-md border border-white/[0.06] bg-[#141414]">
        <img src={bannerUrl} alt="Midgard" className="h-full w-full object-cover" />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-2 shrink-0">
        <div className="rounded-md bg-[#141414] border border-white/[0.06] p-4 flex items-center">
          <div className="w-full grid grid-cols-2 gap-4">
            <div className="flex flex-col items-center text-center" title="Contas do PokeIdle detectadas">
              <span className="h-8 w-8 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center mb-1.5">
                <Icon
                  icon="solar:users-group-rounded-bold-duotone"
                  className="w-[18px] h-[18px] text-emerald-400"
                />
              </span>
              <div className="text-xl font-semibold text-white">{detectedGameAccounts}</div>
            </div>
            <div
              className="flex flex-col items-center text-center"
              title="Painéis do Multi ainda não detectados"
            >
              <span className="h-8 w-8 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center mb-1.5">
                <Icon
                  icon="solar:users-group-rounded-bold-duotone"
                  className="w-[18px] h-[18px] text-white/40"
                />
              </span>
              <div className="text-xl font-semibold text-white">{undetectedGameAccounts}</div>
            </div>
          </div>
        </div>

        <div className="rounded-md bg-[#141414] border border-white/[0.06] p-4 flex items-center">
          <div className="w-full grid grid-cols-2 gap-4">
            <div className="flex flex-col items-center text-center">
              <span className="h-8 w-8 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center mb-1.5">
                <Icon icon="solar:server-square-bold-duotone" className="w-[18px] h-[18px] text-sky-400" />
              </span>
              <div className="relative inline-block text-xl font-semibold text-white tabular-nums">
                <TotalMetricValue kind="ram" />
                <span className="absolute left-full bottom-0.5 ml-1 text-xs text-white/45 font-normal whitespace-nowrap">
                  MB
                </span>
              </div>
            </div>
            <div className="flex flex-col items-center text-center">
              <span className="h-8 w-8 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center mb-1.5">
                <Icon icon="solar:cpu-bolt-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
              </span>
              <div className="relative inline-block text-xl font-semibold text-white tabular-nums">
                <TotalMetricValue kind="cpu" />
                <span className="absolute left-full bottom-0.5 ml-0.5 text-xs text-white/45 font-normal whitespace-nowrap">
                  %
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="flex-1 min-h-0 rounded-md bg-[#141414] border border-white/[0.06] p-4 overflow-hidden">
        {accountCards.length === 0 ? (
          <div className="flex h-full items-center justify-center text-xs text-white/40">
            Nenhuma conta cadastrada ainda.
          </div>
        ) : (
          <div className="grid h-full min-h-0 auto-rows-fr grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
            {accountCards.map((card) => (
              <OverviewAccountCard
                key={card.key}
                slot={card.slot}
                runtime={card.runtime}
                account={card.account}
                isMulti={card.isMulti}
                onOpenAccount={onOpenAccount}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
