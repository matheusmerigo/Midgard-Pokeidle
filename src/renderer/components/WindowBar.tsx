import { Icon } from '@iconify/react';
import type { AppSnapshot } from '../../shared/types';
import logoUrl from '../../../assets/logo.png';

interface WindowBarProps {
  snapshot: AppSnapshot;
  maximized?: boolean;
}

export function WindowBar({ snapshot, maximized = false }: WindowBarProps) {
  const runningCount = snapshot.slots.filter((s) => Boolean(snapshot.runtime[s.id])).length;

  return (
    <div className="h-8 shrink-0 flex items-center justify-between gap-2 select-none app-drag">
      <div className="flex items-center pl-[11px] shrink-0">
        <img src={logoUrl} alt="Midgard" className="h-[18px] w-auto object-contain" />
      </div>

      <div className="flex items-center gap-1.5 shrink-0 app-no-drag">
        <div
          title={`Contas ativas: ${runningCount}`}
          className="h-8 flex items-center gap-1.5 rounded-md bg-[#1A1A1A] border border-white/[0.08] px-2.5 text-xs text-white/85 tabular-nums"
        >
          <Icon
            icon="solar:users-group-rounded-bold-duotone"
            className={`w-4 h-4 shrink-0 ${runningCount > 0 ? 'text-emerald-400' : 'text-white/40'}`}
          />
          <strong className="text-white font-medium min-w-[14px] text-center">{runningCount}</strong>
        </div>

        <div className="hidden sm:flex h-8 items-center gap-2 rounded-md bg-[#1A1A1A] border border-white/[0.08] px-2.5 text-xs text-white/70 tabular-nums">
          <span title="CPU Total" className="inline-flex items-center gap-1.5">
            <Icon icon="solar:cpu-bolt-bold-duotone" className="w-4 h-4 shrink-0 text-emerald-400" />
            <strong className="text-white font-medium w-[34px] text-right">{snapshot.totalCpu.toFixed(1)}%</strong>
          </span>
          <span className="text-white/20">|</span>
          <span title="RAM Total" className="inline-flex items-center gap-1.5">
            <Icon icon="solar:server-square-bold-duotone" className="w-4 h-4 shrink-0 text-sky-400" />
            <strong className="text-white font-medium w-[50px] text-right">{snapshot.totalMemoryMB} MB</strong>
          </span>
        </div>

        <div className="h-8 rounded-md bg-[#1A1A1A] border border-white/[0.08] px-0.5 flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => void window.midgard.winMinimize()}
            title="Minimizar"
            className="w-7 h-7 rounded flex items-center justify-center text-white/55 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer active:scale-95"
          >
            <Icon icon="solar:minus-square-bold-duotone" className="w-[22px] h-[22px]" />
          </button>

          <button
            type="button"
            onClick={() => void window.midgard.winMaximize()}
            title={maximized ? 'Restaurar' : 'Maximizar'}
            className="w-7 h-7 rounded flex items-center justify-center text-white/55 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer active:scale-95"
          >
            <Icon
              icon={
                maximized
                  ? 'solar:minimize-square-minimalistic-bold-duotone'
                  : 'solar:full-screen-square-bold-duotone'
              }
              className="w-[22px] h-[22px]"
            />
          </button>

          <button
            type="button"
            onClick={() => void window.midgard.winClose()}
            title="Fechar"
            className="w-7 h-7 rounded flex items-center justify-center text-white/55 hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer active:scale-95"
          >
            <Icon icon="solar:close-square-bold-duotone" className="w-[22px] h-[22px]" />
          </button>
        </div>
      </div>
    </div>
  );
}
