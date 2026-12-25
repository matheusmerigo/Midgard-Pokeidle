import { Icon } from '@iconify/react';
import logoUrl from '../../../assets/logo.png';
import type { AppSnapshot } from '../../shared/types';
import { useTotalMetrics } from '../state/metricsStore';

interface WindowBarProps {
  snapshot: AppSnapshot;
  maximized?: boolean;
}

export function WindowBar({ snapshot, maximized = false }: WindowBarProps) {
  const metrics = useTotalMetrics();
  const runningCount = snapshot.slots.filter((s) => Boolean(snapshot.runtime[s.id])).length;

  return (
    <div className="h-8 shrink-0 flex items-center justify-between gap-2 select-none app-drag">
      <div className="flex items-center pl-[11px] shrink-0">
        <img src={logoUrl} alt="Midgard" className="h-[18px] w-auto object-contain" />
      </div>

      <div className="flex items-center gap-1.5 shrink-0 app-no-drag">
        <div className="h-8 flex items-center gap-1.5 rounded-md bg-[#1A1A1A] border border-white/[0.08] px-2.5 text-xs text-white/85 tabular-nums">
          <Icon
            icon="solar:users-group-rounded-bold-duotone"
            className={`w-4 h-4 shrink-0 ${runningCount > 0 ? 'text-emerald-400' : 'text-white/40'}`}
          />
          <strong className="text-white font-medium min-w-[14px] text-center">{runningCount}</strong>
        </div>

        <div className="hidden sm:flex h-8 items-center gap-2 rounded-md bg-[#1A1A1A] border border-white/[0.08] px-2.5 text-xs text-white/70 tabular-nums">
          <span className="inline-flex items-center gap-1.5">
            <Icon icon="solar:cpu-bolt-bold-duotone" className="w-4 h-4 shrink-0 text-emerald-400" />
            <strong className="text-white font-medium w-[34px] text-right">
              {metrics.totalCpu.toFixed(1)}%
            </strong>
          </span>
          <span className="text-white/20">|</span>
          <span className="inline-flex items-center gap-1.5">
            <Icon icon="solar:server-square-bold-duotone" className="w-4 h-4 shrink-0 text-sky-400" />
            <strong className="text-white font-medium w-[50px] text-right">{metrics.totalMemoryMB} MB</strong>
          </span>
        </div>

        <div className="h-4 w-px bg-white/[0.08] mx-1" />

        <button
          type="button"
          onClick={() => void window.midgard.winMinimize()}
          className="w-8 h-8 rounded-md flex items-center justify-center text-white/60 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer active:scale-95"
        >
          <Icon icon="solar:minus-bold-duotone" className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => void window.midgard.winMaximize()}
          className="w-8 h-8 rounded-md flex items-center justify-center text-white/60 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer active:scale-95"
        >
          <Icon
            icon={maximized ? 'solar:minimize-bold-duotone' : 'solar:full-screen-bold-duotone'}
            className="w-4 h-4"
          />
        </button>

        <button
          type="button"
          onClick={() => void window.midgard.winClose()}
          className="w-8 h-8 rounded-md flex items-center justify-center text-white/60 hover:text-rose-400 hover:bg-white/[0.06] transition-colors cursor-pointer active:scale-95"
        >
          <Icon icon="solar:close-bold-duotone" className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
