import { Icon } from '@iconify/react';
import type { AppSnapshot, EcoMode, NavPage, Slot } from '../../shared/types';

interface SidebarProps {
  snapshot: AppSnapshot;
  activePage: NavPage;
  activeSlot: Slot | null;
  onNavigate: (page: NavPage) => void;
}

const TOP_ITEMS: { id: NavPage; label: string; icon: string }[] = [
  { id: 'overview', label: 'Overview', icon: 'solar:chart-2-bold-duotone' },
  { id: 'workspace', label: 'Workspace (Jogos)', icon: 'solar:gamepad-bold-duotone' },
  { id: 'streams', label: 'Lives e Conexões', icon: 'solar:clapperboard-play-bold-duotone' },
];

const ECO_ORDER: EcoMode[] = ['normal', 'eco'];

export function Sidebar({ snapshot, activePage, activeSlot, onNavigate }: SidebarProps) {
  const isGroupScope = activePage !== 'workspace';
  const groupSlots = snapshot.slots;

  const refEco: EcoMode = isGroupScope
    ? groupSlots.length > 0 && groupSlots.every((s) => s.ecoMode === 'eco')
      ? 'eco'
      : 'normal'
    : (activeSlot?.ecoMode ?? 'eco');

  const handleCycleEco = () => {
    if (isGroupScope) {
      const nextEco = ECO_ORDER[(ECO_ORDER.indexOf(refEco) + 1) % ECO_ORDER.length];
      for (const s of groupSlots) {
        if (s.ecoMode !== nextEco) {
          void window.midgard.updateSlot(s.id, { ecoMode: nextEco });
        }
      }
      return;
    }
    if (activeSlot) void window.midgard.cycleEcoMode(activeSlot.id);
  };

  const hasTargets = isGroupScope ? groupSlots.length > 0 : Boolean(activeSlot);

  return (
    <aside className="w-12 shrink-0 rounded-md bg-[#0E0E0E] border border-white/[0.05] p-1 flex flex-col justify-between select-none">
      <div className="min-h-0 flex flex-col gap-2">
        <nav className="flex flex-col items-center gap-1 w-full">
          {TOP_ITEMS.map((item) => {
            const active = activePage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                title={item.label}
                onClick={() => onNavigate(item.id)}
                className={`relative w-10 h-10 rounded-md flex items-center justify-center transition-all duration-200 ease-out active:scale-95 cursor-pointer ${
                  active
                    ? 'bg-[#141414] bg-gradient-to-r from-white/[0.02] via-white/[0.008] to-transparent shadow-[inset_0_1px_0_rgba(255,255,255,0.03)] text-white'
                    : 'text-white/40 hover:text-white/85'
                }`}
              >
                <span
                  className={`absolute left-1 top-1/2 -translate-y-1/2 w-0.5 rounded-full bg-white/75 transition-all duration-200 ease-out ${
                    active ? 'h-3.5 opacity-100 scale-y-100' : 'h-0 opacity-0 scale-y-0'
                  }`}
                />
                <Icon className="w-[17px] h-[17px] shrink-0" icon={item.icon} />
              </button>
            );
          })}
        </nav>
      </div>

      <div className="flex flex-col items-center gap-1 w-full">
        <button
          type="button"
          onClick={handleCycleEco}
          disabled={!hasTargets}
          className="w-10 h-10 rounded-md disabled:opacity-35 flex items-center justify-center transition-colors cursor-pointer active:scale-95"
        >
          <Icon
            icon="solar:leaf-bold-duotone"
            className={`w-[18px] h-[18px] ${refEco === 'eco' ? 'text-emerald-400' : 'text-white/45'}`}
          />
        </button>

        <button
          type="button"
          onClick={() => onNavigate('settings')}
          className={`relative w-10 h-10 rounded-md flex items-center justify-center transition-all duration-200 ease-out active:scale-95 cursor-pointer ${
            activePage === 'settings'
              ? 'bg-[#141414] bg-gradient-to-r from-white/[0.02] via-white/[0.008] to-transparent shadow-[inset_0_1px_0_rgba(255,255,255,0.03)] text-white'
              : 'text-white/40 hover:text-white/85'
          }`}
        >
          <span
            className={`absolute left-1 top-1/2 -translate-y-1/2 w-0.5 rounded-full bg-white/75 transition-all duration-200 ease-out ${
              activePage === 'settings' ? 'h-3.5 opacity-100 scale-y-100' : 'h-0 opacity-0 scale-y-0'
            }`}
          />
          <Icon icon="solar:settings-bold-duotone" className="w-[18px] h-[18px]" />
        </button>
      </div>
    </aside>
  );
}
