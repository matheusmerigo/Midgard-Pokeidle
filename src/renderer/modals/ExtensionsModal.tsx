import { Icon } from '@iconify/react';
import { useEffect, useRef, useState } from 'react';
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
  suggested?: boolean;
}

interface ExtensionMeta {
  name?: string;
  icon?: string;
  version?: string;
  managed?: boolean;
}

function ResourceItemRow({
  item,
  meta,
  kind,
  onToggle,
  onRemove,
  onUpdate,
  updating = false,
}: {
  item: { id: string; name: string; path: string; enabled: boolean };
  meta?: ExtensionMeta;
  kind: 'extension' | 'script';
  onToggle: () => void;
  onRemove: () => void;
  onUpdate?: () => void;
  updating?: boolean;
}) {
  const displayName = meta?.name || item.name;
  const subtitle = kind === 'extension' ? (meta?.version ? `v${meta.version}` : '') : item.path;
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
        {onUpdate && (
          <button
            type="button"
            onClick={onUpdate}
            disabled={updating}
            title="Verificar atualização"
            aria-label={`Atualizar ${displayName}`}
            className="mg-btn-icon"
          >
            <Icon
              icon={updating ? 'solar:refresh-bold-duotone' : 'solar:download-minimalistic-bold-duotone'}
              className={`w-[18px] h-[18px] ${updating ? 'text-amber-400 animate-spin' : 'text-emerald-400'}`}
            />
          </button>
        )}
        <button type="button" onClick={onToggle} disabled={updating} className="mg-btn-icon">
          {item.enabled ? (
            <Icon icon="solar:power-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
          ) : (
            <Icon icon="solar:play-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
          )}
        </button>
        <button type="button" onClick={onRemove} disabled={updating} className="mg-btn-icon">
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
  const [updatingPath, setUpdatingPath] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const savingRef = useRef(false);
  const initialResources = useRef(
    JSON.stringify({ extensions: slot.extensions ?? [], scripts: slot.scripts ?? [] }),
  );
  const [extMeta, setExtMeta] = useState<Record<string, ExtensionMeta>>({});
  const [availableUpdates, setAvailableUpdates] = useState<Record<string, boolean>>({});
  const suggestedHunt: SearchItem = {
    id: 'mhnplloljgchpfpcpbhmcokmnefodjnh',
    name: '/hunt for PokeIdle',
    suggested: true,
  };
  const huntIcon = extensions.find((ext) => ext.path.split(/[\\/]/).pop() === suggestedHunt.id)
    ? extMeta[extensions.find((ext) => ext.path.split(/[\\/]/).pop() === suggestedHunt.id)!.path]?.icon
    : undefined;
  const catalogItems = searchResults;

  const saveAndClose = async () => {
    if (savingRef.current || updatingPath || installingId) return;
    const resources = { extensions, scripts };
    if (JSON.stringify(resources) === initialResources.current) {
      onClose();
      return;
    }
    savingRef.current = true;
    setError('');
    try {
      await onSave(resources);
      onClose();
    } catch {
      setError('Não foi possível salvar as alterações.');
    } finally {
      savingRef.current = false;
    }
  };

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
    let cancelled = false;
    for (const ext of extensions) {
      if (!extMeta[ext.path]?.managed) continue;
      void window.midgard
        .checkExtensionUpdate(ext.path)
        .then((result) => {
          if (!cancelled && typeof result.available === 'boolean') {
            setAvailableUpdates((current) => ({ ...current, [ext.path]: result.available! }));
          }
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [extensions, extMeta]);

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
      if (e.key === 'Escape') void saveAndClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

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
    if (installingId || updatingPath) return;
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

  const handleUpdate = async (ext: SlotExtension) => {
    if (updatingPath) return;
    setError('');
    setNotice('');
    setUpdatingPath(ext.path);
    try {
      const res = await window.midgard.updateWebStoreExtension(ext.path);
      if (res.error || !res.path) {
        setError(res.error || 'Não foi possível verificar a atualização.');
        return;
      }
      if (res.updated) {
        setAvailableUpdates((current) => ({ ...current, [ext.path]: false }));
        setExtensions((prev) =>
          prev.map((item) =>
            item.path === ext.path ? { ...item, path: res.path!, name: res.name || item.name } : item,
          ),
        );
        void window.midgard
          .getExtensionsMeta([res.path])
          .then((meta) => {
            setExtMeta((prev) => ({ ...prev, ...meta }));
          })
          .catch(() => {});
      }
      if (res.updated) setNotice(`Atualizada para v${res.version}.`);
    } catch {
      setError('Não foi possível verificar a atualização.');
    } finally {
      setUpdatingPath(null);
    }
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

  return (
    <div className="h-full w-full overflow-hidden rounded-md bg-[#101010] border border-white/[0.06] p-2">
      <div className="h-full w-full">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-2 h-full min-h-0">
          <section className="min-h-0 overflow-y-auto flex flex-col gap-2">
            <div className="flex-1 min-h-0 rounded-md border border-white/[0.06] bg-[#141414] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-400">
                  <Icon icon="solar:widget-plus-bold-duotone" className="w-3.5 h-3.5" />
                  Extensões Chrome
                </span>
                <button
                  type="button"
                  onClick={() => void handleAddExtension()}
                  className="mg-btn-icon"
                  title="Adicionar pasta de extensão"
                >
                  <Icon
                    icon="solar:folder-with-files-bold-duotone"
                    className="w-[18px] h-[18px] text-amber-400"
                  />
                </button>
              </div>
              {extensions.length > 0 && (
                <div className="space-y-1.5">
                  {extensions.map((ext) => (
                    <ResourceItemRow
                      key={ext.id}
                      item={ext}
                      kind="extension"
                      meta={extMeta[ext.path]}
                      onUpdate={
                        availableUpdates[ext.path] && slot.extensions?.some((item) => item.path === ext.path)
                          ? () => void handleUpdate(ext)
                          : undefined
                      }
                      updating={updatingPath === ext.path}
                      onToggle={() =>
                        setExtensions((prev) =>
                          prev.map((item) =>
                            item.id === ext.id ? { ...item, enabled: !item.enabled } : item,
                          ),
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
            <div className="flex-1 min-h-0 rounded-md border border-white/[0.06] bg-[#141414] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-400">
                  <Icon icon="solar:code-square-bold-duotone" className="w-3.5 h-3.5" />
                  Userscripts
                </span>
                <button
                  type="button"
                  onClick={() => void handleAddScript()}
                  className="mg-btn-icon"
                  title="Adicionar script"
                >
                  <Icon
                    icon="solar:folder-with-files-bold-duotone"
                    className="w-[18px] h-[18px] text-sky-400"
                  />
                </button>
              </div>
              {scripts.length > 0 && (
                <div className="space-y-1.5">
                  {scripts.map((sc) => (
                    <ResourceItemRow
                      key={sc.id}
                      item={sc}
                      kind="script"
                      onToggle={() =>
                        setScripts((prev) =>
                          prev.map((item) =>
                            item.id === sc.id ? { ...item, enabled: !item.enabled } : item,
                          ),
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
          </section>

          <section className="rounded-md border border-white/[0.06] bg-[#141414] p-3.5 space-y-3 overflow-y-auto">
            <div className="flex items-center gap-2">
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
                placeholder="Nome, link ou ID da extensão"
                className="min-w-0 flex-1 rounded-md bg-[#0A0A0A] border border-white/[0.08] px-3 py-2 text-xs text-white placeholder:text-white/30 focus:outline-none focus:border-white/30"
              />
              <button
                type="button"
                onClick={() => void handleSearch()}
                disabled={searching || !query.trim()}
                className="mg-btn-icon"
                aria-label="Buscar"
              >
                <Icon
                  icon={searching ? 'solar:refresh-bold-duotone' : 'solar:magnifer-bold-duotone'}
                  className={`w-[18px] h-[18px] text-sky-400 ${searching ? 'animate-spin' : ''}`}
                />
              </button>
            </div>
            {searchedOnce && !searching && searchResults.length === 0 && !error && (
              <p className="text-xs text-white/40">Nenhuma extensão encontrada.</p>
            )}
            {!query.trim() && (
              <div className="-mt-1.5 flex min-h-[52px] items-center gap-2.5 rounded-md border border-amber-400/15 bg-amber-400/[0.035] px-2.5 py-2">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-amber-400/15 bg-[#19170D]">
                  {huntIcon ? (
                    <img src={huntIcon} alt="" className="h-6 w-6 object-contain" />
                  ) : (
                    <Icon icon="solar:widget-4-bold-duotone" className="h-[18px] w-[18px] text-amber-400" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-medium text-white/90">{suggestedHunt.name}</p>
                  <p className="mt-0.5 text-[10px] text-amber-400/75">Sugestão para PokeIdle</p>
                </div>
                {(() => {
                  const installed = extensions.some(
                    (ext) => ext.path.split(/[\\/]/).pop() === suggestedHunt.id,
                  );
                  const busy = installingId === suggestedHunt.id;
                  return (
                    <button
                      type="button"
                      disabled={Boolean(installingId || updatingPath) || installed}
                      onClick={() => void handleInstallFromStore(suggestedHunt)}
                      title={installed ? 'Já instalado' : 'Instalar'}
                      className="mg-btn-icon shrink-0"
                    >
                      {installed ? (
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
                  );
                })()}
              </div>
            )}
            {(catalogItems.length > 0 || searchedOnce) && (
              <div className="rounded-md bg-[#0A0A0A] border border-white/[0.06] p-3 space-y-2">
                <div className="space-y-2">
                  {catalogItems.map((item) => {
                    const alreadyAdded = extensions.some((ext) => {
                      const folder = ext.path.split(/[\\/]/).pop();
                      return folder === item.id || folder?.startsWith(`${item.id}-v`);
                    });
                    const busy = installingId === item.id;
                    return (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-3 rounded-md bg-[#0A0A0A] border border-white/[0.06] px-3 py-2.5"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {item.iconUrl ? (
                            <img src={item.iconUrl} alt="" className="w-8 h-8 rounded-md shrink-0" />
                          ) : (
                            <span className="w-8 h-8 rounded-md bg-[#1A1A1A] flex items-center justify-center">
                              <Icon
                                icon="solar:widget-plus-bold-duotone"
                                className="w-4 h-4 text-amber-400"
                              />
                            </span>
                          )}
                          <span className="min-w-0 block text-xs text-white/90 truncate">{item.name}</span>
                        </div>
                        <button
                          type="button"
                          disabled={Boolean(installingId || updatingPath) || alreadyAdded}
                          onClick={() => void handleInstallFromStore(item)}
                          className="mg-btn-icon shrink-0"
                          title={alreadyAdded ? 'Já instalado' : 'Instalar'}
                        >
                          {alreadyAdded && !busy ? (
                            <Icon
                              icon="solar:check-bold-duotone"
                              className="w-[18px] h-[18px] text-emerald-400"
                            />
                          ) : (
                            <Icon
                              icon={
                                busy
                                  ? 'solar:refresh-bold-duotone'
                                  : 'solar:download-minimalistic-bold-duotone'
                              }
                              className={`w-[18px] h-[18px] text-emerald-400 ${busy ? 'animate-spin' : ''}`}
                            />
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </section>
        </div>
        {(error || notice) && (
          <p className={`text-xs ${error ? 'text-rose-400' : 'text-emerald-400'}`}>{error || notice}</p>
        )}
      </div>
    </div>
  );
}
