import { Icon } from '@iconify/react';
import { type FormEvent, useEffect, useState } from 'react';
import type { Slot, SlotExtension, SlotScript } from '../../shared/types';
import type { ConfirmRequest } from './ConfirmModal';

interface ExtensionsModalProps {
  slot: Slot;
  initialQuery?: string;
  onSave: (patch: { extensions: SlotExtension[]; scripts: SlotScript[] }) => Promise<void>;
  onRequestConfirm: (req: ConfirmRequest) => void;
  onClose: () => void;
}

interface SearchItem {
  id: string;
  name: string;
  iconUrl?: string;
}

interface ExtensionMeta {
  name?: string;
  icon?: string;
  version?: string;
}

function ResourceItemRow({
  item,
  meta,
  kind,
  onToggle,
  onRemove,
}: {
  item: { id: string; name: string; path: string; enabled: boolean };
  meta?: ExtensionMeta;
  kind: 'extension' | 'script';
  onToggle: () => void;
  onRemove: () => void;
}) {
  const displayName = meta?.name || item.name;
  const subtitle =
    kind === 'extension'
      ? `${meta?.version ? `v${meta.version} · ` : ''}${item.enabled ? 'Ativa' : 'Desativada'}`
      : item.path;
  return (
    <div
      title={item.path}
      className="flex items-center justify-between gap-2.5 rounded-md bg-[#141414] border border-white/[0.06] px-2.5 py-2"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        {kind === 'extension' && (
          <div className="w-8 h-8 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center shrink-0 overflow-hidden">
            {meta?.icon ? (
              <img src={meta.icon} alt={displayName} className="w-6 h-6 object-contain" />
            ) : (
              <Icon icon="solar:widget-4-bold-duotone" className="w-4 h-4 text-amber-400/75" />
            )}
          </div>
        )}
        <div className="min-w-0">
          <p className="text-xs font-medium text-white/90 truncate">{displayName}</p>
          <p className="text-[10px] text-white/40 truncate">{subtitle}</p>
        </div>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <button type="button" onClick={onToggle} className="mg-btn-icon">
          {item.enabled ? (
            <Icon icon="solar:power-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
          ) : (
            <Icon icon="solar:play-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
          )}
        </button>
        <button type="button" onClick={onRemove} className="mg-btn-icon">
          <Icon icon="solar:trash-bin-trash-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
        </button>
      </div>
    </div>
  );
}

export function ExtensionsModal({
  slot,
  initialQuery,
  onSave,
  onRequestConfirm,
  onClose,
}: ExtensionsModalProps) {
  const [extensions, setExtensions] = useState<SlotExtension[]>(() => slot.extensions ?? []);
  const [scripts, setScripts] = useState<SlotScript[]>(() => slot.scripts ?? []);
  const [query, setQuery] = useState(initialQuery ?? '');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<SearchItem[]>([]);
  const [searchedOnce, setSearchedOnce] = useState(false);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [extMeta, setExtMeta] = useState<Record<string, ExtensionMeta>>({});

  useEffect(() => {
    const paths = extensions.map((e) => e.path);
    if (paths.length === 0) return;
    let cancelled = false;
    void window.midgard.getExtensionsMeta(paths).then((res) => {
      if (!cancelled) setExtMeta((prev) => ({ ...prev, ...res }));
    });
    return () => {
      cancelled = true;
    };
  }, [extensions]);

  useEffect(() => {
    const q = initialQuery?.trim();
    if (!q) return;
    let cancelled = false;
    setError('');
    setSearching(true);
    setSearchedOnce(true);
    void window.midgard
      .searchExtensions(q)
      .then((res) => {
        if (cancelled) return;
        if (res.error) {
          setError(res.error);
          setSearchResults([]);
        } else {
          setSearchResults(res.results ?? []);
        }
      })
      .finally(() => {
        if (!cancelled) setSearching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initialQuery]);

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
    setError('');
    setSaving(true);
    try {
      await onSave({ extensions, scripts });
      onClose();
    } catch {
      setError('Não foi possível salvar as alterações.');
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
            <Icon icon="solar:widget-plus-bold-duotone" className="w-5 h-5 text-amber-400" />
          </div>

          <div className="text-center pb-1">
            <p className="text-xs font-medium text-white">{slot.name}</p>
          </div>

          <div className="rounded-md bg-[#0A0A0A] border border-white/[0.06] p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-400">
                <Icon icon="solar:widget-plus-bold-duotone" className="w-3.5 h-3.5 shrink-0" />
                Extensões Chrome
              </span>
              <button type="button" onClick={() => void handleAddExtension()} className="mg-btn-icon">
                <Icon
                  icon="solar:folder-with-files-bold-duotone"
                  className="w-[18px] h-[18px] text-amber-400"
                />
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
                className="mg-btn-icon shrink-0"
              >
                {searching ? (
                  <Icon
                    icon="solar:refresh-bold-duotone"
                    className="w-[18px] h-[18px] text-sky-400 animate-spin"
                  />
                ) : (
                  <Icon icon="solar:magnifer-bold-duotone" className="w-[18px] h-[18px] text-sky-400" />
                )}
              </button>
            </div>

            {searchedOnce && !searching && searchResults.length === 0 && !error && (
              <p className="text-[11px] text-white/35">Nenhuma extensão encontrada.</p>
            )}

            {searchResults.length > 0 && (
              <div className="space-y-1 max-h-28 overflow-y-auto pr-0.5 border-t border-white/[0.06] pt-2">
                {searchResults.map((item) => {
                  const alreadyAdded = extensions.some((e) => e.path.split(/[\\/]/).pop() === item.id);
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
                          <Icon
                            icon="solar:widget-plus-bold-duotone"
                            className="w-4 h-4 text-amber-400 shrink-0"
                          />
                        )}
                        <span className="text-xs text-white/90 truncate">{item.name}</span>
                      </div>
                      <button
                        type="button"
                        disabled={Boolean(installingId) || alreadyAdded}
                        onClick={() => void handleInstallFromStore(item)}
                        className="mg-btn-icon shrink-0"
                      >
                        {alreadyAdded && !busy ? (
                          <Icon
                            icon="solar:check-bold-duotone"
                            className="w-[18px] h-[18px] text-emerald-400"
                          />
                        ) : (
                          <Icon
                            icon={
                              busy ? 'solar:refresh-bold-duotone' : 'solar:download-minimalistic-bold-duotone'
                            }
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
                  <ResourceItemRow
                    key={ext.id}
                    item={ext}
                    kind="extension"
                    meta={extMeta[ext.path]}
                    onToggle={() =>
                      setExtensions((prev) =>
                        prev.map((item) => (item.id === ext.id ? { ...item, enabled: !item.enabled } : item)),
                      )
                    }
                    onRemove={() =>
                      onRequestConfirm({
                        message: `Remover "${extMeta[ext.path]?.name || ext.name}"?`,
                        icon: 'solar:trash-bin-trash-bold-duotone',
                        iconClassName: 'text-rose-400',
                        onConfirm: () => setExtensions((prev) => prev.filter((item) => item.id !== ext.id)),
                      })
                    }
                  />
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
              <button type="button" onClick={() => void handleAddScript()} className="mg-btn-icon">
                <Icon
                  icon="solar:folder-with-files-bold-duotone"
                  className="w-[18px] h-[18px] text-sky-400"
                />
              </button>
            </div>

            {scripts.length === 0 ? (
              <p className="text-[11px] text-white/35">Nenhum script adicionado.</p>
            ) : (
              <div className="space-y-1.5 max-h-24 overflow-y-auto pr-0.5">
                {scripts.map((sc) => (
                  <ResourceItemRow
                    key={sc.id}
                    item={sc}
                    kind="script"
                    onToggle={() =>
                      setScripts((prev) =>
                        prev.map((item) => (item.id === sc.id ? { ...item, enabled: !item.enabled } : item)),
                      )
                    }
                    onRemove={() =>
                      onRequestConfirm({
                        message: `Remover "${sc.name}"?`,
                        icon: 'solar:trash-bin-trash-bold-duotone',
                        iconClassName: 'text-rose-400',
                        onConfirm: () => setScripts((prev) => prev.filter((item) => item.id !== sc.id)),
                      })
                    }
                  />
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
          className="mg-btn-icon h-9 w-9 bg-[#141414] hover:bg-[#1E1E1E]"
        >
          <Icon icon="solar:close-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
        </button>

        <button
          type="submit"
          form="midgard-extensions-form"
          disabled={saving}
          className="mg-btn-icon h-9 w-9 bg-[#141414] hover:bg-[#1E1E1E]"
        >
          {saving ? (
            <Icon icon="solar:refresh-bold-duotone" className="w-4 h-4 text-emerald-400 animate-spin" />
          ) : (
            <Icon icon="solar:check-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
          )}
        </button>
      </div>
    </div>
  );
}
