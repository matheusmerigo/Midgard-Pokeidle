import { Icon } from '@iconify/react';
import logoUrl from '../../../assets/brand/logo.png';

interface WindowBarProps {
  maximized?: boolean;
}

export function WindowBar({ maximized = false }: WindowBarProps) {
  return (
    <div className="h-8 shrink-0 flex items-center justify-between gap-2 select-none app-drag">
      <div className="flex items-center pl-[10px] shrink-0">
        <img src={logoUrl} alt="Midgard" className="h-[22px] w-auto object-contain" />
      </div>

      <div className="flex items-center gap-1.5 shrink-0 app-no-drag">
        <button
          type="button"
          onClick={() => void window.midgard.winMinimize()}
          className="w-8 h-8 rounded-lg flex items-center justify-center text-white/60 hover:text-white hover:bg-white/[0.06] transition-all duration-150 ease-out cursor-pointer active:scale-[0.96]"
        >
          <Icon icon="solar:minus-bold-duotone" className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => void window.midgard.winMaximize()}
          className="w-8 h-8 rounded-lg flex items-center justify-center text-white/60 hover:text-white hover:bg-white/[0.06] transition-all duration-150 ease-out cursor-pointer active:scale-[0.96]"
        >
          <Icon
            icon={maximized ? 'solar:minimize-bold-duotone' : 'solar:full-screen-bold-duotone'}
            className="w-4 h-4"
          />
        </button>

        <button
          type="button"
          onClick={() => void window.midgard.winClose()}
          className="w-8 h-8 rounded-lg flex items-center justify-center text-white/60 hover:text-rose-400 hover:bg-white/[0.06] transition-all duration-150 ease-out cursor-pointer active:scale-[0.96]"
        >
          <Icon icon="solar:close-bold-duotone" className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
