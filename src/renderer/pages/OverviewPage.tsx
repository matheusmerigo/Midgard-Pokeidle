import { Icon } from '@iconify/react';
import bannerUrl from '../../../assets/banner.png';
import type { AppSnapshot, Slot, SlotGameAccountInfo, SlotRuntime } from '../../shared/types';
import { useTotalMetrics } from '../state/metricsStore';

function TotalMetricValue({ kind }: { kind: 'ram' | 'cpu' }) {
  const metrics = useTotalMetrics();
  return <>{kind === 'ram' ? metrics.totalMemoryMB : metrics.totalCpu.toFixed(1)}</>;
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
  if (!value) return '—';
  return value
    .replace(/[\d][\d.,]*/g, (raw) => {
      const parsed = Number(raw.replace(/\D/g, ''));
      if (!Number.isFinite(parsed)) return raw;
      return new Intl.NumberFormat('pt-BR', {
        notation: 'compact',
        compactDisplay: 'short',
        maximumFractionDigits: 1,
      }).format(parsed);
    })
    .replace(/\s*xp\s*$/i, '')
    .trim();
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
                  className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[9px] font-medium text-white/60"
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
                  className="rounded border border-white/[0.07] px-1.5 py-0.5 text-[9px] text-white/50"
                >
                  {detail}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {accountReady && account?.pokemonName && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div className="min-w-0 rounded bg-[#141414] border border-white/[0.04] px-2 py-1.5">
            <div className="flex justify-between gap-2 text-[10px] text-white/55">
              <span>Vida</span>
              <span className="truncate tabular-nums">{account.pokemonHpText ?? '—'}</span>
            </div>
            <progress
              max={100}
              value={account.pokemonHpPercent ?? 0}
              aria-label="Vida do Pokémon"
              className="mt-1 h-1 w-full overflow-hidden rounded-full accent-emerald-400"
            />
          </div>
          <div className="min-w-0 rounded bg-[#141414] border border-white/[0.04] px-2 py-1.5">
            <div className="flex justify-between gap-2 text-[10px] text-white/55">
              <span>XP Pokémon</span>
              <span title={account.pokemonXpText ?? '—'} className="truncate tabular-nums">
                {compactPokemonXp(account.pokemonXpText)}
              </span>
            </div>
            <progress
              max={100}
              value={account.pokemonXpPercent ?? 0}
              aria-label="XP do Pokémon"
              className="mt-1 h-1 w-full overflow-hidden rounded-full accent-sky-400"
            />
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2 text-center">
        <div className="rounded bg-[#141414] border border-white/[0.04] px-2 py-1.5">
          <div className="truncate text-xs font-semibold text-white tabular-nums">
            {accountReady ? (account?.xpPerHour ?? '—') : '—'}
          </div>
          <div className="text-[10px] text-white/40">XP/h</div>
        </div>
        <div className="rounded bg-[#141414] border border-white/[0.04] px-2 py-1.5">
          <div className="truncate text-xs font-semibold text-white tabular-nums">
            {accountReady ? (account?.goldPerHour ?? '—') : '—'}
          </div>
          <div className="text-[10px] text-white/40">Ouro/h</div>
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
