import { Icon } from '@iconify/react';
import type { AppSnapshot, MetricsPoint } from '../../shared/types';

interface OverviewViewProps {
  snapshot: AppSnapshot;
  onOpenAccount: (slotId: string) => void;
  onAddAccount: () => void;
  onGoToAccounts: () => void;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function buildChartPath(points: MetricsPoint[], key: 'totalMemoryMB' | 'totalCpu', maxVal: number): string {
  if (points.length === 0) return '';
  if (points.length === 1) {
    const y = 100 - Math.min(100, (points[0][key] / maxVal) * 100);
    return `M 0 ${y} L 100 ${y}`;
  }
  return points
    .map((pt, idx) => {
      const x = (idx / (points.length - 1)) * 100;
      const y = 100 - Math.min(100, (pt[key] / maxVal) * 100);
      return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(2)} ${y.toFixed(2)}`;
    })
    .join(' ');
}

export function OverviewView({ snapshot, onOpenAccount, onAddAccount, onGoToAccounts }: OverviewViewProps) {
  const totalSlots = snapshot.slots.length;
  const onlineSlots = snapshot.slots.filter((s) => Boolean(snapshot.runtime[s.id]));
  const offlineCount = totalSlots - onlineSlots.length;

  const history = snapshot.metricsHistory;
  const maxMem = Math.max(512, ...history.map((p) => p.totalMemoryMB * 1.2));
  const memPath = buildChartPath(history, 'totalMemoryMB', maxMem);
  const cpuPath = buildChartPath(history, 'totalCpu', 100);

  return (
    <div className="h-full flex flex-col gap-2 overflow-hidden">
      {/* Top KPI Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-2 shrink-0">
        <div className="lg:col-span-7 rounded-md bg-[#141414] border border-white/[0.06] p-4 flex items-center">
          <div className="w-full grid grid-cols-3 gap-4">
            <div className="flex flex-col items-center text-center">
              <span
                title="Online / Total"
                className="h-8 w-8 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center mb-2"
              >
                <Icon icon="solar:layers-bold-duotone" className="w-[18px] h-[18px] text-white/75" />
              </span>
              <div className="text-2xl font-semibold text-white">
                {onlineSlots.length}
                <span className="text-white/35 text-lg font-normal"> / {totalSlots}</span>
              </div>
            </div>
            <div className="flex flex-col items-center text-center">
              <span
                title="Ativas"
                className="h-8 w-8 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center mb-2"
              >
                <Icon icon="solar:users-group-rounded-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
              </span>
              <div className="text-2xl font-semibold text-white">{onlineSlots.length}</div>
            </div>
            <div className="flex flex-col items-center text-center">
              <span
                title="Paradas"
                className="h-8 w-8 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center mb-2"
              >
                <Icon icon="solar:users-group-rounded-bold-duotone" className="w-[18px] h-[18px] text-white/40" />
              </span>
              <div className="text-2xl font-semibold text-white">{offlineCount}</div>
            </div>
          </div>
        </div>

        <div className="lg:col-span-5 rounded-md bg-[#141414] border border-white/[0.06] p-4 flex items-center">
          <div className="w-full grid grid-cols-3 gap-4">
            <div className="flex flex-col items-center text-center">
              <span
                title="RAM Total"
                className="h-8 w-8 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center mb-2"
              >
                <Icon icon="solar:server-square-bold-duotone" className="w-[18px] h-[18px] text-sky-400" />
              </span>
              <div className="text-2xl font-semibold text-white">
                {snapshot.totalMemoryMB}
                <span className="text-xs text-white/45 font-normal ml-1">MB</span>
              </div>
            </div>
            <div className="flex flex-col items-center text-center">
              <span
                title="CPU Total"
                className="h-8 w-8 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center mb-2"
              >
                <Icon icon="solar:cpu-bolt-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
              </span>
              <div className="text-2xl font-semibold text-white">
                {snapshot.totalCpu.toFixed(1)}
                <span className="text-xs text-white/45 font-normal ml-0.5">%</span>
              </div>
            </div>
            <div className="flex flex-col items-center text-center">
              <span
                title="Contas online"
                className="h-8 w-8 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center mb-2"
              >
                <Icon icon="solar:globe-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
              </span>
              <div className="text-2xl font-semibold text-white">{onlineSlots.length}</div>
            </div>
          </div>
        </div>
      </div>

      {/* Main Grid: Chart + Active Accounts + Activity Log */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 gap-2 items-stretch">
        <div className="lg:col-span-7 min-h-0 rounded-md bg-[#141414] border border-white/[0.06] p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between mb-3 shrink-0">
            <div>
              <div className="text-sm font-medium text-white">Atividade do Workspace</div>
              <div className="flex items-center gap-2 text-[11px] text-white/45 mt-0.5">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                Ao vivo · atualização a cada 3s
              </div>
            </div>
            <div className="flex items-center gap-3 text-[11px]">
              <span className="inline-flex items-center gap-1.5 text-white/75">
                <span className="h-2 w-2 rounded-full bg-sky-400" /> RAM ({snapshot.totalMemoryMB} MB)
              </span>
              <span className="inline-flex items-center gap-1.5 text-white/75">
                <span className="h-2 w-2 rounded-full bg-emerald-400" /> CPU ({snapshot.totalCpu.toFixed(1)}%)
              </span>
            </div>
          </div>

          <div className="relative flex-1 min-h-0 w-full rounded-md bg-[#0A0A0A]/70 border border-white/[0.04] p-3">
            {history.length > 0 ? (
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="w-full h-full overflow-visible">
                <defs>
                  <linearGradient id="memFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="rgba(56, 189, 248, 0.28)" />
                    <stop offset="100%" stopColor="rgba(56, 189, 248, 0)" />
                  </linearGradient>
                </defs>
                <path d={`${memPath} L 100 100 L 0 100 Z`} fill="url(#memFill)" />
                <path d={memPath} fill="none" stroke="#38bdf8" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
                <path d={cpuPath} fill="none" stroke="#34d399" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
              </svg>
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-white/35">
                Coletando métricas...
              </div>
            )}
          </div>
        </div>

        <div className="lg:col-span-5 min-h-0 flex flex-col gap-2">
          {/* Accounts list */}
          <div className="flex-1 min-h-0 rounded-md bg-[#141414] border border-white/[0.06] p-4 flex flex-col">
            <div className="flex items-center justify-between mb-2.5 shrink-0">
              <span className="text-sm font-medium text-white">Contas</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={onAddAccount}
                  title="Nova conta"
                  className="mg-btn-icon"
                >
                  <Icon icon="solar:user-plus-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
                </button>
                <button
                  type="button"
                  onClick={onGoToAccounts}
                  title="Gerenciar contas"
                  className="mg-btn-icon"
                >
                  <Icon icon="solar:tuning-2-bold-duotone" className="w-[18px] h-[18px] text-sky-400" />
                </button>
              </div>
            </div>

            {snapshot.slots.length === 0 ? (
              <div className="py-6 text-center text-xs text-white/40">
                Nenhuma conta cadastrada ainda.
              </div>
            ) : (
              <div className="flex-1 min-h-0 space-y-2 overflow-y-auto">
                {snapshot.slots.slice(0, 6).map((slot) => {
                  const rt = snapshot.runtime[slot.id];
                  const running = Boolean(rt);
                  return (
                    <button
                      key={slot.id}
                      type="button"
                      onClick={() => onOpenAccount(slot.id)}
                      className="w-full text-left rounded-md bg-[#0A0A0A]/70 hover:bg-[#0A0A0A] border border-white/[0.05] px-3 py-2.5 flex items-center justify-between transition-colors cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-white truncate">{slot.name}</div>
                        <div className="text-[11px] text-white/40 truncate">
                          {running ? `${rt.memoryMB} MB · ${rt.cpuPercent.toFixed(1)}% CPU` : slot.url}
                        </div>
                      </div>
                      <span
                        title={running ? 'Online' : 'Offline'}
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
          <div className="flex-1 min-h-0 rounded-md bg-[#141414] border border-white/[0.06] p-4 flex flex-col">
            <div className="flex items-center gap-2 text-sm font-medium text-white mb-2.5 shrink-0">
              <Icon icon="solar:history-bold-duotone" className="w-4 h-4 text-white/70" />
              Log de atividades
            </div>
            {snapshot.logs.length === 0 ? (
              <div className="py-4 text-center text-xs text-white/40">Sem eventos recentes.</div>
            ) : (
              <div className="flex-1 min-h-0 space-y-2 overflow-y-auto">
                {snapshot.logs.slice(0, 8).map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between text-xs py-1.5 border-b border-white/[0.04] last:border-0"
                  >
                    <div className="min-w-0 pr-2">
                      <span className="font-medium text-white">{item.slotName}</span>{' '}
                      <span className="text-white/50">· {item.message}</span>
                    </div>
                    <span className="shrink-0 text-[11px] text-white/35">{formatTime(item.timestamp)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Footer note */}
      <div className="shrink-0 flex items-center gap-2 text-[11px] text-white/35">
        <Icon icon="solar:shield-check-bold-duotone" className="w-4 h-4 text-emerald-400" />
        Sessões isoladas por conta · Anti-throttling ativo · Zero renderização em contas ocultas
      </div>
    </div>
  );
}
