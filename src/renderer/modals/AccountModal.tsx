import { Icon } from '@iconify/react';
import { type FormEvent, useEffect, useState } from 'react';
import type { EcoMode, Group, Slot } from '../../shared/types';
import { Select } from '../components/Select';

interface AccountModalProps {
  groups: Group[];
  defaultGroupId: string;
  defaultEcoMode: EcoMode;
  editingSlot: Slot | null;
  onClose: () => void;
  onSave: (data: {
    id?: string;
    name: string;
    url: string;
    groupId: string;
    ecoMode: EcoMode;
  }) => Promise<{ ok?: boolean; error?: string }>;
}

export function AccountModal({
  groups,
  defaultGroupId,
  defaultEcoMode,
  editingSlot,
  onClose,
  onSave,
}: AccountModalProps) {
  const [name, setName] = useState(editingSlot?.name ?? '');
  const [url, setUrl] = useState(editingSlot?.url ?? 'https://pokeidle.io/multi');
  const [groupId, setGroupId] = useState(editingSlot?.groupId ?? defaultGroupId);
  // Eco remains an internal default; it is no longer exposed in this form.
  const ecoMode = editingSlot?.ecoMode ?? defaultEcoMode;
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setSaving(true);
    try {
      const res = await onSave({
        id: editingSlot?.id,
        name,
        url,
        groupId,
        ecoMode,
      });
      if (res && 'error' in res && res.error) {
        setError(res.error);
        setSaving(false);
        return;
      }
      onClose();
    } catch {
      setError('Não foi possível salvar a conta.');
      setSaving(false);
    }
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex flex-col items-center justify-center gap-3 p-4"
    >
      <div className="w-full max-w-md rounded-xl bg-[#121212] border border-white/[0.09] shadow-2xl overflow-visible mg-pop-enter">
        <form id="midgard-account-form" onSubmit={handleSubmit} className="p-5 space-y-4">
          <div className="mx-auto h-9 w-9 rounded-lg bg-[#1A1A1A] border border-white/[0.09] flex items-center justify-center">
            {editingSlot ? (
              <Icon icon="solar:brush-cross-pen-bold-duotone" className="w-5 h-5 text-amber-400" />
            ) : (
              <Icon icon="solar:user-plus-bold-duotone" className="w-5 h-5 text-emerald-400" />
            )}
          </div>
          <div>
            <label className="block text-xs text-white/60 mb-1.5">Nome da conta</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ex: Main, Alt 01, Farm..."
              className="w-full rounded-lg bg-[#070707] border border-white/[0.09] px-3 py-2 text-sm text-white placeholder:text-white/30 focus:outline-none focus:border-white/[0.11]"
            />
          </div>

          <div>
            <label className="block text-xs text-white/60 mb-1.5">Endereço do jogo (URL)</label>
            <input
              type="text"
              required
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://pokeidle.io/multi"
              className="w-full rounded-lg bg-[#070707] border border-white/[0.09] px-3 py-2 text-sm text-white placeholder:text-white/30 focus:outline-none focus:border-white/[0.11]"
            />
          </div>

          {groups.length > 0 && (
            <div>
              <label className="block text-xs text-white/60 mb-1.5">Grupo</label>
              <Select
                value={groupId}
                options={groups.map((g) => ({ value: g.id, label: g.name }))}
                onChange={setGroupId}
              />
            </div>
          )}

          {error && <p className="text-xs text-rose-400">{error}</p>}
        </form>
      </div>

      <div className="flex items-center gap-2 mg-pop-enter">
        <button
          type="button"
          onClick={onClose}
          className="mg-btn-icon h-9 w-9 bg-[#1A1A1A] hover:bg-[#222222]"
        >
          <Icon icon="solar:close-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
        </button>

        <button
          type="submit"
          form="midgard-account-form"
          disabled={saving}
          className="mg-btn-icon h-9 w-9 bg-[#1A1A1A] hover:bg-[#222222]"
        >
          {editingSlot ? (
            <Icon icon="solar:check-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
          ) : (
            <Icon icon="solar:user-plus-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
          )}
        </button>
      </div>
    </div>
  );
}
