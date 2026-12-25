import { useEffect, useState, type FormEvent } from 'react';
import { Icon } from '@iconify/react';
import type { Slot, SlotExtension, SlotScript } from '../../shared/types';

interface ExtensionsModalProps {
  slot: Slot;
  onSave: (patch: { extensions: SlotExtension[]; scripts: SlotScript[] }) => Promise<void>;
  onClose: () => void;
}

interface SearchItem {
  id: string;
  name: string;
  iconUrl?: string;
}

export function ExtensionsModal({ slot, onSave, onClose }: ExtensionsModalProps) {
  const [extensions, setExtensions] = useState<SlotExtension[]>(() => slot.extensions ?? []);
  const [scripts, setScripts] = useState<SlotScript[]>(() => slot.scripts ?? []);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<SearchItem[]>([]);
  const [searchedOnce, setSearchedOnce] = useState(false);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleSearch = async () => {
    const q = query.trim();
    if (!q || searching) return;
    setError('');
    setSearching(true);
    setSearchedOnce(true);
    try {
      const res = await window.midgard.searchExtensions(q);
      if (res.error) {
        setError(res.error);
        setSearchResults([]);
      } else {
        setSearchResults(res.results ?? []);
      }
    } finally {
      setSearching(false);
    }
  };

  const handleInstallFromStore = async (item: SearchItem) => {
    if (installingId) return;
    setError('');
    setInstallingId(item.id);
    try {
      const res = await window.midgard.installWebStoreExtension(item.id, item.name);
      if (res.error || !res.path) {
        setError(res.error || 'Não foi possível instalar a extensão.');
        return;
      }
      setExtensions((prev) => {
        if (prev.some((e) => e.path === res.path)) return prev;
        return [
          ...prev,
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            name: res.name || item.name,
            path: res.path!,
            enabled: true,
          },
        ];
      });
    } finally {
      setInstallingId(null);
    }
  };

  const handleAddExtension = async () => {
    setError('');
    const picked = await window.midgard.pickExtensionFolder();
    if (picked.canceled) return;
    if (picked.error || !picked.path) {
      setError(picked.error || 'Não foi possível selecionar a extensão.');
      return;
    }
    setExtensions((prev) => {
      if (prev.some((e) => e.path === picked.path)) return prev;
      return [
        ...prev,
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          name: picked.name || 'Extensão',
          path: picked.path!,
          enabled: true,
        },
      ];
    });
  };

  const handleAddScript = async () => {
    setError('');
    const picked = await window.midgard.pickScriptFile();
    if (picked.canceled) return;
    if (picked.error || !picked.path) {
      setError(picked.error || 'Não foi possível selecionar o script.');
      return;
    }
    setScripts((prev) => {
      if (prev.some((s) => s.path === picked.path)) return prev;
      return [
        ...prev,
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          name: picked.name || 'Script',
          path: picked.path!,
          enabled: true,
        },
      ];
    });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSave({ extensions, scripts });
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
      <div className="w-full max-w-md rounded-md bg-[#141414] border border-white/[0.08] shadow-2xl overflow-hidden mg-pop-enter">
        <form id="midgard-extensions-form" onSubmit={handleSubmit} className="p-5 space-y-3">
          <div className="mx-auto h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center">
            <Icon icon="ph:puzzle-piece-duotone" className="w-5 h-5 text-amber-400" />
          </div>

          <div className="text-center pb-1">
            <p className="text-xs font-medium text-white">{slot.name}</p>
            <p className="text-[11px] text-white/45">Chrome Web Store, pastas locais e Userscripts (.js)</p>
          </div>

          <div className="rounded-md bg-[#0A0A0A] border border-white/[0.06] p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-400">
                <Icon icon="ph:puzzle-piece-duotone" className="w-3.5 h-3.5 shrink-0" />
                Extensões Chrome
              </span>
              <button
                type="button"
                onClick={() => void handleAddExtension()}
                title="Adicionar pasta local (manifest.json)"
                className="mg-btn-icon"
              >
                <Icon icon="solar:folder-with-files-bold-duotone" className="w-[18px] h-[18px] text-amber-400" />
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleSearch();
                  }
                }}
                placeholder="Buscar na Chrome Web Store ou colar link/ID..."
                className="min-w-0 flex-1 rounded-md bg-[#141414] border border-white/[0.08] px-2.5 py-1.5 text-xs text-white placeholder:text-white/30 focus:outline-none focus:border-white/30"
              />
              <button
                type="button"
                onClick={() => void handleSearch()}
                disabled={searching || !query.trim()}
                title="Pesquisar na Chrome Web Store"
                className="mg-btn-icon shrink-0"
              >
                <Icon
                  icon={searching ? 'solar:refresh-bold-duotone' : 'ph:magnifying-glass-duotone'}
                  className={`w-[18px] h-[18px] text-sky-400 ${searching ? 'animate-spin' : ''}`}
                />
              </button>
            </div>

            {searchedOnce && !searching && searchResults.length === 0 && !error && (
              <p className="text-[11px] text-white/35">Nenhuma extensão encontrada.</p>
            )}

            {searchResults.length > 0 && (
              <div className="space-y-1 max-h-28 overflow-y-auto pr-0.5 border-t border-white/[0.06] pt-2">
                {searchResults.map((item) => {
                  const alreadyAdded = extensions.some((e) => e.path.endsWith(item.id));
                  const busy = installingId === item.id;
                  return (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-2 rounded-md bg-[#141414] border border-white/[0.06] px-2.5 py-2"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {item.iconUrl ? (
                          <img src={item.iconUrl} alt="" className="w-4 h-4 rounded shrink-0" />
                        ) : (
                          <Icon icon="ph:puzzle-piece-duotone" className="w-4 h-4 text-amber-400 shrink-0" />
                        )}
                        <span className="text-xs text-white/90 truncate">{item.name}</span>
                      </div>
                      <button
                        type="button"
                        disabled={Boolean(installingId) || alreadyAdded}
                        onClick={() => void handleInstallFromStore(item)}
                        title={alreadyAdded ? 'Já adicionada' : 'Instalar nesta conta'}
                        className="mg-btn-icon shrink-0"
                      >
                        {alreadyAdded && !busy ? (
                          <svg viewBox="0 0 16 16" className="w-4 h-4 text-emerald-400" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
                          </svg>
                        ) : (
                          <Icon
                            icon={busy ? 'solar:refresh-bold-duotone' : 'solar:download-minimalistic-bold-duotone'}
                            className={`w-[18px] h-[18px] text-emerald-400 ${busy ? 'animate-spin' : ''}`}
                          />
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {extensions.length === 0 ? (
              <p className="text-[11px] text-white/35">Nenhuma extensão instalada nesta conta.</p>
            ) : (
              <div className="space-y-1.5 max-h-28 overflow-y-auto pr-0.5">
                {extensions.map((ext) => (
                  <div
                    key={ext.id}
                    className="flex items-center justify-between gap-2 rounded-md bg-[#141414] border border-white/[0.06] px-2.5 py-2"
                  >
                    <div className="min-w-0">
                      <p className="text-xs text-white/90 truncate">{ext.name}</p>
                      <p className="text-[10px] text-white/35 truncate" title={ext.path}>{ext.path}</p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          setExtensions((prev) =>
                            prev.map((item) => (item.id === ext.id ? { ...item, enabled: !item.enabled } : item)),
                          )
                        }
                        title={ext.enabled ? 'Desligar' : 'Ligar'}
                        className="mg-btn-icon"
                      >
                        {ext.enabled ? (
                          <Icon icon="solar:power-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
                        ) : (
                          <Icon icon="solar:play-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setExtensions((prev) => prev.filter((item) => item.id !== ext.id))}
                        title="Remover"
                        className="mg-btn-icon"
                      >
                        <Icon icon="solar:trash-bin-trash-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-md bg-[#0A0A0A] border border-white/[0.06] p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-400">
                <Icon icon="solar:code-square-bold-duotone" className="w-3.5 h-3.5 shrink-0" />
                Userscripts (.user.js / .js)
              </span>
              <button
                type="button"
                onClick={() => void handleAddScript()}
                title="Adicionar arquivo .user.js ou .js"
                className="mg-btn-icon"
              >
                <Icon icon="solar:folder-with-files-bold-duotone" className="w-[18px] h-[18px] text-sky-400" />
              </button>
            </div>

            {scripts.length === 0 ? (
              <p className="text-[11px] text-white/35">Nenhum script adicionado.</p>
            ) : (
              <div className="space-y-1.5 max-h-24 overflow-y-auto pr-0.5">
                {scripts.map((sc) => (
                  <div
                    key={sc.id}
                    className="flex items-center justify-between gap-2 rounded-md bg-[#141414] border border-white/[0.06] px-2.5 py-2"
                  >
                    <div className="min-w-0">
                      <p className="text-xs text-white/90 truncate">{sc.name}</p>
                      <p className="text-[10px] text-white/35 truncate" title={sc.path}>{sc.path}</p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          setScripts((prev) =>
                            prev.map((item) => (item.id === sc.id ? { ...item, enabled: !item.enabled } : item)),
                          )
                        }
                        title={sc.enabled ? 'Desligar' : 'Ligar'}
                        className="mg-btn-icon"
                      >
                        {sc.enabled ? (
                          <Icon icon="solar:power-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
                        ) : (
                          <Icon icon="solar:play-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setScripts((prev) => prev.filter((item) => item.id !== sc.id))}
                        title="Remover"
                        className="mg-btn-icon"
                      >
                        <Icon icon="solar:trash-bin-trash-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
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
          form="midgard-extensions-form"
          disabled={saving}
          title="Salvar alterações"
          className="mg-btn-icon h-9 w-9 bg-[#141414] hover:bg-[#1E1E1E]"
        >
          <svg viewBox="0 0 16 16" className="w-4 h-4 text-emerald-400" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
          </svg>
        </button>
      </div>
    </div>
  );
}
