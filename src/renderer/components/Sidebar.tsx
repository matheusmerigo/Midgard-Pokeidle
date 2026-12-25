import { useEffect, useRef } from 'react';
import { Icon } from '@iconify/react';
import type { AppSnapshot, EcoMode, NavPage, Slot } from '../../shared/types';
import type { ConfirmRequest } from './ConfirmModal';

interface SidebarProps {
  snapshot: AppSnapshot;
  activePage: NavPage;
  activeSlot: Slot | null;
  onNavigate: (page: NavPage) => void;
  onOpenGroupPicker: () => void;
  onOpenGridPicker: () => void;
  onRequestConfirm: (req: ConfirmRequest) => void;
}

const TOP_ITEMS: { id: NavPage; label: string; icon: string }[] = [
  { id: 'overview', label: 'Overview', icon: 'solar:chart-2-bold-duotone' },
  { id: 'workspace', label: 'Workspace (Jogos)', icon: 'solar:widget-4-bold-duotone' },
  { id: 'accounts', label: 'Contas e Grupos', icon: 'solar:users-group-rounded-bold-duotone' },
];

const ECO_ORDER: EcoMode[] = ['normal', 'eco'];

export function Sidebar({ snapshot, activePage, activeSlot, onNavigate, onOpenGroupPicker, onOpenGridPicker, onRequestConfirm }: SidebarProps) {
  const bulkTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const clearBulkTimers = () => {
    for (const timer of bulkTimersRef.current) clearTimeout(timer);
    bulkTimersRef.current = [];
  };
  useEffect(() => clearBulkTimers, []);

  const activeGroup = snapshot.groups.find((g) => g.id === snapshot.ui.activeGroupId);
  const isGroupScope = activePage !== 'workspace' || snapshot.ui.viewMode === 'grid';
  const groupSlots =
    snapshot.groups.length === 0
      ? snapshot.slots
      : snapshot.slots.filter((s) => s.groupId === snapshot.ui.activeGroupId);

  const anyRunning = isGroupScope
    ? groupSlots.some((s) => Boolean(snapshot.runtime[s.id]))
    : activeSlot
      ? Boolean(snapshot.runtime[activeSlot.id])
      : false;

  const allMuted = isGroupScope
    ? groupSlots.length > 0 && groupSlots.every((s) => s.muted)
    : activeSlot
      ? activeSlot.muted
      : false;

  const refEco: EcoMode = (isGroupScope ? groupSlots[0]?.ecoMode : activeSlot?.ecoMode) ?? 'eco';

  const handleTogglePower = () => {
    if (isGroupScope) {
      if (groupSlots.length === 0) return;
      const target = !anyRunning;
      const affected = groupSlots.filter((s) => Boolean(snapshot.runtime[s.id]) !== target).length;
      if (affected === 0) return;
      onRequestConfirm({
        message: target ? 'Iniciar todas as contas do grupo?' : 'Desligar todas as contas do grupo?',
        detail: target
          ? `${affected} conta(s) serão iniciadas.`
          : `${affected} conta(s) em execução serão desligadas.`,
        icon: target ? 'solar:play-bold-duotone' : 'solar:power-bold-duotone',
        iconClassName: target ? 'text-emerald-400' : 'text-rose-400',
        onConfirm: () => {
          clearBulkTimers();
          const targets = groupSlots.filter((s) => Boolean(snapshot.runtime[s.id]) !== target);
          if (!target) {
            for (const s of targets) {
              void window.midgard.toggleSlotRunning(s.id, false);
            }
            return;
          }
          targets.forEach((s, index) => {
            if (index === 0) {
              void window.midgard.toggleSlotRunning(s.id, true);
              return;
            }
            const timer = setTimeout(() => {
              void window.midgard.toggleSlotRunning(s.id, true);
            }, index * 3000);
            bulkTimersRef.current.push(timer);
          });
        },
      });
      return;
    }
    if (!activeSlot) return;
    const running = Boolean(snapshot.runtime[activeSlot.id]);
    onRequestConfirm({
      message: running ? `Desligar "${activeSlot.name}"?` : `Iniciar "${activeSlot.name}"?`,
      icon: running ? 'solar:power-bold-duotone' : 'solar:play-bold-duotone',
      iconClassName: running ? 'text-rose-400' : 'text-emerald-400',
      onConfirm: () => void window.midgard.toggleSlotRunning(activeSlot.id),
    });
  };

  const handleReload = () => {
    if (isGroupScope) {
      const runningCount = groupSlots.filter((s) => Boolean(snapshot.runtime[s.id])).length;
      if (runningCount === 0) return;
      onRequestConfirm({
        message: 'Reiniciar todas as contas em execução?',
        detail: `${runningCount} conta(s) serão recarregadas.`,
        icon: 'solar:restart-bold-duotone',
        iconClassName: 'text-sky-400',
        onConfirm: () => {
          for (const s of groupSlots) {
            if (snapshot.runtime[s.id]) void window.midgard.reloadSlot(s.id);
          }
        },
      });
      return;
    }
    if (!activeSlot || !snapshot.runtime[activeSlot.id]) return;
    onRequestConfirm({
      message: `Reiniciar "${activeSlot.name}"?`,
      icon: 'solar:restart-bold-duotone',
      iconClassName: 'text-sky-400',
      onConfirm: () => void window.midgard.reloadSlot(activeSlot.id),
    });
  };

  const handleToggleMute = () => {
    if (isGroupScope) {
      const targetMuted = !allMuted;
      for (const s of groupSlots) {
        if (s.muted !== targetMuted) {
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
        void window.midgard.updateSlot(s.id, { ecoMode: nextEco });
      }
      return;
    }
    if (activeSlot) void window.midgard.cycleEcoMode(activeSlot.id);
  };

  return (
    <aside className="w-10 shrink-0 pt-0 pb-0 flex flex-col items-center justify-between select-none">
      <nav className="flex flex-col items-center gap-2 w-full">
        {TOP_ITEMS.map((item) => {
          const active = activePage === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigate(item.id)}
              title={item.label}
              className={`relative w-10 h-10 rounded-md flex items-center justify-center transition-all duration-150 active:scale-95 cursor-pointer ${
                active
                  ? 'bg-[#1A1A1A] text-white'
                  : 'text-white/40 hover:text-white/85 hover:bg-[#141414]/60'
              }`}
            >
              {active && (
                <span className="absolute left-1 top-1/2 -translate-y-1/2 h-3 w-0.5 rounded-full bg-white/75" />
              )}
              <Icon className="w-[18px] h-[18px]" icon={item.icon} />
            </button>
          );
        })}
      </nav>

      <div className="flex flex-col items-center gap-2 w-full">
        {(() => {
          const hasTargets = isGroupScope ? groupSlots.length > 0 : Boolean(activeSlot);
          return (
            <>
              <button
                type="button"
                onClick={handleTogglePower}
                disabled={!hasTargets}
                title={
                  isGroupScope
                    ? anyRunning
                      ? 'Parar todas as contas do grupo'
                      : 'Iniciar todas as contas do grupo'
                    : anyRunning
                      ? `Parar ${activeSlot?.name}`
                      : `Iniciar ${activeSlot?.name}`
                }
                className="w-10 h-10 rounded-md hover:bg-[#141414]/60 disabled:opacity-35 flex items-center justify-center transition-colors cursor-pointer active:scale-95"
              >
                {anyRunning ? (
                  <Icon icon="solar:power-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
                ) : (
                  <Icon icon="solar:play-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
                )}
              </button>

              <button
                type="button"
                onClick={handleReload}
                disabled={!anyRunning}
                title={isGroupScope ? 'Recarregar todas do grupo' : `Recarregar ${activeSlot?.name}`}
                className="w-10 h-10 rounded-md text-white/70 hover:text-white hover:bg-[#141414]/60 disabled:opacity-35 flex items-center justify-center transition-colors cursor-pointer active:scale-95"
              >
                <Icon icon="solar:restart-bold-duotone" className="w-[18px] h-[18px] text-sky-400" />
              </button>

              <button
                type="button"
                onClick={handleToggleMute}
                disabled={!hasTargets}
                title={
                  isGroupScope
                    ? allMuted
                      ? 'Ativar som de todas no grupo'
                      : 'Silenciar todas no grupo'
                    : allMuted
                      ? `Ativar som (${activeSlot?.name})`
                      : `Silenciar (${activeSlot?.name})`
                }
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
                title={
                  isGroupScope
                    ? `Modo Eco de todas: ${refEco.toUpperCase()}`
                    : `Modo de economia (${activeSlot?.name}): ${refEco.toUpperCase()}`
                }
                className="w-10 h-10 rounded-md hover:bg-[#141414]/60 disabled:opacity-35 flex items-center justify-center transition-colors cursor-pointer active:scale-95"
              >
                <Icon
                  icon="solar:leaf-bold-duotone"
                  className={`w-[18px] h-[18px] ${
                    refEco === 'eco' ? 'text-emerald-400' : 'text-white/45'
                  }`}
                />
              </button>

              <button
                type="button"
                onClick={onOpenGroupPicker}
                title={`Grupo: ${activeGroup?.name ?? ''}`}
                className="w-10 h-10 rounded-md text-white/40 hover:text-white/85 hover:bg-[#141414]/60 flex items-center justify-center transition-colors cursor-pointer active:scale-95"
              >
                <Icon icon="solar:users-group-two-rounded-bold-duotone" className="w-[18px] h-[18px]" />
              </button>

              <button
                type="button"
                onClick={onOpenGridPicker}
                title={snapshot.ui.viewMode === 'focus' ? 'Layout: Foco (1 × 1)' : `Layout: ${snapshot.ui.gridPreset || 'auto'}`}
                className="w-10 h-10 rounded-md text-white/40 hover:text-white/85 hover:bg-[#141414]/60 flex items-center justify-center transition-colors cursor-pointer active:scale-95"
              >
                <Icon icon="solar:widget-4-bold-duotone" className="w-[18px] h-[18px]" />
              </button>

              <div className="w-5 h-px bg-white/[0.06]" />
            </>
          );
        })()}

        <button
          type="button"
          onClick={() => onNavigate('settings')}
          title="Configurações"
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
