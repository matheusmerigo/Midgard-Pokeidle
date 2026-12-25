import { Icon } from '@iconify/react';
import type { AppSnapshot } from '../../shared/types';
import avatarUrl from '../../../assets/avatar.png';

interface TopbarProps {
  snapshot: AppSnapshot;
  onToggleMuteAll: () => void;
}

export function Topbar({ snapshot, onToggleMuteAll }: TopbarProps) {
  const runningCount = snapshot.slots.filter((s) => Boolean(snapshot.runtime[s.id])).length;

  return (
    <header className="h-12 shrink-0 rounded-md border border-white/[0.06] bg-[#141414]/90 pl-0 pr-3 flex items-center justify-between select-none shadow-lg shadow-black/20">
      <div className="w-[38px] h-full flex items-center justify-center shrink-0">
        <img src={avatarUrl} alt="Midgard" className="w-8 h-8 rounded object-contain" />
      </div>

      <div className="flex items-center gap-2">
        <div
          title={`Contas ativas: ${runningCount}`}
          className="h-8 flex items-center gap-1.5 rounded-md bg-[#1A1A1A] border border-white/[0.08] px-2.5 text-xs text-white/85"
        >
          <Icon
            icon="solar:users-group-rounded-bold-duotone"
            className={`w-4 h-4 ${runningCount > 0 ? 'text-emerald-400' : 'text-white/40'}`}
          />
          <strong className="text-white font-medium">{runningCount}</strong>
        </div>

        <div className="hidden sm:flex h-8 items-center gap-2.5 rounded-md bg-[#1A1A1A] border border-white/[0.08] px-3 text-xs text-white/70">
          <span title="CPU Total" className="inline-flex items-center gap-1.5">
            <Icon icon="solar:cpu-bolt-bold-duotone" className="w-4 h-4 text-emerald-400" />
            <strong className="text-white font-medium">{snapshot.totalCpu.toFixed(1)}%</strong>
          </span>
          <span className="text-white/20">|</span>
          <span title="RAM Total" className="inline-flex items-center gap-1.5">
            <Icon icon="solar:server-square-bold-duotone" className="w-4 h-4 text-sky-400" />
            <strong className="text-white font-medium">{snapshot.totalMemoryMB} MB</strong>
          </span>
        </div>

        <button
          type="button"
          onClick={onToggleMuteAll}
          title={snapshot.settings.muteAll ? 'Ativar som global' : 'Silenciar todas as contas'}
          className={`mg-btn-icon ${snapshot.settings.muteAll ? 'mg-btn-active' : ''}`}
        >
          {snapshot.settings.muteAll ? (
            <Icon icon="solar:volume-cross-bold-duotone" className="w-[18px] h-[18px]" />
          ) : (
            <Icon icon="solar:volume-loud-bold-duotone" className="w-[18px] h-[18px]" />
          )}
        </button>
      </div>
    </header>
  );
}
