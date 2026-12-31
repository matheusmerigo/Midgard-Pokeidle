import { Icon } from '@iconify/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import logoUrl from '../../../assets/brand/logo.png';
import boostCaptureUrl from '../../../assets/game/boosts/capture.png';
import boostShinyUrl from '../../../assets/game/boosts/shiny.png';
import boostXpUrl from '../../../assets/game/boosts/xp.png';
import type {
  AppSnapshot,
  BonusKind,
  ConnectionWatchMode,
  HubSnapshot,
  LoginPlatform,
  StreamHubSelection,
  StreamItemStatus,
  StreamPlatform,
} from '../../shared/types';
import { ConnectionAuthButtons } from '../components/ConnectionAuthButtons';
import { GoogleIcon } from '../components/GoogleIcon';
import { WebViewToolbar } from '../components/WebViewToolbar';
import { ConfirmModal, type ConfirmRequest } from '../modals/ConfirmModal';

const statusLabels: Record<StreamItemStatus['state'], string> = {
  off: 'Desativada',
  'waiting-account': 'Aguardando conta',
  loading: 'Carregando',
  watching: 'Reproduzindo',
  buffering: 'Aguardando vídeo',
  paused: 'Pausada',
  'crash-paused': 'Falhas repetidas · clique no canal para retomar',
  'no-channel': 'Indisponível',
};

function getStatusDotClass(item: StreamItemStatus): string {
  if (item.state === 'watching') return 'bg-emerald-400';
  if (item.state === 'crash-paused') return 'bg-rose-400';
  if (item.state === 'loading' || item.state === 'buffering') return 'bg-sky-400 animate-pulse';
  if (item.state === 'no-channel') return 'bg-amber-400';
  return 'bg-white/25';
}

const loginDetails: Record<LoginPlatform, { label: string; icon: string; color: string }> = {
  google: { label: 'Google', icon: 'solar:user-circle-bold-duotone', color: 'text-sky-400' },
  kick: { label: 'Kick', icon: 'ri:kick-fill', color: 'text-emerald-400' },
  twitch: { label: 'Twitch', icon: 'ri:twitch-fill', color: 'text-purple-400' },
};

interface ConnectionsPageProps {
  initialSlotId: string;
  embedded?: boolean;
  externalSnapshot?: AppSnapshot | null;
  externalSelection?: StreamHubSelection | null;
  onSelectionChange?: (selection: StreamHubSelection | null) => void;
  onSlotChange?: (slotId: string) => void;
}

export function ConnectionsPage({
  initialSlotId,
  embedded = false,
  externalSnapshot = null,
  externalSelection,
  onSelectionChange,
  onSlotChange,
}: ConnectionsPageProps) {
  const hubBridge = embedded ? window.midgard : window.midgardHub;
  const [hubSnapshot, setHubSnapshot] = useState<HubSnapshot | null>(null);
  const snapshot = embedded ? externalSnapshot : hubSnapshot;
  const [slotId, setSlotId] = useState(initialSlotId);
  const [internalSelection, setInternalSelection] = useState<StreamHubSelection | null>(null);
  const selection = embedded && externalSelection !== undefined ? externalSelection : internalSelection;
  const setSelection = useCallback(
    (next: StreamHubSelection | null) => {
      setInternalSelection(next);
      onSelectionChange?.(next);
    },
    [onSelectionChange],
  );
  const [maximized, setMaximized] = useState(false);
  const [accountPickerOpen, setAccountPickerOpen] = useState(false);
  const [configConnectionId, setConfigConnectionId] = useState<string | null>(null);
  const [configChannelInput, setConfigChannelInput] = useState('');
  const [editingConnectionId, setEditingConnectionId] = useState<string | null>(null);
  const [editingConnectionName, setEditingConnectionName] = useState('');
  const [draggedConnection, setDraggedConnection] = useState<{
    id: string;
    platform: StreamPlatform;
  } | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (initialSlotId) setSlotId(initialSlotId);
  }, [initialSlotId]);

  useEffect(() => {
    if (!embedded) return;
    setSelection(null);
  }, [embedded, setSelection]);

  useEffect(() => {
    if (slotId) onSlotChange?.(slotId);
  }, [onSlotChange, slotId]);

  useEffect(() => {
    if (embedded) return;
    let needsInitial = true;
    const offState = window.midgardHub.onState((next) => {
      needsInitial = false;
      setHubSnapshot(next);
    });
    void window.midgardHub.getSnapshot().then((next) => {
      if (needsInitial) setHubSnapshot(next);
    });
    const offMax = window.midgardHub.onStreamHubMaximized(setMaximized);
    const offFocus = window.midgardHub.onStreamHubFocus((payload) => {
      setAccountPickerOpen(false);
      setSlotId(payload.slotId);
      setSelection(payload.selection ?? null);
      void window.midgardHub.refreshStreamAuth(payload.slotId);
    });
    return () => {
      needsInitial = false;
      offState();
      offMax();
      offFocus();
    };
  }, [embedded, setSelection]);

  useEffect(() => {
    if (slotId) void hubBridge.refreshStreamAuth(slotId);
  }, [hubBridge, slotId]);

  const activeSlot = snapshot?.slots.find((s) => s.id === slotId) ?? null;
  const effectiveSlotId = activeSlot?.id ?? null;
  const fallbackId = snapshot?.slots[0]?.id;
  useEffect(() => {
    if (!snapshot || effectiveSlotId) return;
    if (selection?.kind === 'stream') setSelection(null);
    if (fallbackId) setSlotId(fallbackId);
  }, [snapshot, effectiveSlotId, fallbackId, selection?.kind, setSelection]);
  const streamStatus = effectiveSlotId ? snapshot?.streamStatus[effectiveSlotId] : undefined;
  const connections = snapshot?.connections ?? [];
  const connectionStatusMap = snapshot?.connectionStatus ?? {};
  const configConnection = connections.find((connection) => connection.id === configConnectionId) ?? null;
  const items = streamStatus?.items ?? [];

  const activeConnectionItem =
    selection?.kind === 'connection'
      ? ((selection.channel
          ? snapshot?.connectionChannelStatus?.[selection.connectionId]?.[selection.channel]
          : undefined) ??
        connectionStatusMap[selection.connectionId] ??
        null)
      : null;
  const activeStreamItem =
    selection?.kind === 'connection'
      ? activeConnectionItem
      : selection?.kind === 'stream'
        ? (items.find((i) => i.id === selection.streamId) ?? null)
        : null;
  const activeConnection =
    selection?.kind === 'connection'
      ? (connections.find((c) => c.id === selection.connectionId) ?? null)
      : selection?.kind === 'login' && selection.connectionId
        ? (connections.find((c) => c.id === selection.connectionId) ?? null)
        : null;

  useEffect(() => {
    if (snapshot && selection?.kind === 'stream' && !activeStreamItem) {
      setSelection(null);
    }
    if (
      snapshot &&
      selection?.kind === 'connection' &&
      !connections.some((c) => c.id === selection.connectionId)
    ) {
      setSelection(null);
    }
  }, [snapshot, selection, activeStreamItem, connections, setSelection]);

  useEffect(() => {
    if (!accountPickerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAccountPickerOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [accountPickerOpen]);

  const waitingForView =
    (selection?.kind === 'stream' || selection?.kind === 'connection') && !activeStreamItem?.hasView;
  const canBindStage = Boolean(
    effectiveSlotId || selection?.kind === 'connection' || selection?.kind === 'login',
  );
  const syncStageBounds = useCallback(() => {
    if (
      accountPickerOpen ||
      confirmRequest ||
      waitingForView ||
      !canBindStage ||
      !selection ||
      !stageRef.current
    ) {
      void hubBridge.setStreamHubView(null, null, null);
      return;
    }
    const box = stageRef.current.getBoundingClientRect();
    if (box.width < 2 || box.height < 2) {
      void hubBridge.setStreamHubView(null, null, null);
      return;
    }
    void hubBridge.setStreamHubView(effectiveSlotId ?? '', selection, {
      x: box.left,
      y: box.top,
      width: box.width,
      height: box.height,
    });
  }, [
    accountPickerOpen,
    canBindStage,
    confirmRequest,
    effectiveSlotId,
    hubBridge,
    selection,
    waitingForView,
  ]);

  useEffect(() => {
    syncStageBounds();
    const el = stageRef.current;
    if (!el) return;
    let rafId = 0;
    const schedule = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        syncStageBounds();
      });
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(el);
    window.addEventListener('resize', schedule);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, [syncStageBounds]);

  useEffect(() => {
    return () => {
      void hubBridge.setStreamHubView(null, null, null);
    };
  }, [hubBridge]);

  const googleLoggedIn = Boolean(streamStatus?.googleSessionDetected);
  const twitchLoggedIn = Boolean(streamStatus?.twitchLoggedIn);
  const kickLoggedIn = Boolean(streamStatus?.kickLoggedIn);
  const loginConnectionAuthenticated =
    selection?.kind === 'login' && selection.connectionId
      ? Boolean(snapshot?.connectionAuth[selection.connectionId]?.loggedIn)
      : false;

  useEffect(() => {
    if (selection?.kind !== 'login') return;
    const authenticated = selection.connectionId
      ? loginConnectionAuthenticated
      : selection.platform === 'google'
        ? googleLoggedIn
        : selection.platform === 'twitch'
          ? twitchLoggedIn
          : kickLoggedIn;
    if (!authenticated) return;
    const timer = setTimeout(() => setSelection(null), 600);
    return () => clearTimeout(timer);
  }, [googleLoggedIn, kickLoggedIn, loginConnectionAuthenticated, selection, setSelection, twitchLoggedIn]);

  const loginUsername =
    selection?.kind === 'login' && selection.connectionId
      ? snapshot?.connectionAuth[selection.connectionId]?.username
      : undefined;

  const hasDefaultName = /^(Twitch|Kick) \d+$/.test(activeConnection?.name ?? '');
  useEffect(() => {
    if (!hasDefaultName || selection?.kind !== 'login' || !selection.connectionId || !loginUsername) return;
    void hubBridge.renameStreamConnection(selection.connectionId, `@${loginUsername.replace(/^@/, '')}`);
  }, [hasDefaultName, hubBridge, loginUsername, selection]);

  if (!snapshot) {
    return (
      <div
        className={`${embedded ? 'h-full w-full' : 'h-screen w-screen bg-[#070707]'} flex items-center justify-center text-xs text-white/50`}
      >
        Carregando conexões...
      </div>
    );
  }

  const addConnection = async (platform: StreamPlatform) => {
    const connection = await hubBridge.addStreamConnection(platform);
    if (connection) setSelection({ kind: 'login', platform, connectionId: connection.id });
  };

  return (
    <div
      className={
        embedded
          ? 'h-full w-full flex flex-col text-white overflow-hidden gap-2'
          : `h-screen w-screen flex flex-col bg-dot-grid text-white overflow-hidden gap-2 ${
              maximized ? 'p-1.5' : 'p-2'
            }`
      }
    >
      {/* Top Bar (only in standalone window; embedded mode renders auth buttons in WindowBar) */}
      {!embedded && (
        <div className="h-8 shrink-0 flex items-center justify-between select-none app-drag gap-2">
          <div className="flex items-center pl-[11px] shrink-0">
            <img src={logoUrl} alt="Midgard" className="h-[18px] w-auto object-contain" />
          </div>

          <div className="flex items-center gap-1.5 shrink-0 app-no-drag">
            <ConnectionAuthButtons
              disabled={!effectiveSlotId}
              selection={selection}
              twitchLoggedIn={twitchLoggedIn}
              kickLoggedIn={kickLoggedIn}
              onSelect={(platform) => setSelection({ kind: 'login', platform })}
            />

            <div className="h-4 w-px bg-white/[0.08] mx-1" />

            <button
              type="button"
              onClick={() => void window.midgardHub.streamHubMinimize()}
              className="w-8 h-8 rounded-lg flex items-center justify-center text-white/60 hover:text-white hover:bg-white/[0.06] transition-all duration-150 ease-out cursor-pointer active:scale-[0.96]"
            >
              <Icon icon="solar:minus-bold-duotone" className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => void window.midgardHub.streamHubMaximize()}
              className="w-8 h-8 rounded-lg flex items-center justify-center text-white/60 hover:text-white hover:bg-white/[0.06] transition-all duration-150 ease-out cursor-pointer active:scale-[0.96]"
            >
              <Icon
                icon={maximized ? 'solar:minimize-bold-duotone' : 'solar:full-screen-bold-duotone'}
                className="w-4 h-4"
              />
            </button>

            <button
              type="button"
              onClick={() => void window.midgardHub.streamHubClose()}
              className="w-8 h-8 rounded-lg flex items-center justify-center text-white/60 hover:text-rose-400 hover:bg-white/[0.06] transition-all duration-150 ease-out cursor-pointer active:scale-[0.96]"
            >
              <Icon icon="solar:close-bold-duotone" className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 min-h-0 flex gap-2 overflow-hidden">
        {/* Left Sidebar */}
        <aside className="w-72 shrink-0 min-h-0 flex flex-col gap-2">
          {(
            [
              {
                platform: 'twitch' as const,
                title: 'Twitch',
                icon: 'ri:twitch-fill',
                accentClass: 'text-purple-400',
              },
              {
                platform: 'kick' as const,
                title: 'Kick',
                icon: 'ri:kick-fill',
                accentClass: 'text-emerald-400',
              },
            ] as const
          ).map((section) => {
            const sectionConnections = connections.filter((c) => c.platform === section.platform);
            return (
              <div
                key={section.platform}
                className="flex-1 min-h-0 rounded-xl border border-white/[0.08] bg-[#121212] p-3.5 flex flex-col gap-2.5"
              >
                <div className="flex items-center justify-between gap-2 shrink-0 rounded-lg bg-[#121212] border border-white/[0.08] p-2">
                  <span
                    className={`inline-flex items-center gap-2 text-xs font-medium ${section.accentClass}`}
                  >
                    <span className="w-8 h-8 rounded-lg bg-[#1A1A1A] border border-white/[0.09] flex items-center justify-center shrink-0">
                      <Icon icon={section.icon} className="w-4 h-4" />
                    </span>
                    {section.title}
                  </span>
                  <button
                    type="button"
                    onClick={() => void addConnection(section.platform)}
                    className="mg-btn-icon"
                    title={`Adicionar conta ${section.title}`}
                    aria-label={`Adicionar conta ${section.title}`}
                  >
                    <Icon
                      icon="solar:add-bold-duotone"
                      className={`w-[18px] h-[18px] ${section.accentClass}`}
                    />
                  </button>
                </div>

                {sectionConnections.length > 0 &&
                  (() => {
                    const isSectionDragging = draggedConnection?.platform === section.platform;
                    const draggedIdx = isSectionDragging
                      ? sectionConnections.findIndex((c) => c.id === draggedConnection.id)
                      : -1;
                    const showPreviewAt = (idx: number) =>
                      isSectionDragging && dropIndex === idx && idx !== draggedIdx && idx !== draggedIdx + 1;
                    return (
                      <div
                        className="flex-1 min-h-0 overflow-y-auto space-y-1.5"
                        onDragOver={(e) => {
                          if (!isSectionDragging) return;
                          e.preventDefault();
                          e.dataTransfer.dropEffect = 'move';
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          if (!isSectionDragging || !draggedConnection || dropIndex === null) {
                            setDraggedConnection(null);
                            setDropIndex(null);
                            return;
                          }
                          if (draggedIdx !== -1) {
                            const rawTarget = draggedIdx < dropIndex ? dropIndex - 1 : dropIndex;
                            const targetIndex = Math.max(
                              0,
                              Math.min(sectionConnections.length - 1, rawTarget),
                            );
                            if (targetIndex !== draggedIdx) {
                              void hubBridge.reorderStreamConnection(draggedConnection.id, targetIndex);
                            }
                          }
                          setDraggedConnection(null);
                          setDropIndex(null);
                        }}
                      >
                        {sectionConnections.map((connection, index) => {
                          const connectionAuth = snapshot?.connectionAuth[connection.id];
                          const connStatus = connectionStatusMap[connection.id];
                          const connPoints = snapshot?.connectionPoints?.[connection.id];
                          const username = connectionAuth?.username;
                          const label =
                            connection.name || (username ? `@${username.replace(/^@/, '')}` : 'Conta');
                          const streamPart =
                            connection.enabled && connStatus?.state === 'watching' && connStatus.channel
                              ? `${connStatus.channel}${connStatus.videoHeight ? ` · ${connStatus.videoHeight}p` : ''}`
                              : null;
                          const pointsPart =
                            connPoints?.balance !== undefined
                              ? `${connPoints.balance.toLocaleString('pt-BR')} pts`
                              : null;
                          const modeSubtitle = [streamPart, pointsPart].filter(Boolean).join(' · ') || null;
                          const isSelectedCard =
                            (selection?.kind === 'connection' && selection.connectionId === connection.id) ||
                            (selection === null && configConnectionId === connection.id);
                          const isEditing = editingConnectionId === connection.id;
                          const isDragging = draggedConnection?.id === connection.id;
                          const commitRename = () => {
                            const nextName = editingConnectionName.trim();
                            setEditingConnectionId(null);
                            if (nextName && nextName !== connection.name) {
                              void hubBridge.renameStreamConnection(connection.id, nextName);
                            }
                          };
                          return (
                            <div key={connection.id} className="space-y-1.5">
                              {showPreviewAt(index) && (
                                <div className="h-[50px] rounded-lg border-2 border-dashed border-white/25 bg-[#070707]/40 pointer-events-none" />
                              )}
                              <div
                                draggable={!isEditing}
                                onDragStart={(e) => {
                                  e.dataTransfer.effectAllowed = 'move';
                                  e.dataTransfer.setData('text/plain', connection.id);
                                  setDraggedConnection({ id: connection.id, platform: section.platform });
                                  setDropIndex(index);
                                }}
                                onDragOver={(e) => {
                                  if (!isSectionDragging) return;
                                  e.preventDefault();
                                  const rect = e.currentTarget.getBoundingClientRect();
                                  const next = e.clientY < rect.top + rect.height / 2 ? index : index + 1;
                                  const clamped = Math.max(0, Math.min(sectionConnections.length, next));
                                  if (clamped !== dropIndex) setDropIndex(clamped);
                                }}
                                onDragEnd={() => {
                                  setDraggedConnection(null);
                                  setDropIndex(null);
                                }}
                                className={`group/row flex items-center justify-between gap-2 rounded-lg border bg-[#121212] p-2 transition-all duration-150 ${
                                  isSelectedCard
                                    ? 'border-white/[0.11] bg-gradient-to-r from-white/[0.02] via-white/[0.008] to-transparent shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]'
                                    : 'border-white/[0.08] hover:border-white/[0.15]'
                                } ${isDragging ? 'opacity-40' : ''}`}
                              >
                                <div className="text-white/25 group-hover/row:text-white/55 cursor-grab active:cursor-grabbing shrink-0">
                                  <Icon icon="solar:grip-vertical-bold-duotone" className="w-4 h-4" />
                                </div>
                                {isEditing ? (
                                  <div className="min-w-0 flex-1 flex items-center gap-2.5">
                                    <span className="w-8 h-8 rounded-lg bg-[#1A1A1A] border border-white/[0.09] flex items-center justify-center shrink-0">
                                      <Icon
                                        icon={section.icon}
                                        className={`w-4 h-4 ${section.accentClass}`}
                                      />
                                    </span>
                                    <input
                                      type="text"
                                      value={editingConnectionName}
                                      onChange={(e) => setEditingConnectionName(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          commitRename();
                                        } else if (e.key === 'Escape') {
                                          setEditingConnectionId(null);
                                        }
                                      }}
                                      onBlur={commitRename}
                                      autoFocus
                                      maxLength={40}
                                      className="min-w-0 flex-1 h-8 rounded-lg bg-[#070707] border border-white/25 px-2.5 text-xs text-white focus:outline-none"
                                    />
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    title={isSelectedCard ? `Fechar ${label}` : `Abrir ${label}`}
                                    onClick={() => {
                                      setConfigConnectionId(isSelectedCard ? null : connection.id);
                                      setSelection(null);
                                    }}
                                    className="min-w-0 flex-1 flex items-center gap-2.5 text-left cursor-pointer"
                                  >
                                    <span className="relative w-8 h-8 rounded-lg bg-[#1A1A1A] border border-white/[0.09] flex items-center justify-center shrink-0">
                                      <Icon
                                        icon={section.icon}
                                        className={`w-4 h-4 ${section.accentClass}`}
                                      />
                                      {connStatus && (
                                        <span
                                          className={`absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[#0E0E0E] ${getStatusDotClass(connStatus)}`}
                                        />
                                      )}
                                    </span>
                                    <span className="min-w-0 flex-1">
                                      <span className="block text-xs font-medium text-white/90 truncate">
                                        {label}
                                      </span>
                                      {modeSubtitle && (
                                        <span className="block text-[10px] text-white/40 truncate">
                                          {modeSubtitle}
                                        </span>
                                      )}
                                    </span>
                                  </button>
                                )}
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <button
                                    type="button"
                                    aria-label={`Editar ${label}`}
                                    title="Editar nome"
                                    onMouseDown={(e) => {
                                      if (isEditing) e.preventDefault();
                                    }}
                                    onClick={() => {
                                      if (isEditing) {
                                        commitRename();
                                      } else {
                                        setEditingConnectionId(connection.id);
                                        setEditingConnectionName(label);
                                      }
                                    }}
                                    className="mg-btn-icon shrink-0"
                                  >
                                    <Icon
                                      icon={isEditing ? 'solar:check-bold-duotone' : 'solar:pen-bold-duotone'}
                                      className={`w-[18px] h-[18px] ${isEditing ? 'text-emerald-400' : 'text-amber-400'}`}
                                    />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={`Remover ${label}`}
                                    title="Remover conta"
                                    onClick={() => {
                                      setConfirmRequest({
                                        message: `Excluir a conta ${label}?`,
                                        detail: 'A sessão e os cookies desta conta serão removidos.',
                                        icon: 'solar:trash-bin-trash-bold-duotone',
                                        iconClassName: 'text-rose-400',
                                        onConfirm: () => {
                                          void hubBridge.removeStreamConnection(connection.id);
                                          if (configConnectionId === connection.id)
                                            setConfigConnectionId(null);
                                          if (
                                            selection?.kind === 'connection' &&
                                            selection.connectionId === connection.id
                                          ) {
                                            setSelection(null);
                                          }
                                        },
                                      });
                                    }}
                                    className="mg-btn-icon shrink-0"
                                  >
                                    <Icon
                                      icon="solar:trash-bin-trash-bold-duotone"
                                      className="w-[18px] h-[18px] text-rose-400"
                                    />
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                        {showPreviewAt(sectionConnections.length) && (
                          <div className="h-[50px] rounded-lg border-2 border-dashed border-white/25 bg-[#070707]/40 pointer-events-none" />
                        )}
                      </div>
                    );
                  })()}
              </div>
            );
          })}

          {embedded &&
            (() => {
              const autoBonus = externalSnapshot?.settings.autoBonus ?? {
                enabled: false,
                minReserve: 0,
                kinds: { xp: true, capture: false, shiny: false },
              };
              const updateAutoBonus = (patch: Partial<typeof autoBonus>) => {
                void window.midgard.updateSettings({
                  autoBonus: {
                    ...autoBonus,
                    ...patch,
                    kinds: { ...autoBonus.kinds, ...(patch.kinds ?? {}) },
                  },
                });
              };
              return (
                <div className="shrink-0 rounded-xl border border-white/[0.08] bg-[#121212] p-3.5 flex flex-col gap-2.5">
                  <div className="flex items-center justify-between gap-2 shrink-0 rounded-lg bg-[#121212] border border-white/[0.08] p-2">
                    <span className="inline-flex items-center gap-2 text-xs font-medium text-amber-400">
                      <span className="w-8 h-8 rounded-lg bg-[#1A1A1A] border border-white/[0.09] flex items-center justify-center shrink-0">
                        <Icon icon="solar:bolt-bold-duotone" className="w-4 h-4" />
                      </span>
                      Bônus
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autoBonus.enabled}
                      aria-label="Renovação automática de bônus"
                      title={autoBonus.enabled ? 'Desativar renovação' : 'Ativar renovação'}
                      onClick={() => updateAutoBonus({ enabled: !autoBonus.enabled })}
                      className="mg-btn-icon"
                    >
                      <Icon
                        icon={autoBonus.enabled ? 'solar:check-bold-duotone' : 'solar:close-bold-duotone'}
                        className={`w-[18px] h-[18px] ${
                          autoBonus.enabled ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      />
                    </button>
                  </div>

                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: 'xp', label: 'XP', icon: boostXpUrl },
                        { id: 'capture', label: 'Captura', icon: boostCaptureUrl },
                        { id: 'shiny', label: 'Shiny', icon: boostShinyUrl },
                      ] as { id: BonusKind; label: string; icon: string }[]
                    ).map((item) => {
                      const active = autoBonus.kinds[item.id];
                      return (
                        <button
                          key={item.id}
                          type="button"
                          title={item.label}
                          aria-label={item.label}
                          onClick={() =>
                            updateAutoBonus({ kinds: { ...autoBonus.kinds, [item.id]: !active } })
                          }
                          className={`group h-8 rounded-lg border flex items-center justify-center transition-all cursor-pointer active:bg-[#1A1A1A] active:border-white/[0.11] ${
                            active
                              ? 'bg-[#1A1A1A] border-white/[0.11] bg-gradient-to-r from-white/[0.02] via-white/[0.008] to-transparent shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]'
                              : 'bg-[#1A1A1A] border-white/[0.09] hover:border-white/[0.15]'
                          }`}
                        >
                          <img
                            src={item.icon}
                            alt={item.label}
                            className={`w-6 h-6 object-contain shrink-0 [image-rendering:pixelated] transition-opacity ${
                              active ? 'opacity-100' : 'opacity-65 group-hover:opacity-100'
                            }`}
                          />
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex items-center justify-center gap-2.5">
                    <span className="text-[11px] text-white/55">Reserva mínima</span>
                    <input
                      type="number"
                      min={0}
                      step={100}
                      value={autoBonus.minReserve}
                      onChange={(e) =>
                        updateAutoBonus({ minReserve: Math.max(0, Number(e.target.value) || 0) })
                      }
                      className="w-24 h-8 rounded-lg bg-[#070707] border border-white/[0.09] px-2 text-xs text-white text-center tabular-nums focus:outline-none focus:border-white/[0.11]"
                    />
                  </div>
                </div>
              );
            })()}
        </aside>

        {/* Right Stage */}
        <section className="flex-1 min-w-0 rounded-xl bg-[#121212] border border-white/[0.08] flex flex-col overflow-hidden">
          {selection ? (
            <>
              {(() => {
                const connected =
                  selection.kind === 'login'
                    ? selection.connectionId
                      ? loginConnectionAuthenticated
                      : selection.platform === 'google'
                        ? googleLoggedIn
                        : selection.platform === 'twitch'
                          ? twitchLoggedIn
                          : kickLoggedIn
                    : selection.kind === 'connection'
                      ? Boolean(snapshot?.connectionAuth[selection.connectionId]?.loggedIn)
                      : activeStreamItem?.platform === 'twitch'
                        ? twitchLoggedIn
                        : kickLoggedIn;
                return (
                  <WebViewToolbar
                    title={
                      selection.kind === 'login'
                        ? `${loginDetails[selection.platform].label} · ${activeConnection?.name ?? activeSlot?.name ?? 'Login'}`
                        : `${activeStreamItem?.channel || 'Live'} · ${activeConnection?.name ?? activeSlot?.name ?? 'Conta'}`
                    }
                    icon={
                      selection.kind === 'login' && selection.platform === 'google' ? (
                        <GoogleIcon colored className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <Icon
                          icon={
                            selection.kind === 'login'
                              ? loginDetails[selection.platform].icon
                              : loginDetails[activeStreamItem?.platform ?? 'twitch'].icon
                          }
                          className={`w-3.5 h-3.5 shrink-0 ${
                            selection.kind === 'login'
                              ? loginDetails[selection.platform].color
                              : loginDetails[activeStreamItem?.platform ?? 'twitch'].color
                          }`}
                        />
                      )
                    }
                    connected={connected}
                    connectedTitle="Conta conectada"
                    disconnectedTitle="Conta não conectada"
                    onBack={() =>
                      void hubBridge.controlStreamHubView(effectiveSlotId ?? '', selection, 'back')
                    }
                    onReload={() =>
                      void hubBridge.controlStreamHubView(effectiveSlotId ?? '', selection, 'reload')
                    }
                    onHome={() =>
                      void hubBridge.controlStreamHubView(effectiveSlotId ?? '', selection, 'home')
                    }
                    onConnectionClick={() => {
                      if (!connected && selection.kind !== 'login') {
                        const platform =
                          selection.kind === 'connection'
                            ? activeConnection?.platform
                            : activeStreamItem?.platform;
                        if (platform) {
                          setSelection({
                            kind: 'login',
                            platform,
                            connectionId:
                              selection.kind === 'connection' ? selection.connectionId : undefined,
                          });
                        }
                      }
                    }}
                    onClose={() => setSelection(null)}
                    extraRight={
                      <>
                        {selection.kind !== 'login' && (
                          <span className="text-[11px] text-white/40 hidden sm:inline">
                            {activeStreamItem && statusLabels[activeStreamItem.state]}
                            {activeStreamItem?.videoHeight ? ` · ${activeStreamItem.videoHeight}p` : ''}
                            {activeStreamItem?.hasView &&
                              (activeStreamItem.audioMuted !== false ? ' · Silenciada' : ' · Áudio ativo')}
                          </span>
                        )}
                        {selection.kind !== 'login' && activeStreamItem?.hasView && (
                          <button
                            type="button"
                            title={
                              activeStreamItem.audioMuted !== false
                                ? 'Ativar áudio da live'
                                : 'Silenciar live'
                            }
                            aria-label={
                              activeStreamItem.audioMuted !== false
                                ? 'Ativar áudio da live'
                                : 'Silenciar live'
                            }
                            onClick={() =>
                              void hubBridge.controlStreamHubView(
                                effectiveSlotId ?? '',
                                selection,
                                'toggle-audio',
                              )
                            }
                            className="h-6 w-6 rounded bg-[#1A1A1A] border border-white/[0.09] hover:bg-[#222222] hover:border-white/[0.15] text-white/75 hover:text-white flex items-center justify-center transition-all duration-150 ease-out cursor-pointer active:scale-[0.96]"
                          >
                            <Icon
                              icon={
                                activeStreamItem.audioMuted !== false
                                  ? 'solar:volume-cross-bold-duotone'
                                  : 'solar:volume-loud-bold-duotone'
                              }
                              className={`w-3.5 h-3.5 ${
                                activeStreamItem.audioMuted !== false ? 'text-white/45' : 'text-emerald-400'
                              }`}
                            />
                          </button>
                        )}
                        {selection.kind === 'connection' && (
                          <button
                            type="button"
                            title="Configurar canais desta conta"
                            onClick={() => {
                              setConfigConnectionId(selection.connectionId);
                              setSelection(null);
                            }}
                            className="h-6 px-2 rounded bg-[#1A1A1A] border border-white/[0.09] hover:bg-[#222222] hover:border-white/[0.15] text-[11px] text-white/75 hover:text-white flex items-center gap-1 cursor-pointer"
                          >
                            <Icon icon="solar:settings-bold-duotone" className="w-3 h-3 text-sky-400" />
                            <span>Canais</span>
                          </button>
                        )}
                      </>
                    }
                  />
                );
              })()}
              <div ref={stageRef} className="flex-1 min-h-0 bg-[#121212]" />
            </>
          ) : configConnection ? (
            (() => {
              const auth = snapshot?.connectionAuth[configConnection.id];
              const connStatus = connectionStatusMap[configConnection.id];
              const watchMode: ConnectionWatchMode = configConnection.watchMode ?? 'global';
              const channels = configConnection.channels ?? [];
              const official = snapshot?.officialStreams?.[configConnection.platform] ?? [];
              return (
                <div key={configConnection.id} className="flex flex-1 min-h-0 flex-col mg-tab-enter">
                  <div className="flex items-center justify-between gap-3 p-3.5 border-b border-white/[0.08] shrink-0">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="h-9 w-9 rounded-lg bg-[#1A1A1A] border border-white/[0.09] flex items-center justify-center shrink-0">
                        <Icon
                          icon={configConnection.platform === 'twitch' ? 'ri:twitch-fill' : 'ri:kick-fill'}
                          className={`h-5 w-5 ${configConnection.platform === 'twitch' ? 'text-purple-400' : 'text-emerald-400'}`}
                        />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h2 className="text-sm font-semibold text-white truncate">
                            {configConnection.name}
                          </h2>
                          {connStatus && (
                            <span
                              className={`h-2 w-2 rounded-full shrink-0 ${getStatusDotClass(connStatus)}`}
                            />
                          )}
                        </div>
                        {auth?.loggedIn && (
                          <p className="text-[11px] text-white/45 truncate">
                            {`Conectada como @${(auth.username || configConnection.name).replace(/^@/, '')}`}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        title={auth?.loggedIn ? 'Conta conectada' : 'Conectar conta'}
                        aria-label={auth?.loggedIn ? 'Conta conectada' : 'Conectar conta'}
                        onClick={() =>
                          setSelection({
                            kind: 'login',
                            platform: configConnection.platform,
                            connectionId: configConnection.id,
                          })
                        }
                        className="mg-btn-icon group"
                      >
                        <Icon
                          icon={auth?.loggedIn ? 'solar:link-bold-duotone' : 'solar:unlink-bold-duotone'}
                          className={`w-[18px] h-[18px] transition-colors ${auth?.loggedIn ? 'text-emerald-400' : 'text-white/40 group-hover:text-white'}`}
                        />
                      </button>
                    </div>
                  </div>

                  <div className="flex-1 min-h-0 flex flex-col p-3.5 gap-3 overflow-hidden">
                    <div className="grid grid-cols-2 gap-2 shrink-0">
                      {(
                        [
                          { id: 'global', label: 'Recomendados', icon: 'solar:globe-bold-duotone' },
                          { id: 'fixed', label: 'Salvos', icon: 'solar:pin-bold-duotone' },
                        ] as const
                      ).map((opt) => {
                        const selected =
                          opt.id === 'global' ? watchMode === 'global' : watchMode !== 'global';
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            title={opt.label}
                            aria-label={opt.label}
                            onClick={() =>
                              void hubBridge.updateStreamConnection(configConnection.id, {
                                watchMode: opt.id,
                              })
                            }
                            className={`h-8 rounded-lg border flex items-center justify-center transition-all cursor-pointer active:bg-[#1A1A1A] active:border-white/[0.11] ${
                              selected
                                ? 'bg-[#1A1A1A] border-white/[0.11] bg-gradient-to-r from-white/[0.02] via-white/[0.008] to-transparent shadow-[inset_0_1px_0_rgba(255,255,255,0.03)] text-white'
                                : 'bg-[#1A1A1A] border-white/[0.09] text-white/50 hover:text-white'
                            }`}
                          >
                            <Icon icon={opt.icon} className="w-[18px] h-[18px]" />
                          </button>
                        );
                      })}
                    </div>

                    {watchMode === 'global' ? (
                      <div
                        key="global"
                        className="flex-1 min-h-0 flex flex-col gap-2.5 overflow-hidden mg-tab-enter"
                      >
                        {official.length === 0 ? (
                          <div className="flex-1 min-h-0 rounded-xl bg-[#070707] border border-white/[0.08] flex items-center justify-center p-6">
                            <p className="text-xs text-white/40 text-center">
                              Abra ou mantenha uma conta PokeIdle rodando para carregar os canais oficiais ao
                              vivo.
                            </p>
                          </div>
                        ) : (
                          <div className="flex-1 min-h-0 overflow-y-auto">
                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-2 content-start">
                              {official.map((ch) => (
                                <div
                                  key={`${ch.platform}:${ch.slug}`}
                                  className="flex items-center justify-between gap-2 rounded-lg bg-[#121212] border border-white/[0.08] p-2 text-xs hover:border-white/[0.15] transition-colors"
                                >
                                  <div className="flex items-center gap-2.5 min-w-0">
                                    <span
                                      className={`h-2 w-2 rounded-full shrink-0 ${
                                        ch.live ? 'bg-emerald-400' : 'bg-white/20'
                                      }`}
                                    />
                                    <span className="font-medium text-white/90 truncate">{ch.name}</span>
                                  </div>
                                  <div className="flex items-center gap-2 shrink-0">
                                    {ch.viewers !== undefined && (
                                      <span className="inline-flex items-center gap-1 text-[11px] text-white/55 tabular-nums">
                                        <Icon
                                          icon="solar:users-group-rounded-bold-duotone"
                                          className="w-3.5 h-3.5 text-white/40"
                                        />
                                        <span>{ch.viewers.toLocaleString('pt-BR')}</span>
                                      </span>
                                    )}
                                    <button
                                      type="button"
                                      aria-label={`Mover ${ch.name} para Salvos`}
                                      title="Mover para Salvos"
                                      onClick={() => {
                                        const base = channels.filter(
                                          (c) => c.toLowerCase().split('/').pop() !== ch.slug.toLowerCase(),
                                        );
                                        void hubBridge.updateStreamConnection(configConnection.id, {
                                          watchMode: 'fixed',
                                          channels: [ch.slug, ...base],
                                          enabled: false,
                                        });
                                      }}
                                      className="mg-btn-icon shrink-0"
                                    >
                                      <Icon
                                        icon="solar:map-arrow-right-bold-duotone"
                                        className="w-[18px] h-[18px] text-emerald-400"
                                      />
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div
                        key="fixed"
                        className="flex-1 min-h-0 flex flex-col gap-2.5 overflow-hidden mg-tab-enter"
                      >
                        <form
                          onSubmit={(event) => {
                            event.preventDefault();
                            const raw = configChannelInput.trim();
                            if (!raw) return;
                            const nextChannels = [raw, ...channels.filter((c) => c !== raw)];
                            void hubBridge
                              .updateStreamConnection(configConnection.id, {
                                watchMode: 'fixed',
                                channels: nextChannels,
                              })
                              .then((ok) => {
                                if (ok) setConfigChannelInput('');
                              });
                          }}
                          className="flex items-center gap-2 shrink-0"
                        >
                          <input
                            value={configChannelInput}
                            onChange={(event) => setConfigChannelInput(event.target.value)}
                            placeholder="Nome ou link do canal"
                            className="min-w-0 flex-1 rounded-lg bg-[#070707] border border-white/[0.09] px-3 py-2 text-xs text-white placeholder:text-white/30 focus:outline-none focus:border-white/[0.11]"
                          />
                          <button
                            type="submit"
                            aria-label="Adicionar canal"
                            title="Adicionar canal"
                            className="mg-btn-icon"
                          >
                            <Icon
                              icon="solar:add-bold-duotone"
                              className="w-[18px] h-[18px] text-emerald-400"
                            />
                          </button>
                        </form>

                        {channels.length === 0 ? (
                          <div className="flex-1 min-h-0 rounded-xl bg-[#070707] border border-white/[0.08] flex items-center justify-center p-6">
                            <p className="text-xs text-white/40 text-center">
                              Nenhum canal salvo ainda. Adicione acima ou mova um canal de Recomendados.
                            </p>
                          </div>
                        ) : (
                          <div className="flex-1 min-h-0 overflow-y-auto">
                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-2 content-start">
                              {channels.map((ch, idx) => {
                                const activeList = configConnection.activeChannels ?? [];
                                const isActiveChannel =
                                  configConnection.enabled &&
                                  (activeList.length > 0 ? activeList.includes(ch) : idx === 0);
                                const channelStatus =
                                  snapshot?.connectionChannelStatus?.[configConnection.id]?.[ch];
                                const effectiveChannelStatus = isActiveChannel
                                  ? (channelStatus ?? (idx === 0 ? connStatus : undefined))
                                  : undefined;
                                const displayChannel =
                                  ch
                                    .replace(/^https?:\/\/(www\.)?(twitch\.tv|kick\.com)\//i, '')
                                    .split(/[/?#]/)[0] || ch;
                                const officialMatch = official.find(
                                  (o) => o.slug.toLowerCase() === displayChannel.toLowerCase(),
                                );
                                const isOnline = channelStatus?.live ?? officialMatch?.live;
                                const viewers = channelStatus?.viewers ?? officialMatch?.viewers;
                                return (
                                  <div
                                    key={ch}
                                    title={ch}
                                    className="flex items-center gap-2 rounded-lg bg-[#121212] border border-white/[0.08] p-2 text-xs hover:border-white/[0.15] transition-colors"
                                  >
                                    <span
                                      className={`h-2 w-2 rounded-full shrink-0 ${
                                        isActiveChannel
                                          ? effectiveChannelStatus
                                            ? getStatusDotClass(effectiveChannelStatus)
                                            : 'bg-emerald-400'
                                          : isOnline
                                            ? 'bg-emerald-400'
                                            : 'bg-white/20'
                                      }`}
                                    />
                                    <button
                                      type="button"
                                      title={
                                        isActiveChannel
                                          ? `Visualizar ${displayChannel}`
                                          : `${displayChannel} (${isOnline ? 'online' : 'offline'})`
                                      }
                                      onClick={() => {
                                        if (isActiveChannel) {
                                          setSelection({
                                            kind: 'connection',
                                            connectionId: configConnection.id,
                                            channel: ch,
                                          });
                                          setConfigConnectionId(null);
                                        }
                                      }}
                                      className={`min-w-0 flex-1 truncate text-left font-medium text-white/90 ${
                                        isActiveChannel ? 'cursor-pointer hover:text-white' : 'cursor-default'
                                      }`}
                                    >
                                      {displayChannel}
                                      {effectiveChannelStatus?.videoHeight
                                        ? ` · ${effectiveChannelStatus.videoHeight}p`
                                        : ''}
                                    </button>
                                    {viewers !== undefined && (
                                      <span className="inline-flex items-center gap-1 text-[11px] text-white/55 tabular-nums shrink-0">
                                        <Icon
                                          icon="solar:users-group-rounded-bold-duotone"
                                          className="w-3.5 h-3.5 text-white/40"
                                        />
                                        <span>{viewers.toLocaleString('pt-BR')}</span>
                                      </span>
                                    )}
                                    <button
                                      type="button"
                                      aria-label={`Abrir ${displayChannel}`}
                                      title={isActiveChannel ? 'Abrir live' : 'Iniciar e abrir live'}
                                      onClick={() => {
                                        if (!isActiveChannel) {
                                          const baseActive =
                                            configConnection.enabled && activeList.length > 0
                                              ? activeList
                                              : configConnection.enabled && channels[0]
                                                ? [channels[0]]
                                                : [];
                                          const nextActive = [...new Set([...baseActive, ch])];
                                          void hubBridge.updateStreamConnection(configConnection.id, {
                                            watchMode: 'fixed',
                                            activeChannels: nextActive,
                                            enabled: true,
                                          });
                                        }
                                        setSelection({
                                          kind: 'connection',
                                          connectionId: configConnection.id,
                                          channel: ch,
                                        });
                                        setConfigConnectionId(null);
                                      }}
                                      className="mg-btn-icon shrink-0"
                                    >
                                      <Icon
                                        icon="solar:magnifier-bold-duotone"
                                        className={`w-[18px] h-[18px] ${
                                          isActiveChannel ? 'text-sky-400' : 'text-white/40'
                                        }`}
                                      />
                                    </button>
                                    <button
                                      type="button"
                                      aria-label={
                                        isActiveChannel
                                          ? `Desligar ${displayChannel}`
                                          : `Iniciar ${displayChannel}`
                                      }
                                      title={isActiveChannel ? 'Desligar live' : 'Iniciar live'}
                                      onClick={() => {
                                        const baseActive =
                                          configConnection.enabled && activeList.length > 0
                                            ? activeList
                                            : configConnection.enabled && channels[0]
                                              ? [channels[0]]
                                              : [];
                                        if (isActiveChannel) {
                                          const nextActive = baseActive.filter((item) => item !== ch);
                                          void hubBridge.updateStreamConnection(configConnection.id, {
                                            watchMode: 'fixed',
                                            activeChannels: nextActive,
                                            enabled: nextActive.length > 0,
                                          });
                                        } else {
                                          const nextActive = [...new Set([...baseActive, ch])];
                                          void hubBridge.updateStreamConnection(configConnection.id, {
                                            watchMode: 'fixed',
                                            activeChannels: nextActive,
                                            enabled: true,
                                          });
                                        }
                                      }}
                                      className="mg-btn-icon shrink-0"
                                    >
                                      <Icon
                                        icon={
                                          isActiveChannel
                                            ? 'solar:power-bold-duotone'
                                            : 'solar:play-bold-duotone'
                                        }
                                        className={`w-[18px] h-[18px] ${
                                          isActiveChannel ? 'text-rose-400' : 'text-emerald-400'
                                        }`}
                                      />
                                    </button>
                                    <button
                                      type="button"
                                      aria-label={`Remover ${displayChannel}`}
                                      title="Remover dos salvos"
                                      onClick={() => {
                                        const nextChannels = channels.filter((c) => c !== ch);
                                        const nextActive = (configConnection.activeChannels ?? []).filter(
                                          (c) => c !== ch,
                                        );
                                        void hubBridge.updateStreamConnection(configConnection.id, {
                                          channels: nextChannels,
                                          activeChannels: nextActive,
                                          ...(configConnection.activeChannels?.length
                                            ? { enabled: nextActive.length > 0 }
                                            : {}),
                                        });
                                      }}
                                      className="mg-btn-icon shrink-0"
                                    >
                                      <Icon
                                        icon="solar:trash-bin-trash-bold-duotone"
                                        className="w-[18px] h-[18px] text-rose-400"
                                      />
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })()
          ) : (
            <div className="flex flex-1 min-h-0 overflow-y-auto items-center justify-center p-6">
              <div className="text-center space-y-2 max-w-sm">
                <Icon icon="solar:clapperboard-play-bold-duotone" className="w-8 h-8 text-white/25 mx-auto" />
                <p className="text-xs text-white/55">
                  Selecione uma conta Twitch ou Kick na lista ao lado para assistir ao player ou configurar
                  quais canais ela deve acompanhar.
                </p>
              </div>
            </div>
          )}
        </section>
      </div>
      {confirmRequest && <ConfirmModal {...confirmRequest} onClose={() => setConfirmRequest(null)} />}
      {accountPickerOpen && (
        <div
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setAccountPickerOpen(false);
          }}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex flex-col items-center justify-center gap-3 p-4"
        >
          <div className="w-full max-w-sm rounded-xl bg-[#121212] border border-white/[0.09] shadow-2xl overflow-hidden mg-pop-enter p-3">
            <div className="mx-auto h-9 w-9 rounded-lg bg-[#1A1A1A] border border-white/[0.09] flex items-center justify-center mb-3">
              <Icon icon="solar:users-group-rounded-bold-duotone" className="w-5 h-5 text-white/75" />
            </div>
            <div
              className={`grid ${snapshot.slots.length === 1 ? 'grid-cols-1' : 'grid-cols-2'} gap-2 max-h-72 overflow-y-auto`}
            >
              {snapshot.slots.map((s) => {
                const active = s.id === effectiveSlotId;
                const status = snapshot.streamStatus[s.id];
                const connected = Boolean(
                  status?.googleSessionDetected ||
                    status?.twitchLoggedIn ||
                    status?.kickLoggedIn ||
                    status?.items.some((it) => it.enabled),
                );
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => {
                      setSlotId(s.id);
                      setSelection(null);
                      setAccountPickerOpen(false);
                    }}
                    className={`h-12 rounded-lg border px-3 flex items-center justify-between gap-2 transition-all duration-150 ease-out cursor-pointer active:scale-[0.96] ${
                      active
                        ? 'bg-[#1A1A1A] border-white/[0.11] bg-gradient-to-r from-white/[0.02] via-white/[0.008] to-transparent shadow-[inset_0_1px_0_rgba(255,255,255,0.03)] text-white'
                        : 'bg-[#1A1A1A] border-white/[0.08] text-white/70 hover:border-white/[0.15] hover:text-white'
                    }`}
                  >
                    <span className="text-xs font-medium truncate">{s.name}</span>
                    <Icon
                      icon={connected ? 'solar:link-bold-duotone' : 'solar:unlink-bold-duotone'}
                      className={`w-3.5 h-3.5 shrink-0 ${connected ? 'text-sky-400' : 'text-white/30'}`}
                    />
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setAccountPickerOpen(false)}
            className="mg-btn-icon h-9 w-9 bg-[#1A1A1A] hover:bg-[#222222] mg-pop-enter"
          >
            <Icon icon="solar:close-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
          </button>
        </div>
      )}
    </div>
  );
}
