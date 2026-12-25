import { useEffect } from 'react';
import { Icon } from '@iconify/react';
import type { Group, Slot } from '../../shared/types';

interface GroupPickerModalProps {
  groups: Group[];
  slots: Slot[];
  activeGroupId: string;
  onSelectGroup: (groupId: string) => void;
  onClose: () => void;
}

export function GroupPickerModal({
  groups,
  slots,
  activeGroupId,
  onSelectGroup,
  onClose,
}: GroupPickerModalProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex flex-col items-center justify-center gap-3 p-4"
    >
      <div className="w-full max-w-sm rounded-md bg-[#141414] border border-white/[0.08] shadow-2xl overflow-hidden mg-pop-enter p-3">
        <div className="mx-auto h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center mb-3">
          <Icon icon="solar:users-group-two-rounded-bold-duotone" className="w-5 h-5 text-white/75" />
        </div>
        {groups.length === 0 ? (
          <p className="py-4 text-center text-xs text-white/45">Nenhum grupo criado.</p>
        ) : (
        <div className={`grid ${groups.length === 1 ? 'grid-cols-1' : 'grid-cols-2'} gap-2 max-h-72 overflow-y-auto`}>
          {groups.map((group) => {
            const active = group.id === activeGroupId;
            const count = slots.filter((s) => s.groupId === group.id).length;
            return (
              <button
                key={group.id}
                type="button"
                onClick={() => {
                  onSelectGroup(group.id);
                  onClose();
                }}
                className={`h-12 rounded-md border px-3 flex items-center justify-between gap-2 transition-all cursor-pointer active:scale-95 ${
                  active
                    ? 'bg-[#242424] border-white/[0.28] text-white'
                    : 'bg-[#1A1A1A] border-white/[0.06] text-white/70 hover:bg-[#222222] hover:border-white/[0.14] hover:text-white'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Icon
                    icon="solar:users-group-two-rounded-bold-duotone"
                    className={`w-4 h-4 shrink-0 ${active ? 'text-white' : 'text-white/45'}`}
                  />
                  <span className="text-xs font-medium truncate">{group.name}</span>
                </div>
                <span className="text-[11px] tabular-nums text-white/40 shrink-0">{count}</span>
              </button>
            );
          })}
        </div>
        )}
      </div>

      <button
        type="button"
        onClick={onClose}
        title="Fechar (Esc)"
        className="mg-btn-icon h-9 w-9 bg-[#141414] hover:bg-[#1E1E1E] mg-pop-enter"
      >
        <svg viewBox="0 0 16 16" className="w-4 h-4 text-rose-400" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      </button>
    </div>
  );
}
