import { useEffect, useState, type FormEvent } from 'react';
import { Icon } from '@iconify/react';
import type { EcoMode, Group, Slot } from '../../shared/types';
import { Select } from './Select';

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
    proxy?: string;
  }) => Promise<{ ok?: boolean; error?: string } | void>;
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
  const [url, setUrl] = useState(editingSlot?.url ?? 'https://pokeidle.io');
  const [groupId, setGroupId] = useState(editingSlot?.groupId ?? defaultGroupId);
  const [ecoMode, setEcoMode] = useState<EcoMode>(editingSlot?.ecoMode ?? defaultEcoMode);
  const [proxy, setProxy] = useState(editingSlot?.proxy ?? '');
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
        proxy,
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
      <div className="w-full max-w-md rounded-md bg-[#141414] border border-white/[0.08] shadow-2xl overflow-visible mg-pop-enter">
        <form id="midgard-account-form" onSubmit={handleSubmit} className="p-5 space-y-4">
          <div className="mx-auto h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center">
            {editingSlot ? (
              <Icon icon="solar:pen-bold-duotone" className="w-5 h-5 text-violet-400" />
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
              className="w-full rounded-md bg-[#0A0A0A] border border-white/[0.08] px-3 py-2 text-sm text-white placeholder:text-white/30 focus:outline-none focus:border-white/30"
            />
          </div>

          <div>
            <label className="block text-xs text-white/60 mb-1.5">Endereço do jogo (URL)</label>
            <input
              type="text"
              required
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://pokeidle.io"
              className="w-full rounded-md bg-[#0A0A0A] border border-white/[0.08] px-3 py-2 text-sm text-white placeholder:text-white/30 focus:outline-none focus:border-white/30"
            />
          </div>

          <div className={`grid gap-3 ${groups.length > 0 ? 'grid-cols-2' : 'grid-cols-1'}`}>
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

            <div>
              <label className="block text-xs text-white/60 mb-1.5">Modo de economia</label>
              <Select
                value={ecoMode}
                options={[
                  { value: 'normal', label: 'Normal (Sem throttle)' },
                  { value: 'eco', label: 'Eco (Economia inteligente)' },
                ]}
                onChange={setEcoMode}
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-white/60 mb-1.5">
              Proxy isolado <span className="text-white/35">(opcional)</span>
            </label>
            <input
              type="text"
              value={proxy}
              onChange={(e) => setProxy(e.target.value)}
              placeholder="http://user:pass@host:porta ou socks5://host:porta"
              className="w-full rounded-md bg-[#0A0A0A] border border-white/[0.08] px-3 py-2 text-sm text-white placeholder:text-white/30 focus:outline-none focus:border-white/30"
            />
          </div>

          {error && <p className="text-xs text-rose-400">{error}</p>}
        </form>
      </div>

      <div className="flex items-center gap-2 mg-pop-enter">
        <button
          type="button"
          onClick={onClose}
          title="Fechar (Esc)"
          className="mg-btn-icon h-9 w-9 bg-[#141414] hover:bg-[#1E1E1E]"
        >
          <svg viewBox="0 0 16 16" className="w-4 h-4 text-rose-400" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>

        <button
          type="submit"
          form="midgard-account-form"
          disabled={saving}
          title={editingSlot ? 'Salvar conta' : 'Adicionar conta'}
          className="mg-btn-icon h-9 w-9 bg-[#141414] hover:bg-[#1E1E1E]"
        >
          {editingSlot ? (
            <svg viewBox="0 0 16 16" className="w-4 h-4 text-emerald-400" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
            </svg>
          ) : (
            <Icon icon="solar:user-plus-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
          )}
        </button>
      </div>
    </div>
  );
}
