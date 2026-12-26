import { Icon } from '@iconify/react';
import type { AppSnapshot, SlotMetrics } from '../../shared/types';
import { useSlotMetrics, useTotalMetrics } from '../state/metricsStore';

function TotalMetricValue({ kind }: { kind: 'ram' | 'cpu' }) {
  const metrics = useTotalMetrics();
  return <>{kind === 'ram' ? metrics.totalMemoryMB : metrics.totalCpu.toFixed(1)}</>;
}

function SlotFooterMetrics({ slotId, fallback }: { slotId: string; fallback: SlotMetrics }) {
  const slotMetric = useSlotMetrics(slotId) ?? fallback;
  return (
    <>
      <span className="inline-flex items-center gap-1">
        <Icon icon="solar:cpu-bolt-bold-duotone" className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
        <span>{slotMetric.cpuPercent.toFixed(1)}%</span>
      </span>
      <span className="inline-flex items-center gap-1">
        <Icon icon="solar:server-square-bold-duotone" className="w-3.5 h-3.5 text-sky-400 shrink-0" />
        <span>{slotMetric.memoryMB} MB</span>
      </span>
    </>
  );
}

function formatSessionDuration(startedAt?: number): string {
  if (!startedAt) return '—';
  const mins = Math.max(0, Math.floor((Date.now() - startedAt) / 60_000));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${h}h ${String(m).padStart(2, '0')}min`;
}

interface OverviewPageProps {
  snapshot: AppSnapshot;
  onOpenAccount: (slotId: string) => void;
}

export function OverviewPage({ snapshot, onOpenAccount }: OverviewPageProps) {
  const totalSlots = snapshot.slots.length;
  const onlineSlots = snapshot.slots.filter((s) => Boolean(snapshot.runtime[s.id]));
  const offlineCount = totalSlots - onlineSlots.length;

  return (
    <div className="h-full w-full flex flex-col gap-2 overflow-hidden">
      {/* Top KPI Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-2 shrink-0">
        <div className="rounded-md bg-[#141414] border border-white/[0.06] p-4 flex items-center">
          <div className="w-full grid grid-cols-3 gap-4">
            <div className="flex flex-col items-center text-center">
              <span className="h-8 w-8 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center mb-1.5">
                <Icon icon="solar:layers-bold-duotone" className="w-[18px] h-[18px] text-white/75" />
              </span>
              <div className="relative inline-block text-xl font-semibold text-white tabular-nums">
                {onlineSlots.length}
                <span className="absolute left-full bottom-0.5 ml-1 text-white/35 text-sm font-normal whitespace-nowrap">
                  / {totalSlots}
                </span>
              </div>
            </div>
            <div className="flex flex-col items-center text-center">
              <span className="h-8 w-8 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center mb-1.5">
                <Icon
                  icon="solar:users-group-rounded-bold-duotone"
                  className="w-[18px] h-[18px] text-emerald-400"
                />
              </span>
              <div className="text-xl font-semibold text-white">{onlineSlots.length}</div>
            </div>
            <div className="flex flex-col items-center text-center">
              <span className="h-8 w-8 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center mb-1.5">
                <Icon
                  icon="solar:users-group-rounded-bold-duotone"
                  className="w-[18px] h-[18px] text-white/40"
                />
              </span>
              <div className="text-xl font-semibold text-white">{offlineCount}</div>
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

      {/* Accounts 4-column Grid */}
      <div className="flex-1 min-h-0 rounded-md bg-[#141414] border border-white/[0.06] p-4 flex flex-col">
        {snapshot.slots.length === 0 ? (
          <div className="flex-1 flex items-center justify-center text-xs text-white/40">
            Nenhuma conta cadastrada ainda.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 overflow-y-auto pr-0.5 content-start">
            {snapshot.slots.map((slot) => {
              const rt = snapshot.runtime[slot.id];
              const running = Boolean(rt);
              const info = snapshot.overview?.[slot.id];
              const xpPct = info?.xpPercent ?? 0;
              return (
                <button
                  key={slot.id}
                  type="button"
                  onClick={() => onOpenAccount(slot.id)}
                  className="rounded-md bg-[#0A0A0A]/80 hover:bg-[#0A0A0A] border border-white/[0.06] hover:border-white/[0.14] p-3 flex flex-col gap-2.5 text-left transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`h-2 w-2 rounded-full shrink-0 ${
                        running ? 'bg-emerald-400' : 'bg-white/25'
                      }`}
                    />
                    <span className="text-xs font-semibold text-white truncate">{slot.name}</span>
                  </div>

                  <div className="h-24 rounded-md bg-[#141414] border border-white/[0.05] flex items-center justify-center overflow-hidden">
                    {running && info?.pokemonSprite ? (
                      <img
                        src={info.pokemonSprite}
                        alt={info.pokemonName ?? ''}
                        className="h-16 w-16 object-contain [image-rendering:pixelated]"
                      />
                    ) : (
                      <Icon
                        icon={running ? 'solar:layers-bold-duotone' : 'solar:power-bold-duotone'}
                        className={`w-7 h-7 ${running ? 'text-white/20' : 'text-white/15'}`}
                      />
                    )}
                  </div>

                  <div className="text-[11px] font-medium text-white/80 truncate text-center">
                    {running && info?.pokemonName
                      ? info.pokemonLevel
                        ? `${info.pokemonName} · Nv ${info.pokemonLevel}`
                        : info.pokemonName
                      : '—'}
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-center">
                    <div className="rounded bg-[#141414] border border-white/[0.04] px-2 py-1">
                      <div className="text-[11px] font-semibold text-white tabular-nums truncate">
                        {running && info?.xpPerHour ? info.xpPerHour : '—'}
                      </div>
                      <div className="text-[10px] text-white/40">XP/h</div>
                    </div>
                    <div className="rounded bg-[#141414] border border-white/[0.04] px-2 py-1">
                      <div className="text-[11px] font-semibold text-white tabular-nums truncate">
                        {running && info?.goldPerHour ? info.goldPerHour : '—'}
                      </div>
                      <div className="text-[10px] text-white/40">Ouro/h</div>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px] text-white/60 tabular-nums">
                      <span>{info?.trainerLevel ? `Nv ${info.trainerLevel}` : 'Nv —'}</span>
                      <span>{info?.xpPercent !== undefined ? `${xpPct}%` : '—'}</span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-white/[0.08] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-amber-400 transition-all"
                        style={{ width: `${running ? xpPct : 0}%` }}
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[10px] text-white/55 tabular-nums pt-0.5">
                    <span className="inline-flex items-center gap-1">
                      <Icon
                        icon="solar:clock-circle-bold-duotone"
                        className="w-3.5 h-3.5 text-white/45 shrink-0"
                      />
                      <span>{running ? formatSessionDuration(info?.startedAt) : 'Inativa'}</span>
                    </span>
                    {running && rt && (
                      <div className="flex items-center gap-2.5">
                        <SlotFooterMetrics slotId={slot.id} fallback={rt} />
                      </div>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
