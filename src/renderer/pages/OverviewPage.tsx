import { Icon } from '@iconify/react';
import type { AppSnapshot } from '../../shared/types';
import { useSlotMetrics, useTotalMetrics } from '../state/metricsStore';
import type { SlotMetrics } from '../../shared/types';

function TotalMetricValue({ kind }: { kind: 'ram' | 'cpu' }) {
  const metrics = useTotalMetrics();
  return <>{kind === 'ram' ? metrics.totalMemoryMB : metrics.totalCpu.toFixed(1)}</>;
}

function SlotMetricSubtitle({ slotId, fallback }: { slotId: string; fallback: SlotMetrics }) {
  const slotMetric = useSlotMetrics(slotId) ?? fallback;
  return <>{`${slotMetric.memoryMB} MB · ${slotMetric.cpuPercent.toFixed(1)}% CPU`}</>;
}

interface OverviewPageProps {
  snapshot: AppSnapshot;
  onOpenAccount: (slotId: string) => void;
  onAddAccount: () => void;
  onGoToAccounts: () => void;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function OverviewPage({ snapshot, onOpenAccount, onAddAccount, onGoToAccounts }: OverviewPageProps) {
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
              <span
                className="h-8 w-8 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center mb-1.5"
              >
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
              <span
                className="h-8 w-8 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center mb-1.5"
              >
                <Icon icon="solar:users-group-rounded-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
              </span>
              <div className="text-xl font-semibold text-white">{onlineSlots.length}</div>
            </div>
            <div className="flex flex-col items-center text-center">
              <span
                className="h-8 w-8 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center mb-1.5"
              >
                <Icon icon="solar:users-group-rounded-bold-duotone" className="w-[18px] h-[18px] text-white/40" />
              </span>
              <div className="text-xl font-semibold text-white">{offlineCount}</div>
            </div>
          </div>
        </div>

        <div className="rounded-md bg-[#141414] border border-white/[0.06] p-4 flex items-center">
          <div className="w-full grid grid-cols-3 gap-4">
            <div className="flex flex-col items-center text-center">
              <span
                className="h-8 w-8 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center mb-1.5"
              >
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
              <span
                className="h-8 w-8 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center mb-1.5"
              >
                <Icon icon="solar:cpu-bolt-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
              </span>
              <div className="relative inline-block text-xl font-semibold text-white tabular-nums">
                <TotalMetricValue kind="cpu" />
                <span className="absolute left-full bottom-0.5 ml-0.5 text-xs text-white/45 font-normal whitespace-nowrap">
                  %
                </span>
              </div>
            </div>
            <div className="flex flex-col items-center text-center">
              <span
                className="h-8 w-8 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center mb-1.5"
              >
                <Icon icon="solar:globe-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
              </span>
              <div className="text-xl font-semibold text-white">{onlineSlots.length}</div>
            </div>
          </div>
        </div>
      </div>

      {/* Main Grid: Accounts + Activity Log */}
      <div className="h-[304px] max-h-[calc(100%-108px)] min-h-0 grid grid-cols-1 lg:grid-cols-2 gap-2 items-stretch">
        {/* Accounts list */}
        <div className="min-h-0 rounded-md bg-[#141414] border border-white/[0.06] p-4 flex flex-col">
          <div className={`flex items-center justify-between h-8 mb-3 shrink-0 ${snapshot.slots.length > 4 ? 'pr-1' : ''}`}>
            <div className="flex items-center gap-2 text-sm font-medium text-white">
              <Icon icon="solar:users-group-rounded-bold-duotone" className="w-4 h-4 text-white/70" />
              Contas
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onAddAccount}
                className="mg-btn-icon"
              >
                <Icon icon="solar:user-plus-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
              </button>
              <button
                type="button"
                onClick={onGoToAccounts}
                className="mg-btn-icon"
              >
                <Icon icon="solar:tuning-2-bold-duotone" className="w-[18px] h-[18px] text-sky-400" />
              </button>
            </div>
          </div>

          {snapshot.slots.length === 0 ? (
            <div className="flex-1 flex items-center justify-center text-xs text-white/40">
              Nenhuma conta cadastrada ainda.
            </div>
          ) : (
            <div className={`flex-1 min-h-0 space-y-1.5 overflow-y-auto ${snapshot.slots.length > 4 ? 'pr-1' : ''}`}>
              {snapshot.slots.map((slot) => {
                const rt = snapshot.runtime[slot.id];
                const running = Boolean(rt);
                return (
                  <button
                    key={slot.id}
                    type="button"
                    onClick={() => onOpenAccount(slot.id)}
                    className="w-full h-[52px] shrink-0 text-left rounded-md bg-[#0A0A0A]/70 hover:bg-[#0A0A0A] border border-white/[0.05] px-3 flex items-center justify-between transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-white truncate">{slot.name}</div>
                      <div className="text-[11px] text-white/40 truncate">
                        {running && rt ? <SlotMetricSubtitle slotId={slot.id} fallback={rt} /> : slot.url}
                      </div>
                    </div>
                    <span
                      className={`h-2 w-2 rounded-full shrink-0 ${
                        running ? 'bg-emerald-400' : 'bg-white/25'
                      }`}
                    />
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Activity Log */}
        <div className="min-h-0 rounded-md bg-[#141414] border border-white/[0.06] p-4 flex flex-col">
          <div className="h-8 flex items-center gap-2 text-sm font-medium text-white mb-3 shrink-0">
            <Icon icon="solar:history-bold-duotone" className="w-4 h-4 text-white/70" />
            Log de atividades
          </div>
          {snapshot.logs.length === 0 ? (
            <div className="flex-1 flex items-center justify-center text-xs text-white/40">
              Sem eventos recentes.
            </div>
          ) : (
            <div className="flex-1 min-h-0 divide-y divide-white/[0.04] overflow-y-auto pr-1">
              {snapshot.logs.slice(0, 20).map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between text-xs py-2 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0 pr-2">
                    <span className="font-medium text-white">{item.slotName}</span>{' '}
                    <span className="text-white/50">· {item.message}</span>
                  </div>
                  <span className="shrink-0 text-[11px] text-white/35 tabular-nums">{formatTime(item.timestamp)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
