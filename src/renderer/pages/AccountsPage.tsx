import { Icon } from '@iconify/react';
import { useEffect, useState } from 'react';
import type { AppSnapshot, Slot, SlotMetrics } from '../../shared/types';
import { BroomIcon, type ConfirmRequest } from '../modals/ConfirmModal';
import { GroupNameModal } from '../modals/GroupNameModal';
import { useSlotMetrics } from '../state/metricsStore';
import { getConnectionsIconClass, hasSlotConnection } from '../state/streamHelpers';

function SlotMetricsBadge({ slotId, fallback }: { slotId: string; fallback: SlotMetrics }) {
  const slotMetric = useSlotMetrics(slotId) ?? fallback;
  return (
    <div className="hidden sm:inline-flex items-center gap-2 rounded-md bg-[#1A1A1A] border border-white/[0.08] px-2.5 h-7 text-xs text-white/70 tabular-nums shrink-0">
      <span className="inline-flex items-center gap-1.5">
        <Icon icon="solar:cpu-bolt-bold-duotone" className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
        <strong className="text-white font-medium w-[34px] text-right">
          {slotMetric.cpuPercent.toFixed(1)}%
        </strong>
      </span>
      <span className="text-white/20">|</span>
      <span className="inline-flex items-center gap-1.5">
        <Icon icon="solar:server-square-bold-duotone" className="w-3.5 h-3.5 shrink-0 text-sky-400" />
        <strong className="text-white font-medium w-[46px] text-right">{slotMetric.memoryMB} MB</strong>
      </span>
    </div>
  );
}

interface AccountsPageProps {
  snapshot: AppSnapshot;
  onEditAccount: (slot: Slot) => void;
  onOpenStream: (slot: Slot) => void;
  onOpenExtensions: (slot: Slot) => void;
  onOpenRebuy: (slot: Slot) => void;
  onOpenInWorkspace: (slotId: string) => void;
  onSelectGroup: (groupId: string) => void;
  onRequestConfirm: (req: ConfirmRequest) => void;
}

export function AccountsPage({
  snapshot,
  onEditAccount,
  onOpenStream,
  onOpenExtensions,
  onOpenRebuy,
  onOpenInWorkspace,
  onSelectGroup,
  onRequestConfirm,
}: AccountsPageProps) {
  const [groupModal, setGroupModal] = useState<{
    mode: 'create' | 'rename';
    id?: string;
    initialName?: string;
  } | null>(null);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editingGroupName, setEditingGroupName] = useState('');
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [menuSlotId, setMenuSlotId] = useState<string | null>(null);

  const menuSlot = menuSlotId ? (snapshot.slots.find((s) => s.id === menuSlotId) ?? null) : null;
  const menuSlotRunning = menuSlot ? Boolean(snapshot.runtime[menuSlot.id]) : false;

  useEffect(() => {
    if (!menuSlotId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuSlotId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuSlotId]);

  const groupSlots =
    snapshot.groups.length === 0
      ? snapshot.slots
      : snapshot.slots.filter((s) => s.groupId === snapshot.ui.activeGroupId);
  const draggedIdx = draggedId ? groupSlots.findIndex((s) => s.id === draggedId) : -1;
  const showPreviewAt = (idx: number) =>
    draggedId !== null && dropIndex === idx && idx !== draggedIdx && idx !== draggedIdx + 1;

  const commitRenameGroup = () => {
    if (!editingGroupId) return;
    const trimmed = editingGroupName.trim();
    if (trimmed) {
      void window.midgard.renameGroup(editingGroupId, trimmed);
    }
    setEditingGroupId(null);
    setEditingGroupName('');
  };

  return (
    <div className="h-full overflow-y-auto space-y-3">
      {/* Groups bar */}
      <div className="rounded-md bg-[#141414] border border-white/[0.06] p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {snapshot.groups.length === 0 ? (
            <span className="text-xs text-white/40 px-1">Sem grupos</span>
          ) : (
            snapshot.groups.map((group) => {
              const active = group.id === snapshot.ui.activeGroupId;
              const isEditing = editingGroupId === group.id;
              return (
                <div
                  key={group.id}
                  onClick={() => {
                    if (!isEditing) onSelectGroup(group.id);
                  }}
                  onDoubleClick={() => {
                    setEditingGroupId(group.id);
                    setEditingGroupName(group.name);
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (!isEditing && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault();
                      onSelectGroup(group.id);
                    }
                  }}
                  className={`group/tab w-36 h-8 rounded-md px-2.5 text-xs border flex items-center gap-2 transition-colors cursor-pointer select-none ${
                    active
                      ? 'bg-[#242424] text-white border-white/[0.24] font-medium'
                      : 'bg-[#0A0A0A] text-white/60 hover:text-white hover:bg-[#1A1A1A] border-white/[0.06]'
                  }`}
                >
                  <Icon
                    icon="solar:flag-bold-duotone"
                    className={`w-4 h-4 shrink-0 ${active ? 'text-sky-400' : 'text-sky-400/50'}`}
                  />
                  {isEditing ? (
                    <input
                      type="text"
                      autoFocus
                      value={editingGroupName}
                      onChange={(e) => setEditingGroupName(e.target.value)}
                      onClick={(e) => e.stopPropagation()}
                      onBlur={commitRenameGroup}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === 'Enter') commitRenameGroup();
                        if (e.key === 'Escape') {
                          setEditingGroupId(null);
                          setEditingGroupName('');
                        }
                      }}
                      className="min-w-0 flex-1 bg-transparent text-xs text-white focus:outline-none"
                    />
                  ) : (
                    <span className="truncate flex-1 text-left">{group.name}</span>
                  )}
                </div>
              );
            })
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button type="button" onClick={() => setGroupModal({ mode: 'create' })} className="mg-btn-icon">
            <Icon icon="solar:add-folder-bold-duotone" className="w-[18px] h-[18px] text-amber-400" />
          </button>
          <button
            type="button"
            disabled={snapshot.groups.length === 0}
            onClick={() => {
              const activeGroup = snapshot.groups.find((g) => g.id === snapshot.ui.activeGroupId);
              if (!activeGroup) return;
              setGroupModal({ mode: 'rename', id: activeGroup.id, initialName: activeGroup.name });
            }}
            className="mg-btn-icon disabled:opacity-30"
          >
            <Icon icon="solar:brush-cross-pen-bold-duotone" className="w-[18px] h-[18px] text-violet-400" />
          </button>
          <button
            type="button"
            disabled={snapshot.groups.length === 0}
            onClick={() => {
              const activeGroup = snapshot.groups.find((g) => g.id === snapshot.ui.activeGroupId);
              if (!activeGroup) return;
              const memberCount = snapshot.slots.filter((s) => s.groupId === activeGroup.id).length;
              onRequestConfirm({
                message: `Remover grupo "${activeGroup.name}"?`,
                detail: memberCount
                  ? `${memberCount} conta(s) vinculadas também serão removidas.`
                  : 'O grupo está vazio.',
                icon: 'solar:trash-bin-trash-bold-duotone',
                iconClassName: 'text-rose-400',
                onConfirm: () => void window.midgard.removeGroup(activeGroup.id),
              });
            }}
            className="mg-btn-icon text-rose-400/70 hover:text-rose-400 disabled:opacity-30"
          >
            <Icon icon="solar:trash-bin-trash-bold-duotone" className="w-[18px] h-[18px]" />
          </button>
        </div>
      </div>

      {/* Accounts list */}
      <div
        className="space-y-3"
        onDragOver={(e) => {
          if (draggedId) e.preventDefault();
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (!draggedId || dropIndex === null) {
            setDraggedId(null);
            setDropIndex(null);
            return;
          }
          const fromIndex = groupSlots.findIndex((s) => s.id === draggedId);
          if (fromIndex !== -1) {
            const targetIndex = fromIndex < dropIndex ? dropIndex - 1 : dropIndex;
            if (targetIndex !== fromIndex) {
              void window.midgard.reorderSlot(draggedId, targetIndex);
            }
          }
          setDraggedId(null);
          setDropIndex(null);
        }}
      >
        {groupSlots.length === 0 ? (
          <div className="rounded-md bg-[#141414] border border-white/[0.06] p-10 text-center text-xs text-white/45">
            Nenhuma conta neste grupo. Clique em <strong>Nova conta</strong> para adicionar.
          </div>
        ) : (
          <>
            {groupSlots.map((slot, index) => {
              const rt = snapshot.runtime[slot.id];
              const running = Boolean(rt);
              const isMuted = slot.muted || snapshot.settings.muteAll;
              const isDragging = draggedId === slot.id;
              return (
                <div key={slot.id} className="space-y-3">
                  {showPreviewAt(index) && (
                    <div className="h-[62px] rounded-md border-2 border-dashed border-white/25 bg-[#0A0A0A]/40 pointer-events-none" />
                  )}
                  <div
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', slot.id);
                      setDraggedId(slot.id);
                      setDropIndex(index);
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      if (!draggedId) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      const next = e.clientY < rect.top + rect.height / 2 ? index : index + 1;
                      if (next !== dropIndex) setDropIndex(next);
                    }}
                    onDragEnd={() => {
                      setDraggedId(null);
                      setDropIndex(null);
                    }}
                    className={`group/row rounded-md bg-[#141414] border border-white/[0.06] p-3.5 flex flex-wrap items-center justify-between gap-3 transition-opacity ${
                      isDragging ? 'opacity-40' : ''
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <div className="text-white/25 group-hover/row:text-white/55 cursor-grab active:cursor-grabbing shrink-0">
                        <Icon icon="solar:grip-vertical-bold-duotone" className="w-4 h-4" />
                      </div>

                      <div className="min-w-0 flex-1 flex items-center gap-2.5">
                        <span
                          className={`h-2 w-2 rounded-full shrink-0 ${
                            running ? 'bg-emerald-400' : 'bg-white/25'
                          }`}
                        />
                        <button
                          type="button"
                          onClick={() => onOpenInWorkspace(slot.id)}
                          className="text-sm font-medium text-white hover:underline cursor-pointer truncate"
                        >
                          {slot.name}
                        </button>
                        {rt && <SlotMetricsBadge slotId={slot.id} fallback={rt} />}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void window.midgard.toggleSlotMute(slot.id)}
                        className="mg-btn-icon"
                      >
                        {isMuted ? (
                          <Icon
                            icon="solar:volume-cross-bold-duotone"
                            className="w-[18px] h-[18px] text-white/35"
                          />
                        ) : (
                          <Icon
                            icon="solar:volume-loud-bold-duotone"
                            className="w-[18px] h-[18px] text-cyan-400"
                          />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => void window.midgard.cycleEcoMode(slot.id)}
                        className="mg-btn-icon"
                      >
                        <Icon
                          icon="solar:leaf-bold-duotone"
                          className={`w-[18px] h-[18px] ${
                            slot.ecoMode === 'ultra'
                              ? 'text-amber-400'
                              : slot.ecoMode === 'eco'
                                ? 'text-emerald-400'
                                : 'text-white/45'
                          }`}
                        />
                      </button>

                      <button
                        type="button"
                        aria-label={`Conexões de ${slot.name}`}
                        onClick={() => onOpenStream(slot)}
                        className="mg-btn-icon"
                      >
                        <Icon
                          icon={
                            hasSlotConnection(slot.streams, snapshot.streamStatus[slot.id])
                              ? 'solar:link-bold-duotone'
                              : 'solar:unlink-bold-duotone'
                          }
                          className={`w-[18px] h-[18px] ${getConnectionsIconClass(slot.streams, snapshot.streamStatus[slot.id])}`}
                        />
                      </button>

                      <button
                        type="button"
                        aria-label={`Mais opções de ${slot.name}`}
                        onClick={() => setMenuSlotId(slot.id)}
                        className="mg-btn-icon"
                      >
                        <Icon
                          icon="solar:menu-dots-bold-duotone"
                          className="w-[18px] h-[18px] text-white/75"
                        />
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          onRequestConfirm({
                            message: running ? `Desligar "${slot.name}"?` : `Iniciar "${slot.name}"?`,
                            icon: running ? 'solar:power-bold-duotone' : 'solar:play-bold-duotone',
                            iconClassName: running ? 'text-rose-400' : 'text-emerald-400',
                            onConfirm: () => void window.midgard.toggleSlotRunning(slot.id),
                          })
                        }
                        className="mg-btn-icon"
                      >
                        {running ? (
                          <Icon icon="solar:power-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
                        ) : (
                          <Icon
                            icon="solar:play-bold-duotone"
                            className="w-[18px] h-[18px] text-emerald-400"
                          />
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
            {showPreviewAt(groupSlots.length) && (
              <div className="h-[62px] rounded-md border-2 border-dashed border-white/25 bg-[#0A0A0A]/40 pointer-events-none" />
            )}
          </>
        )}
      </div>

      {menuSlot && (
        <div
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setMenuSlotId(null);
          }}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex flex-col items-center justify-center gap-3 p-4"
        >
          <div className="rounded-md bg-[#141414] border border-white/[0.08] shadow-2xl overflow-hidden mg-pop-enter p-3 space-y-2.5">
            <div className="text-center text-xs font-medium text-white/85 truncate px-1">{menuSlot.name}</div>

            <div className="grid grid-cols-5 gap-2">
              <button
                type="button"
                aria-label={`Reiniciar ${menuSlot.name}`}
                disabled={!menuSlotRunning}
                onClick={() => {
                  const target = menuSlot;
                  setMenuSlotId(null);
                  onRequestConfirm({
                    message: `Reiniciar "${target.name}"?`,
                    icon: 'solar:restart-bold-duotone',
                    iconClassName: 'text-sky-400',
                    onConfirm: () => void window.midgard.reloadSlot(target.id),
                  });
                }}
                className="mg-btn-icon h-10 w-10"
              >
                <Icon icon="solar:restart-bold-duotone" className="w-[18px] h-[18px] text-sky-400" />
              </button>

              <button
                type="button"
                aria-label={`Extensões de ${menuSlot.name}`}
                onClick={() => {
                  const target = menuSlot;
                  setMenuSlotId(null);
                  onOpenExtensions(target);
                }}
                className="mg-btn-icon h-10 w-10"
              >
                <Icon
                  icon="solar:widget-plus-bold-duotone"
                  className={`w-[18px] h-[18px] ${
                    menuSlot.extensions?.some((e) => e.enabled) || menuSlot.scripts?.some((s) => s.enabled)
                      ? 'text-amber-400'
                      : 'text-white/45'
                  }`}
                />
              </button>

              <button
                type="button"
                aria-label={`Rotom Sniper de ${menuSlot.name}`}
                onClick={() => {
                  const target = menuSlot;
                  setMenuSlotId(null);
                  onOpenRebuy(target);
                }}
                className="mg-btn-icon h-10 w-10"
              >
                <Icon
                  icon="solar:cart-large-2-bold-duotone"
                  className={`w-[18px] h-[18px] ${
                    (menuSlot.extensions ?? []).some(
                      (e) =>
                        e.enabled &&
                        (e.path.includes('olccbpdjdkbfgondiiaicmlifhbcggmk') ||
                          /rotom\s*sniper/i.test(e.name)),
                    )
                      ? 'text-sky-400'
                      : 'text-white/45'
                  }`}
                />
              </button>

              <button
                type="button"
                aria-label={`Editar ${menuSlot.name}`}
                onClick={() => {
                  const target = menuSlot;
                  setMenuSlotId(null);
                  onEditAccount(target);
                }}
                className="mg-btn-icon h-10 w-10"
              >
                <Icon
                  icon="solar:brush-cross-pen-bold-duotone"
                  className="w-[18px] h-[18px] text-violet-400"
                />
              </button>

              <button
                type="button"
                aria-label={`Limpar dados de ${menuSlot.name}`}
                onClick={() => {
                  const target = menuSlot;
                  setMenuSlotId(null);
                  onRequestConfirm({
                    message: `Limpar cookies e login de "${target.name}"?`,
                    detail: 'Você precisará entrar novamente nessa conta.',
                    icon: 'iconaut:broom-duotone',
                    iconClassName: 'text-amber-400',
                    onConfirm: () => void window.midgard.clearSlotData(target.id),
                  });
                }}
                className="mg-btn-icon h-10 w-10"
              >
                <BroomIcon className="w-[18px] h-[18px] text-amber-400" />
              </button>

              <button
                type="button"
                aria-label={`Remover ${menuSlot.name}`}
                onClick={() => {
                  const target = menuSlot;
                  setMenuSlotId(null);
                  onRequestConfirm({
                    message: `Remover "${target.name}"?`,
                    detail: 'Cookies, login e cache desta conta serão apagados.',
                    icon: 'solar:trash-bin-trash-bold-duotone',
                    iconClassName: 'text-rose-400',
                    onConfirm: () => void window.midgard.removeSlot(target.id),
                  });
                }}
                className="mg-btn-icon h-10 w-10 text-rose-400/70 hover:text-rose-400"
              >
                <Icon icon="solar:trash-bin-trash-bold-duotone" className="w-[18px] h-[18px]" />
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setMenuSlotId(null)}
            className="mg-btn-icon h-9 w-9 bg-[#141414] hover:bg-[#1E1E1E] mg-pop-enter"
          >
            <Icon icon="solar:close-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
          </button>
        </div>
      )}

      {groupModal && (
        <GroupNameModal
          key={groupModal.id ?? 'create'}
          mode={groupModal.mode}
          initialName={groupModal.initialName}
          onSubmit={async (name) => {
            if (groupModal.mode === 'create') {
              await window.midgard.addGroup(name);
            } else if (groupModal.id) {
              await window.midgard.renameGroup(groupModal.id, name);
            }
          }}
          onClose={() => setGroupModal(null)}
        />
      )}
    </div>
  );
}
