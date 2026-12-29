import { Icon } from '@iconify/react';
import { useEffect, useRef, useState } from 'react';
import type { Slot, SlotExtension, SlotScript } from '../../shared/types';
import type { ConfirmRequest } from './ConfirmModal';

interface Resources {
  extensions: SlotExtension[];
  scripts: SlotScript[];
}

interface ExtensionsModalProps {
  slot: Slot;
  onSave: (patch: Resources) => Promise<void>;
  onRequestConfirm: (req: ConfirmRequest) => void;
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

const HUNT_EXTENSION: SearchItem = {
  id: 'mhnplloljgchpfpcpbhmcokmnefodjnh',
  name: '/hunt for PokeIdle',
  suggested: true,
};

const SAVE_ERROR = 'Não foi possível salvar as alterações.';

function newResourceId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function folderName(resourcePath: string): string {
  return resourcePath.split(/[\\/]/).pop() ?? '';
}

export function ExtensionsModal({ slot, onSave, onRequestConfirm }: ExtensionsModalProps) {
  const [resources, setResources] = useState<Resources>(() => ({
    extensions: slot.extensions ?? [],
    scripts: slot.scripts ?? [],
  }));
  const { extensions, scripts } = resources;
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<SearchItem[]>([]);
  const [searchedOnce, setSearchedOnce] = useState(false);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [updatingPath, setUpdatingPath] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [extMeta, setExtMeta] = useState<Record<string, ExtensionMeta>>({});
  const [availableUpdates, setAvailableUpdates] = useState<Record<string, boolean>>({});
  const mountedRef = useRef(true);
  const resourcesRef = useRef(resources);
  const persistedRef = useRef(resources);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const requestedMetaRef = useRef(new Set<string>());
  const checkedUpdatesRef = useRef(new Set<string>());
  const huntExtension = extensions.find((ext) => folderName(ext.path) === HUNT_EXTENSION.id);
  const huntIcon = huntExtension ? extMeta[huntExtension.path]?.icon : undefined;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Edits are applied optimistically and saved in order; a failed save rolls back only if no newer edit exists.
  const commitResources = (update: (current: Resources) => Resources): Promise<void> => {
    const next = update(resourcesRef.current);
    if (next === resourcesRef.current) return saveQueueRef.current;
    resourcesRef.current = next;
    setResources(next);
    setError('');
    const task = saveQueueRef.current.then(async () => {
      try {
        await onSave(next);
        persistedRef.current = next;
      } catch {
        if (resourcesRef.current === next) {
          resourcesRef.current = persistedRef.current;
          if (mountedRef.current) setResources(persistedRef.current);
        }
        if (mountedRef.current) setError(SAVE_ERROR);
      }
    });
    saveQueueRef.current = task;
    return task;
  };

  const updateExtensions = (update: (current: SlotExtension[]) => SlotExtension[]) =>
    commitResources((current) => {
      const nextExtensions = update(current.extensions);
      return nextExtensions === current.extensions ? current : { ...current, extensions: nextExtensions };
    });

  const updateScripts = (update: (current: SlotScript[]) => SlotScript[]) =>
    commitResources((current) => {
      const nextScripts = update(current.scripts);
      return nextScripts === current.scripts ? current : { ...current, scripts: nextScripts };
    });

  const refreshExtensionMeta = (paths: string[]) => {
    for (const p of paths) requestedMetaRef.current.add(p);
    window.midgard
      .getExtensionsMeta(paths)
      .then((meta) => {
        if (mountedRef.current) setExtMeta((prev) => ({ ...prev, ...meta }));
      })
      .catch(() => {
        for (const p of paths) requestedMetaRef.current.delete(p);
      });
  };

  useEffect(() => {
    const missing = extensions.map((ext) => ext.path).filter((p) => !requestedMetaRef.current.has(p));
    if (missing.length > 0) refreshExtensionMeta(missing);
  });

  useEffect(() => {
    for (const ext of extensions) {
      const extPath = ext.path;
      if (!extMeta[extPath]?.managed || checkedUpdatesRef.current.has(extPath)) continue;
      checkedUpdatesRef.current.add(extPath);
      window.midgard
        .checkExtensionUpdate(extPath)
        .then((result) => {
          const available = result.available;
          if (mountedRef.current && typeof available === 'boolean') {
            setAvailableUpdates((current) => ({ ...current, [extPath]: available }));
          }
        })
        .catch(() => {
          checkedUpdatesRef.current.delete(extPath);
        });
    }
  }, [extensions, extMeta]);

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
      const installedPath = res.path;
      await updateExtensions((current) =>
        current.some((ext) => ext.path === installedPath)
          ? current
          : [
              ...current,
              { id: newResourceId(), name: res.name || item.name, path: installedPath, enabled: true },
            ],
      );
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
    const pickedPath = picked.path;
    await updateExtensions((current) =>
      current.some((ext) => ext.path === pickedPath)
        ? current
        : [
            ...current,
            { id: newResourceId(), name: picked.name || 'Extensão', path: pickedPath, enabled: true },
          ],
    );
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
        const updatedPath = res.path;
        setAvailableUpdates((current) => ({ ...current, [ext.path]: false }));
        await updateExtensions((current) =>
          current.map((item) =>
            item.path === ext.path ? { ...item, path: updatedPath, name: res.name || item.name } : item,
          ),
        );
        refreshExtensionMeta([updatedPath]);
        setNotice(`Atualizada para v${res.version}.`);
      }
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
    const pickedPath = picked.path;
    await updateScripts((current) =>
      current.some((script) => script.path === pickedPath)
        ? current
        : [
            ...current,
            { id: newResourceId(), name: picked.name || 'Script', path: pickedPath, enabled: true },
          ],
    );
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
                        void updateExtensions((current) =>
                          current.map((item) =>
                            item.id === ext.id ? { ...item, enabled: !item.enabled } : item,
                          ),
                        )
                      }
                      onRemove={() =>
                        onRequestConfirm({
                          message: `Remover "${extMeta[ext.path]?.name || ext.name}"?`,
                          icon: 'solar:trash-bin-trash-bold-duotone',
                          iconClassName: 'text-rose-400',
                          onConfirm: () =>
                            void updateExtensions((current) => current.filter((item) => item.id !== ext.id)),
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
                        void updateScripts((current) =>
                          current.map((item) =>
                            item.id === sc.id ? { ...item, enabled: !item.enabled } : item,
                          ),
                        )
                      }
                      onRemove={() =>
                        onRequestConfirm({
                          message: `Remover "${sc.name}"?`,
                          icon: 'solar:trash-bin-trash-bold-duotone',
                          iconClassName: 'text-rose-400',
                          onConfirm: () =>
                            void updateScripts((current) => current.filter((item) => item.id !== sc.id)),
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
                  <p className="text-xs font-medium text-white/90">{HUNT_EXTENSION.name}</p>
                  <p className="mt-0.5 text-[10px] text-amber-400/75">Sugestão para PokeIdle</p>
                </div>
                <button
                  type="button"
                  disabled={Boolean(installingId || updatingPath || huntExtension)}
                  onClick={() => void handleInstallFromStore(HUNT_EXTENSION)}
                  title={huntExtension ? 'Já instalado' : 'Instalar'}
                  className="mg-btn-icon shrink-0"
                >
                  {huntExtension ? (
                    <Icon icon="solar:check-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
                  ) : (
                    <Icon
                      icon={
                        installingId === HUNT_EXTENSION.id
                          ? 'solar:refresh-bold-duotone'
                          : 'solar:download-minimalistic-bold-duotone'
                      }
                      className={`w-[18px] h-[18px] text-emerald-400 ${installingId === HUNT_EXTENSION.id ? 'animate-spin' : ''}`}
                    />
                  )}
                </button>
              </div>
            )}
            {searchResults.length > 0 && (
              <div className="rounded-md bg-[#0A0A0A] border border-white/[0.06] p-3 space-y-2">
                <div className="space-y-2">
                  {searchResults.map((item) => {
                    const alreadyAdded = extensions.some((ext) => {
                      const folder = folderName(ext.path);
                      return folder === item.id || folder.startsWith(`${item.id}-v`);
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
