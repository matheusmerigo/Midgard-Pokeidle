import { useEffect, useState, type FormEvent } from 'react';
import { Icon } from '@iconify/react';

interface GroupNameModalProps {
  mode: 'create' | 'rename';
  initialName?: string;
  onSubmit: (name: string) => Promise<void>;
  onClose: () => void;
}

export function GroupNameModal({ mode, initialName = '', onSubmit, onClose }: GroupNameModalProps) {
  const [name, setName] = useState(initialName);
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
    const trimmed = name.trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      await onSubmit(trimmed);
      onClose();
    } finally {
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
      <div className="w-full max-w-sm rounded-md bg-[#141414] border border-white/[0.08] shadow-2xl overflow-hidden mg-pop-enter">
        <form id="midgard-group-form" onSubmit={handleSubmit} className="p-5 space-y-4">
          <div className="mx-auto h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center">
            {mode === 'create' ? (
              <Icon icon="solar:add-folder-bold-duotone" className="w-5 h-5 text-amber-400" />
            ) : (
              <Icon icon="solar:pen-bold-duotone" className="w-5 h-5 text-violet-400" />
            )}
          </div>

          <div>
            <label className="block text-xs text-white/60 mb-1.5">
              {mode === 'create' ? 'Nome do novo grupo' : 'Nome do grupo'}
            </label>
            <input
              type="text"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ex: Principal, Farm, Alt..."
              className="w-full rounded-md bg-[#0A0A0A] border border-white/[0.08] px-3 py-2 text-sm text-white placeholder:text-white/30 focus:outline-none focus:border-white/30"
            />
          </div>
        </form>
      </div>

      <div className="flex items-center gap-2 mg-pop-enter">
        <button
          type="button"
          onClick={onClose}
          title="Fechar (Esc)"
          className="mg-btn-icon h-9 w-9 bg-[#141414] hover:bg-[#1E1E1E]"
        >
          <Icon icon="solar:close-circle-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
        </button>

        <button
          type="submit"
          form="midgard-group-form"
          disabled={saving || !name.trim()}
          title={mode === 'create' ? 'Criar grupo' : 'Salvar nome'}
          className="mg-btn-icon h-9 w-9 bg-[#141414] hover:bg-[#1E1E1E] disabled:opacity-40"
        >
          <Icon icon="solar:check-circle-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
        </button>
      </div>
    </div>
  );
}
