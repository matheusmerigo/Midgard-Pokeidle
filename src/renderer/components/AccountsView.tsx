import { useState } from 'react';
import { Icon } from '@iconify/react';
import type { AppSnapshot, Slot } from '../../shared/types';
import { BroomIcon, type ConfirmRequest } from './ConfirmModal';
import { GroupNameModal } from './GroupNameModal';

interface AccountsViewProps {
  snapshot: AppSnapshot;
  onAddAccount: () => void;
  onEditAccount: (slot: Slot) => void;
  onOpenStream: (slot: Slot) => void;
  onOpenExtensions: (slot: Slot) => void;
  onOpenInWorkspace: (slotId: string) => void;
  onSelectGroup: (groupId: string) => void;
  onRequestConfirm: (req: ConfirmRequest) => void;
}

export function AccountsView({
  snapshot,
  onAddAccount,
  onEditAccount,
  onOpenStream,
  onOpenExtensions,
  onOpenInWorkspace,
  onSelectGroup,
  onRequestConfirm,
}: AccountsViewProps) {
  const [groupModal, setGroupModal] = useState<{ mode: 'create' | 'rename'; id?: string; initialName?: string } | null>(null);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editingGroupName, setEditingGroupName] = useState('');
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);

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
                  icon="solar:users-group-two-rounded-bold-duotone"
                  className={`w-4 h-4 shrink-0 ${active ? 'text-white' : 'text-white/40'}`}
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
          <button
            type="button"
            onClick={() => setGroupModal({ mode: 'create' })}
            title="Criar grupo"
            className="mg-btn-icon"
          >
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
            title="Renomear grupo atual"
            className="mg-btn-icon disabled:opacity-30"
          >
            <Icon icon="solar:pen-bold-duotone" className="w-[18px] h-[18px] text-violet-400" />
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
            title="Remover grupo atual"
            className="mg-btn-icon text-rose-400/70 hover:text-rose-400 disabled:opacity-30"
          >
            <Icon icon="solar:trash-bin-trash-bold-duotone" className="w-[18px] h-[18px]" />
          </button>
          <button
            type="button"
            onClick={onAddAccount}
            title="Nova conta"
            className="mg-btn-icon"
          >
            <Icon icon="solar:user-plus-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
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
          const groupSlots =
            snapshot.groups.length === 0
              ? snapshot.slots
              : snapshot.slots.filter((s) => s.groupId === snapshot.ui.activeGroupId);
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
        {(() => {
          const groupSlots =
            snapshot.groups.length === 0
              ? snapshot.slots
              : snapshot.slots.filter((s) => s.groupId === snapshot.ui.activeGroupId);
          if (groupSlots.length === 0) {
            return (
              <div className="rounded-md bg-[#141414] border border-white/[0.06] p-10 text-center text-xs text-white/45">
                Nenhuma conta neste grupo. Clique em <strong>Nova conta</strong> para adicionar.
              </div>
            );
          }
          const draggedIdx = draggedId ? groupSlots.findIndex((s) => s.id === draggedId) : -1;
          const showPreviewAt = (idx: number) =>
            draggedId !== null && dropIndex === idx && idx !== draggedIdx && idx !== draggedIdx + 1;

          return (
            <>
              {groupSlots.map((slot, index) => {
                const rt = snapshot.runtime[slot.id];
                const running = Boolean(rt);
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
                        <div
                          title="Arrastar para reordenar"
                          className="text-white/25 group-hover/row:text-white/55 cursor-grab active:cursor-grabbing shrink-0"
                        >
                          <svg viewBox="0 0 12 16" className="w-3 h-4" fill="currentColor">
                            <circle cx="3.5" cy="3.5" r="1.15" />
                            <circle cx="8.5" cy="3.5" r="1.15" />
                            <circle cx="3.5" cy="8" r="1.15" />
                            <circle cx="8.5" cy="8" r="1.15" />
                            <circle cx="3.5" cy="12.5" r="1.15" />
                            <circle cx="8.5" cy="12.5" r="1.15" />
                          </svg>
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
                          {rt && (
                            <div className="hidden sm:inline-flex items-center gap-2 rounded-md bg-[#1A1A1A] border border-white/[0.08] px-2.5 h-7 text-xs text-white/70 tabular-nums shrink-0">
                              <span title="CPU da conta" className="inline-flex items-center gap-1.5">
                                <Icon icon="solar:cpu-bolt-bold-duotone" className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                                <strong className="text-white font-medium w-[34px] text-right">{rt.cpuPercent.toFixed(1)}%</strong>
                              </span>
                              <span className="text-white/20">|</span>
                              <span title="RAM da conta" className="inline-flex items-center gap-1.5">
                                <Icon icon="solar:server-square-bold-duotone" className="w-3.5 h-3.5 shrink-0 text-sky-400" />
                                <strong className="text-white font-medium w-[46px] text-right">{rt.memoryMB} MB</strong>
                              </span>
                            </div>
                          )}
                          {slot.proxy && (
                            <span className="text-[10px] px-2 py-0.5 rounded-md bg-sky-500/10 text-sky-300 border border-sky-500/20 shrink-0">
                              Proxy
                            </span>
                          )}
                        </div>
                      </div>

                <div className="flex items-center gap-1.5">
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
                    title={running ? 'Parar conta' : 'Iniciar conta'}
                    className="mg-btn-icon"
                  >
                    {running ? (
                      <Icon icon="solar:power-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
                    ) : (
                      <Icon icon="solar:play-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      onRequestConfirm({
                        message: `Reiniciar "${slot.name}"?`,
                        icon: 'solar:restart-bold-duotone',
                        iconClassName: 'text-sky-400',
                        onConfirm: () => void window.midgard.reloadSlot(slot.id),
                      })
                    }
                    disabled={!running}
                    title="Recarregar"
                    className="mg-btn-icon"
                  >
                    <Icon icon="solar:restart-bold-duotone" className="w-[18px] h-[18px] text-sky-400" />
                  </button>

                  <button
                    type="button"
                    onClick={() => void window.midgard.toggleSlotMute(slot.id)}
                    title={slot.muted ? 'Ativar som' : 'Silenciar'}
                    className="mg-btn-icon"
                  >
                    {slot.muted ? (
                      <Icon icon="solar:volume-cross-bold-duotone" className="w-[18px] h-[18px] text-white/35" />
                    ) : (
                      <Icon icon="solar:volume-loud-bold-duotone" className="w-[18px] h-[18px] text-cyan-400" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => void window.midgard.cycleEcoMode(slot.id)}
                    title={`Modo de economia: ${slot.ecoMode.toUpperCase()}`}
                    className="mg-btn-icon"
                  >
                    <Icon
                      icon="solar:leaf-bold-duotone"
                      className={`w-[18px] h-[18px] ${
                        slot.ecoMode === 'eco' ? 'text-emerald-400' : 'text-white/45'
                      }`}
                    />
                  </button>

                  <button
                    type="button"
                    onClick={() => onOpenStream(slot)}
                    title={slot.twitchEnabled || slot.kickEnabled ? 'Stream ativa (configurar)' : 'Configurar stream'}
                    className="mg-btn-icon"
                  >
                    <Icon
                      icon="solar:play-stream-bold-duotone"
                      className={`w-[18px] h-[18px] ${
                        slot.twitchEnabled || slot.kickEnabled ? 'text-purple-400' : 'text-white/45'
                      }`}
                    />
                  </button>

                  <button
                    type="button"
                    onClick={() => onOpenExtensions(slot)}
                    title={
                      slot.extensions?.some((e) => e.enabled) || slot.scripts?.some((s) => s.enabled)
                        ? 'Extensões / Scripts ativos'
                        : 'Extensões e Scripts'
                    }
                    className="mg-btn-icon"
                  >
                    <Icon
                      icon="ph:puzzle-piece-duotone"
                      className={`w-[18px] h-[18px] ${
                        slot.extensions?.some((e) => e.enabled) || slot.scripts?.some((s) => s.enabled)
                          ? 'text-amber-400'
                          : 'text-white/45'
                      }`}
                    />
                  </button>

                  <button
                    type="button"
                    onClick={() => onEditAccount(slot)}
                    title="Editar conta"
                    className="mg-btn-icon"
                  >
                    <Icon icon="solar:pen-bold-duotone" className="w-[18px] h-[18px] text-violet-400" />
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      onRequestConfirm({
                        message: `Limpar cookies e login de "${slot.name}"?`,
                        detail: 'Você precisará entrar novamente nessa conta.',
                        icon: 'iconaut:broom-duotone',
                        iconClassName: 'text-amber-400',
                        onConfirm: () => void window.midgard.clearSlotData(slot.id),
                      })
                    }
                    title="Limpar cookies/login da conta"
                    className="mg-btn-icon"
                  >
                    <BroomIcon className="w-[18px] h-[18px] text-amber-400" />
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      onRequestConfirm({
                        message: `Remover "${slot.name}"?`,
                        detail: 'Cookies, login e cache desta conta serão apagados.',
                        icon: 'solar:trash-bin-trash-bold-duotone',
                        iconClassName: 'text-rose-400',
                        onConfirm: () => void window.midgard.removeSlot(slot.id),
                      })
                    }
                    title="Remover conta"
                    className="mg-btn-icon text-rose-400/70 hover:text-rose-400"
                  >
                    <Icon icon="solar:trash-bin-trash-bold-duotone" className="w-[18px] h-[18px]" />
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
          );
        })()}
      </div>

      {groupModal && (
        <GroupNameModal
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
