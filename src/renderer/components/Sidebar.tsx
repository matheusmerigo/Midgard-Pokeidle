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
  { id: 'workspace', label: 'Workspace (Jogos)', icon: 'solar:layers-bold-duotone' },
  { id: 'streams', label: 'Lives e Conexões', icon: 'solar:link-bold-duotone' },
  { id: 'extensions', label: 'Extensões', icon: 'solar:widget-4-bold-duotone' },
];

const ECO_ORDER: EcoMode[] = ['normal', 'eco'];

export function Sidebar({ snapshot, activePage, activeSlot, onNavigate }: SidebarProps) {
  const isGroupScope = activePage !== 'workspace';
  const groupSlots = snapshot.slots;

  const allMuted = isGroupScope
    ? groupSlots.length > 0 && groupSlots.every((s) => s.muted || snapshot.settings.muteAll)
    : activeSlot
      ? activeSlot.muted || snapshot.settings.muteAll
      : false;

  const refEco: EcoMode = isGroupScope
    ? groupSlots.length > 0 && groupSlots.every((s) => s.ecoMode === 'eco')
      ? 'eco'
      : 'normal'
    : (activeSlot?.ecoMode ?? 'eco');

  const handleToggleMute = () => {
    if (isGroupScope) {
      const targetMuted = !allMuted;
      for (const s of groupSlots) {
        if ((s.muted || snapshot.settings.muteAll) !== targetMuted) {
          void window.midgard.toggleSlotMute(s.id);
        }
      }
      return;
    }
    if (activeSlot) void window.midgard.toggleSlotMute(activeSlot.id);
  };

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
    <aside className="w-12 shrink-0 rounded-md bg-[#101010] border border-white/[0.06] p-1 flex flex-col justify-between select-none">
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
                className={`relative w-10 h-10 rounded-md flex items-center justify-center transition-all duration-150 active:scale-95 cursor-pointer ${
                  active
                    ? 'bg-[#1A1A1A] text-white'
                    : 'text-white/40 hover:text-white/85 hover:bg-[#141414]/60'
                }`}
              >
                {active && (
                  <span className="absolute left-1 top-1/2 -translate-y-1/2 h-3 w-0.5 rounded-full bg-white/75" />
                )}
                <Icon className="w-[17px] h-[17px] shrink-0" icon={item.icon} />
              </button>
            );
          })}
        </nav>
      </div>

      <div className="flex flex-col items-center gap-2 w-full">
        <button
          type="button"
          onClick={handleToggleMute}
          disabled={!hasTargets}
          className="w-10 h-10 rounded-md text-white/70 hover:text-white hover:bg-[#141414]/60 disabled:opacity-35 flex items-center justify-center transition-colors cursor-pointer active:scale-95"
        >
          {allMuted ? (
            <Icon icon="solar:volume-cross-bold-duotone" className="w-[18px] h-[18px] text-white/35" />
          ) : (
            <Icon icon="solar:volume-loud-bold-duotone" className="w-[18px] h-[18px] text-cyan-400" />
          )}
        </button>

        <button
          type="button"
          onClick={handleCycleEco}
          disabled={!hasTargets}
          className="w-10 h-10 rounded-md hover:bg-[#141414]/60 disabled:opacity-35 flex items-center justify-center transition-colors cursor-pointer active:scale-95"
        >
          <Icon
            icon="solar:leaf-bold-duotone"
            className={`w-[18px] h-[18px] ${refEco === 'eco' ? 'text-emerald-400' : 'text-white/45'}`}
          />
        </button>

        <div className="w-5 h-px bg-white/[0.06]" />

        <button
          type="button"
          onClick={() => onNavigate('settings')}
          className={`relative w-10 h-10 rounded-md flex items-center justify-center transition-colors cursor-pointer ${
            activePage === 'settings'
              ? 'bg-[#1A1A1A] text-white'
              : 'text-white/40 hover:text-white/85 hover:bg-[#141414]/60'
          }`}
        >
          {activePage === 'settings' && (
            <span className="absolute left-1 top-1/2 -translate-y-1/2 h-3 w-0.5 rounded-full bg-white/75" />
          )}
          <Icon icon="solar:settings-bold-duotone" className="w-[18px] h-[18px]" />
        </button>
      </div>
    </aside>
  );
}
