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

function PokeIdleXpBar({
  value,
  text,
  tooltip,
  label,
}: {
  value?: number;
  text?: string;
  tooltip?: string;
  label: string;
}) {
  const hasValue = Number.isFinite(value);
  const percent = hasValue ? Math.max(0, Math.min(100, value ?? 0)) : 0;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={hasValue ? percent : undefined}
      title={tooltip}
      className="mg-poke-xp-bar"
    >
      <div className="mg-poke-xp-bar__fill" style={{ width: `${percent}%` }} />
      <span className="mg-poke-xp-bar__text">
        {text || (hasValue ? `${percent.toFixed(2).replace('.', ',')}%` : '—')}
      </span>
    </div>
  );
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

function tierFromCuts(value: number, cuts: number[]): number {
  return 1 + cuts.filter((cut) => value >= cut).length;
}

function pokemonProfilePlates(account?: SlotGameAccountInfo) {
  const potential = account?.pokemonPotential?.trim().match(/^P([1-5])$/i);
  const quality = account?.pokemonQuality?.trim().match(/^Q\s*([\d.,]+)$/i);
  const iv = account?.pokemonIv?.trim().match(/^IV\s*(\d+)$/i);
  const plates: { label: string; value: string; suffix?: string; tier: number }[] = [];

  const potentialValue = potential?.[1];
  const qualityValue = quality?.[1];
  const ivValue = iv?.[1];

  if (potentialValue)
    plates.push({ label: 'Potência', value: `P${potentialValue}`, tier: Number(potentialValue) });
  if (qualityValue) {
    const parsed = parseQuality(account?.pokemonQuality ?? '');
    if (parsed !== undefined)
      plates.push({ label: 'Qualidade', value: qualityValue, tier: qualityTier(parsed) });
  }
  if (ivValue) {
    const total = Number(ivValue);
    const percentile = Math.max(0, Math.min(1, (total - 6) / 186));
    plates.push({
      label: 'IV somado',
      value: ivValue,
      suffix: '/192',
      tier: tierFromCuts(percentile, [0.5, 0.7, 0.85, 0.95]),
    });
  }

  return plates;
}

function hasDisplayedValue(value?: string): boolean {
  return Boolean(value?.trim() && value.trim() !== '—');
}

function isCompleteOverviewAccount(account: SlotGameAccountInfo): boolean {
  return (
    !account.loading &&
    hasDisplayedValue(account.trainerName) &&
    hasDisplayedValue(account.trainerSprite) &&
    Number.isSafeInteger(account.trainerLevel) &&
    (account.trainerLevel ?? 0) > 0 &&
    Number.isFinite(account.xpPercent) &&
    hasDisplayedValue(account.trainerXpText) &&
    hasDisplayedValue(account.pokemonName) &&
    hasDisplayedValue(account.pokemonSprite) &&
    Number.isSafeInteger(account.pokemonLevel) &&
    (account.pokemonLevel ?? 0) > 0 &&
    Number.isFinite(account.pokemonXpPercent) &&
    hasDisplayedValue(account.pokemonXpText) &&
    pokemonProfilePlates(account).length === 3 &&
    hasDisplayedValue(account.xpPerHour) &&
    hasDisplayedValue(account.goldPerHour)
  );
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
  const profilePlates = accountReady ? pokemonProfilePlates(account) : [];

  return (
    <button
      type="button"
      onClick={() => onOpenAccount(slot.id)}
      className="h-full min-h-0 overflow-hidden rounded-md bg-[#0A0A0A]/80 hover:bg-[#0A0A0A] border border-white/[0.06] hover:border-white/[0.14] p-2.5 flex flex-col gap-2 text-left transition-colors cursor-pointer"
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

      <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-md border border-white/[0.05] bg-[#141414] p-1.5">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-md bg-[#0A0A0A]/70">
          {accountReady && account?.trainerSprite ? (
            <img
              src={account.trainerSprite}
              alt={account.trainerName ?? 'Treinador'}
              className="h-11 w-11 object-contain [image-rendering:pixelated]"
            />
          ) : (
            <Icon icon="solar:user-circle-bold-duotone" className="h-7 w-7 text-white/25" />
          )}
        </div>
        <div className="max-w-full truncate text-center text-sm font-semibold text-white">
          {accountReady && account?.trainerName ? account.trainerName : '—'}
          {accountReady && account?.trainerLevel ? <> · Nv {account.trainerLevel}</> : null}
        </div>
        <div className="w-full min-w-0 px-1">
          <PokeIdleXpBar
            value={accountReady ? account?.xpPercent : undefined}
            text={accountReady ? account?.trainerXpText : undefined}
            tooltip={accountReady ? account?.trainerXpTooltip : undefined}
            label="XP do treinador"
          />
        </div>
      </div>

      <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-md bg-[#141414] border border-white/[0.05] p-1.5">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-md bg-[#0A0A0A]/70">
          {accountReady && account?.pokemonSprite ? (
            <img
              src={account.pokemonSprite}
              alt={account.pokemonName ?? ''}
              className="h-11 w-11 object-contain [image-rendering:pixelated]"
            />
          ) : (
            <Icon icon="solar:gallery-bold-duotone" className="h-7 w-7 text-white/25" />
          )}
        </div>
        <div className="max-w-full truncate text-center text-sm font-semibold text-white">
          {accountReady && account?.pokemonName ? (
            <>
              {account.pokemonName}
              {account.pokemonLevel ? <> · Nv {account.pokemonLevel}</> : null}
            </>
          ) : (
            '—'
          )}
        </div>
        <div className="w-full min-w-0 px-1">
          <PokeIdleXpBar
            value={accountReady ? account?.pokemonXpPercent : undefined}
            text={accountReady ? account?.pokemonXpText : undefined}
            label="XP do Pokémon"
          />
        </div>
      </div>

      {profilePlates.length > 0 && (
        <div className="grid min-w-0 grid-cols-3 gap-1.5">
          {profilePlates.map((plate) => (
            <div
              key={plate.label}
              className={`mg-poke-plate t${plate.tier}`}
              title={`${plate.label}: ${plate.value}${plate.suffix ?? ''}`}
            >
              <small>{plate.label}</small>
              <b>
                {plate.value}
                {plate.suffix && <small>{plate.suffix}</small>}
              </b>
            </div>
          ))}
        </div>
      )}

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
    </button>
  );
}

export function OverviewPage({ snapshot, onOpenAccount }: OverviewPageProps) {
  const detectedGameAccounts = snapshot.slots.reduce(
    (total, slot) =>
      total + (snapshot.overview[slot.id]?.accounts.filter(isCompleteOverviewAccount).length ?? 0),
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
    const accounts = overview?.accounts.filter(isCompleteOverviewAccount) ?? [];

    if (overview?.isMulti) {
      return accounts.map((account) => ({
        key: `${slot.id}:${account.index}`,
        slot,
        runtime,
        account,
        isMulti: true,
      }));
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

    return [];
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
        {snapshot.slots.length === 0 ? (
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
