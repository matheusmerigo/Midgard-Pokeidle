import { Icon } from '@iconify/react';
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import logoUrl from '../../../assets/logo.png';
import {
  type AppSnapshot,
  type HubSnapshot,
  type LoginPlatform,
  MAX_STREAMS_PER_SLOT,
  type SlotStream,
  type StreamConnection,
  type StreamHubSelection,
  type StreamItemStatus,
  type StreamPlatform,
} from '../../shared/types';
import { ConnectionAuthButtons } from '../components/ConnectionAuthButtons';
import { GoogleIcon } from '../components/GoogleIcon';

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
  const [tab, setTab] = useState<StreamPlatform | null>(null);
  const [selectedConnectionPlatform, setSelectedConnectionPlatform] = useState<LoginPlatform | null>(null);
  const [internalSelection, setInternalSelection] = useState<StreamHubSelection | null>(null);
  const selection = embedded && externalSelection !== undefined ? externalSelection : internalSelection;
  const setSelection = useCallback(
    (next: StreamHubSelection | null) => {
      setInternalSelection(next);
      onSelectionChange?.(next);
    },
    [onSelectionChange],
  );
  const [inputPlatform, setInputPlatform] = useState<StreamPlatform>('twitch');
  const [inputConnectionId, setInputConnectionId] = useState<string>('');
  const [channelInput, setChannelInput] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [accountPickerOpen, setAccountPickerOpen] = useState(false);
  const [configConnectionId, setConfigConnectionId] = useState<string | null>(null);
  const [configSlotId, setConfigSlotId] = useState(initialSlotId);
  const [configChannelInput, setConfigChannelInput] = useState('');
  const [editingConnectionId, setEditingConnectionId] = useState<string | null>(null);
  const [editingConnectionName, setEditingConnectionName] = useState('');
  const stageRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (initialSlotId) setSlotId(initialSlotId);
  }, [initialSlotId]);

  useEffect(() => {
    if (!embedded) return;
    setSelection(null);
    setSelectedConnectionPlatform(null);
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
      if (payload.selection?.kind === 'login' && payload.selection.platform !== 'google') {
        setTab(payload.selection.platform);
        setInputPlatform(payload.selection.platform);
      }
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
    setSelection(null);
    if (fallbackId) setSlotId(fallbackId);
  }, [snapshot, effectiveSlotId, fallbackId, setSelection]);
  const streamStatus = effectiveSlotId ? snapshot?.streamStatus[effectiveSlotId] : undefined;
  const connections = snapshot?.connections ?? [];
  const visibleConnections = selectedConnectionPlatform
    ? connections.filter((connection) => connection.platform === selectedConnectionPlatform)
    : [];
  const configConnection = connections.find((connection) => connection.id === configConnectionId) ?? null;
  const configuredStreams = configConnection
    ? (snapshot?.slots ?? []).flatMap((slot) =>
        (
          (('streams' in slot ? (slot as { streams?: SlotStream[] }).streams : undefined) ??
            []) as SlotStream[]
        )
          .filter((stream) => stream.connectionId === configConnection.id)
          .map((stream) => ({ slot, stream })),
      )
    : [];
  const items = streamStatus?.items ?? [];
  const twitchItems = items.filter((i) => i.platform === 'twitch');
  const kickItems = items.filter((i) => i.platform === 'kick');
  const twitchLive = twitchItems.some(
    (item) => item.state === 'watching' || item.state === 'loading' || item.state === 'buffering',
  );
  const kickLive = kickItems.some(
    (item) => item.state === 'watching' || item.state === 'loading' || item.state === 'buffering',
  );
  const visibleItems = tab === 'twitch' ? twitchItems : tab === 'kick' ? kickItems : [];

  useEffect(() => {
    const selected = connections.find(
      (connection) => connection.id === inputConnectionId && connection.platform === inputPlatform,
    );
    if (selected) return;
    setInputConnectionId(connections.find((connection) => connection.platform === inputPlatform)?.id ?? '');
  }, [connections, inputConnectionId, inputPlatform]);

  const activeStreamItem =
    selection?.kind === 'stream' ? (items.find((i) => i.id === selection.streamId) ?? null) : null;

  useEffect(() => {
    if (snapshot && selection?.kind === 'stream' && !activeStreamItem) {
      setSelection(null);
    }
  }, [snapshot, selection, activeStreamItem, setSelection]);

  const selectedPlatform = activeStreamItem?.platform;
  useEffect(() => {
    if (selectedPlatform) setTab(selectedPlatform);
  }, [selectedPlatform]);

  useEffect(() => {
    if (selection?.kind === 'login') setSelectedConnectionPlatform(selection.platform);
  }, [selection]);

  useEffect(() => {
    if (!accountPickerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAccountPickerOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [accountPickerOpen]);

  const waitingForView = selection?.kind === 'stream' && !activeStreamItem?.hasView;
  const syncStageBounds = useCallback(() => {
    if (accountPickerOpen || waitingForView || !effectiveSlotId || !selection || !stageRef.current) {
      void hubBridge.setStreamHubView(null, null, null);
      return;
    }
    const box = stageRef.current.getBoundingClientRect();
    if (box.width < 2 || box.height < 2) {
      void hubBridge.setStreamHubView(null, null, null);
      return;
    }
    void hubBridge.setStreamHubView(effectiveSlotId, selection, {
      x: box.left,
      y: box.top,
      width: box.width,
      height: box.height,
    });
  }, [accountPickerOpen, effectiveSlotId, hubBridge, selection, waitingForView]);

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

  if (!snapshot) {
    return (
      <div
        className={`${embedded ? 'h-full w-full' : 'h-screen w-screen bg-[#0A0A0A]'} flex items-center justify-center text-xs text-white/50`}
      >
        Carregando conexões...
      </div>
    );
  }

  const handleAddStream = async (e: FormEvent) => {
    e.preventDefault();
    if (!effectiveSlotId) return;
    setErrorMsg('');
    setSubmitting(true);
    try {
      const res = await hubBridge.addSlotStream(
        effectiveSlotId,
        inputPlatform,
        channelInput,
        inputConnectionId || undefined,
      );
      if (res.error) {
        setErrorMsg(res.error);
        return;
      }
      setChannelInput('');
      setTab(inputPlatform);
      if (res.streamId) {
        setSelection({ kind: 'stream', streamId: res.streamId });
      }
    } catch {
      setErrorMsg('Não foi possível adicionar a live. Tente novamente.');
    } finally {
      setSubmitting(false);
    }
  };

  const googleLoggedIn = Boolean(streamStatus?.googleSessionDetected);
  const twitchLoggedIn = Boolean(streamStatus?.twitchLoggedIn);
  const twitchUser = streamStatus?.twitchUser;
  const kickLoggedIn = Boolean(streamStatus?.kickLoggedIn);
  const kickUser = streamStatus?.kickUser;

  useEffect(() => {
    if (selection?.kind !== 'login' || !effectiveSlotId) return;
    const authenticated =
      selection.platform === 'google'
        ? googleLoggedIn
        : selection.platform === 'twitch'
          ? twitchLoggedIn
          : kickLoggedIn;
    if (!authenticated) return;
    const timer = setTimeout(() => setSelection(null), 600);
    return () => clearTimeout(timer);
  }, [effectiveSlotId, googleLoggedIn, kickLoggedIn, selection, setSelection, twitchLoggedIn]);

  const connectionFor = (platform: StreamPlatform) =>
    connections.find((connection) => connection.platform === platform)?.id;
  const addConnection = async (platform: StreamPlatform) => {
    const connection = await hubBridge.addStreamConnection(platform);
    if (connection) setSelection({ kind: 'login', platform, connectionId: connection.id });
  };

  const loginUsername =
    selection?.kind === 'login' && selection.connectionId
      ? snapshot?.connectionAuth[selection.connectionId]?.username
      : undefined;

  useEffect(() => {
    if (selection?.kind !== 'login' || !selection.connectionId || !loginUsername) return;
    void hubBridge.renameStreamConnection(selection.connectionId, `@${loginUsername.replace(/^@/, '')}`);
  }, [hubBridge, loginUsername, selection]);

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
              className="w-8 h-8 rounded-md flex items-center justify-center text-white/60 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer active:scale-95"
            >
              <Icon icon="solar:minus-bold-duotone" className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => void window.midgardHub.streamHubMaximize()}
              className="w-8 h-8 rounded-md flex items-center justify-center text-white/60 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer active:scale-95"
            >
              <Icon
                icon={maximized ? 'solar:minimize-bold-duotone' : 'solar:full-screen-bold-duotone'}
                className="w-4 h-4"
              />
            </button>

            <button
              type="button"
              onClick={() => void window.midgardHub.streamHubClose()}
              className="w-8 h-8 rounded-md flex items-center justify-center text-white/60 hover:text-rose-400 hover:bg-white/[0.06] transition-colors cursor-pointer active:scale-95"
            >
              <Icon icon="solar:close-bold-duotone" className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 min-h-0 flex gap-2 overflow-hidden">
        {/* Left Sidebar */}
        <aside className="w-64 shrink-0 rounded-md bg-[#141414] border border-white/[0.06] p-3 flex flex-col gap-3">
          <div className="flex items-center justify-center gap-2">
            <button
              type="button"
              aria-label="Conectar Twitch"
              title="Twitch"
              onClick={() => {
                const nextSelected = selectedConnectionPlatform === 'twitch' ? null : 'twitch';
                setTab(nextSelected);
                setSelectedConnectionPlatform(nextSelected);
                setConfigConnectionId(null);
                setSelection(null);
              }}
              className={`relative h-10 w-10 shrink-0 rounded-md border flex items-center justify-center transition-colors cursor-pointer active:scale-95 ${
                selectedConnectionPlatform === 'twitch'
                  ? 'bg-[#242424] border-violet-400/40 text-white'
                  : 'bg-[#1A1A1A] border-white/[0.08] text-white/60 hover:bg-[#242424] hover:border-white/20 hover:text-white'
              }`}
            >
              <span className="relative flex items-center justify-center">
                <Icon icon="ri:twitch-fill" className="w-4 h-4 text-purple-400" />
                {twitchLive && (
                  <span className="absolute -right-[15%] -bottom-[15%] h-[clamp(4px,38%,8px)] w-[clamp(4px,38%,8px)] rounded-full bg-emerald-400 ring-2 ring-[#1A1A1A]" />
                )}
              </span>
            </button>
            <button
              type="button"
              aria-label="Conectar Kick"
              title="Kick"
              onClick={() => {
                const nextSelected = selectedConnectionPlatform === 'kick' ? null : 'kick';
                setTab(nextSelected);
                setSelectedConnectionPlatform(nextSelected);
                setConfigConnectionId(null);
                setSelection(null);
              }}
              className={`relative h-10 w-10 shrink-0 rounded-md border flex items-center justify-center transition-colors cursor-pointer active:scale-95 ${
                selectedConnectionPlatform === 'kick'
                  ? 'bg-[#242424] border-emerald-400/40 text-white'
                  : 'bg-[#1A1A1A] border-white/[0.08] text-white/60 hover:bg-[#242424] hover:border-white/20 hover:text-white'
              }`}
            >
              <span className="relative flex items-center justify-center">
                <Icon icon="ri:kick-fill" className="w-4 h-4 text-emerald-400" />
                {kickLive && (
                  <span className="absolute -right-[15%] -bottom-[15%] h-[clamp(4px,38%,8px)] w-[clamp(4px,38%,8px)] rounded-full bg-emerald-400 ring-2 ring-[#1A1A1A]" />
                )}
              </span>
            </button>
          </div>

          {visibleConnections.length > 0 && (
            <div className="space-y-1.5">
              {visibleConnections.map((connection) => {
                const connectionAuth = snapshot?.connectionAuth[connection.id];
                const username = connectionAuth?.username;
                const label = connection.name || (username ? `@${username.replace(/^@/, '')}` : 'Conta');
                const connectionLive = items.some(
                  (item) =>
                    item.connectionId === connection.id &&
                    (item.state === 'watching' || item.state === 'loading' || item.state === 'buffering'),
                );
                const isEditing = editingConnectionId === connection.id;
                const commitRename = () => {
                  const nextName = editingConnectionName.trim();
                  setEditingConnectionId(null);
                  if (nextName && nextName !== connection.name) {
                    void hubBridge.renameStreamConnection(connection.id, nextName);
                  }
                };
                return (
                  <div
                    key={connection.id}
                    className="flex min-h-10 items-center gap-2.5 rounded-md bg-[#0A0A0A] border border-white/[0.08] px-2.5 py-2"
                  >
                    {isEditing ? (
                      <div className="min-w-0 flex-1 flex items-center gap-2.5">
                        <span className="relative shrink-0">
                          <Icon
                            icon={connection.platform === 'twitch' ? 'ri:twitch-fill' : 'ri:kick-fill'}
                            className={`h-4 w-4 ${connection.platform === 'twitch' ? 'text-purple-400' : 'text-emerald-400'}`}
                          />
                          {connectionLive && (
                            <span className="absolute -right-[15%] -bottom-[15%] h-[clamp(4px,38%,8px)] w-[clamp(4px,38%,8px)] rounded-full bg-emerald-400 ring-2 ring-[#0A0A0A]" />
                          )}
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
                          className="min-w-0 flex-1 h-7 rounded bg-[#141414] border border-violet-400/50 px-2.5 text-xs text-white focus:outline-none"
                        />
                      </div>
                    ) : (
                      <button
                        type="button"
                        title={`Abrir ${label}`}
                        onClick={() => {
                          setSelectedConnectionPlatform(connection.platform);
                          setConfigConnectionId(connection.id);
                          setConfigSlotId(effectiveSlotId ?? snapshot?.slots[0]?.id ?? '');
                          setSelection(null);
                        }}
                        className="min-w-0 flex-1 flex items-center gap-2.5 text-left text-xs text-white/80 hover:text-white cursor-pointer"
                      >
                        <span className="relative shrink-0">
                          <Icon
                            icon={connection.platform === 'twitch' ? 'ri:twitch-fill' : 'ri:kick-fill'}
                            className={`h-4 w-4 ${connection.platform === 'twitch' ? 'text-purple-400' : 'text-emerald-400'}`}
                          />
                          {connectionLive && (
                            <span className="absolute -right-[15%] -bottom-[15%] h-[clamp(4px,38%,8px)] w-[clamp(4px,38%,8px)] rounded-full bg-emerald-400 ring-2 ring-[#0A0A0A]" />
                          )}
                        </span>
                        <span className="truncate">{label}</span>
                      </button>
                    )}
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
                      className="h-7 w-7 rounded-md text-white/30 hover:bg-violet-400/10 hover:text-violet-300 flex items-center justify-center cursor-pointer"
                    >
                      <Icon
                        icon={isEditing ? 'solar:check-read-bold-duotone' : 'solar:pen-2-bold-duotone'}
                        className="h-4 w-4"
                      />
                    </button>
                    <button
                      type="button"
                      aria-label={`Remover ${label}`}
                      title="Remover conta"
                      onClick={() => {
                        if (!window.confirm(`Excluir a conta ${label}?`)) return;
                        void hubBridge.removeStreamConnection(connection.id);
                        if (configConnectionId === connection.id) setConfigConnectionId(null);
                      }}
                      className="h-7 w-7 rounded-md text-white/30 hover:bg-rose-400/10 hover:text-rose-400 flex items-center justify-center cursor-pointer"
                    >
                      <Icon icon="solar:trash-bin-trash-bold-duotone" className="h-4 w-4" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* Stream list */}
          <div className="hidden">
            {visibleItems.length === 0 ? (
              <div className="hidden">
                {tab
                  ? `Nenhum canal da ${tab === 'twitch' ? 'Twitch' : 'Kick'} nesta conta.`
                  : 'Selecione uma conexão.'}
              </div>
            ) : (
              visibleItems.map((item) => {
                const selected = selection?.kind === 'stream' && selection.streamId === item.id;
                const connectionName = connections.find(
                  (connection) => connection.id === item.connectionId,
                )?.name;
                return (
                  <div
                    key={`${effectiveSlotId}:${item.id}`}
                    className={`rounded-md border px-2.5 py-2 flex flex-wrap items-center justify-between gap-2 transition-colors ${
                      selected
                        ? 'bg-[#1E1E1E] border-white/[0.2]'
                        : 'bg-[#0A0A0A]/80 border-white/[0.06] hover:bg-[#1A1A1A]/70'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if ((!item.enabled || item.state === 'crash-paused') && effectiveSlotId) {
                          void hubBridge.toggleSlotStream(effectiveSlotId, item.id, true);
                        }
                        setSelection({ kind: 'stream', streamId: item.id });
                      }}
                      title={statusLabels[item.state]}
                      className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <div className="relative h-7 w-7 shrink-0">
                        {item.avatarUrl ? (
                          <img
                            src={item.avatarUrl}
                            loading="lazy"
                            decoding="async"
                            referrerPolicy="no-referrer"
                            alt={item.channel || item.platform}
                            className="h-7 w-7 rounded-full object-cover bg-[#1A1A1A] border border-white/[0.08]"
                          />
                        ) : (
                          <div className="h-7 w-7 rounded-full bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center">
                            <Icon
                              icon={item.platform === 'twitch' ? 'ri:twitch-fill' : 'ri:kick-fill'}
                              className={`w-3.5 h-3.5 ${
                                item.platform === 'twitch' ? 'text-purple-400' : 'text-emerald-400'
                              }`}
                            />
                          </div>
                        )}
                        <span
                          className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[#0A0A0A] ${getStatusDotClass(item)}`}
                        />
                      </div>
                      <span className="min-w-0 flex-1">
                        <span className="block text-xs font-medium text-white truncate">
                          {item.channel || 'Auto (Lista Global)'}
                        </span>
                        <span className="block text-[10px] text-white/35 truncate">
                          {connectionName ?? 'Conta global não selecionada'}
                        </span>
                      </span>
                    </button>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          effectiveSlotId && void hubBridge.toggleSlotStream(effectiveSlotId, item.id)
                        }
                        className="h-6 w-6 rounded-md bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] flex items-center justify-center transition-colors duration-150 cursor-pointer active:scale-95"
                      >
                        {item.enabled ? (
                          <Icon icon="solar:power-bold-duotone" className="w-3.5 h-3.5 text-rose-400" />
                        ) : (
                          <Icon icon="solar:play-bold-duotone" className="w-3.5 h-3.5 text-emerald-400" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          effectiveSlotId && void hubBridge.removeSlotStream(effectiveSlotId, item.id)
                        }
                        className="h-6 w-6 rounded-md bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] text-white/45 hover:text-rose-400 flex items-center justify-center transition-colors duration-150 cursor-pointer active:scale-95"
                      >
                        <Icon icon="solar:trash-bin-trash-bold-duotone" className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {effectiveSlotId && (
                      <div className="hidden">
                        <select
                          aria-label={`Conta global de ${item.channel || item.platform}`}
                          value={item.connectionId ?? ''}
                          onChange={(event) =>
                            void hubBridge.updateSlotStream(effectiveSlotId, item.id, {
                              connectionId: event.target.value || null,
                            })
                          }
                          className="h-6 min-w-0 flex-1 rounded border border-white/[0.08] bg-[#1A1A1A] px-1.5 text-[11px] text-white/70 cursor-pointer hover:border-white/20"
                        >
                          {connections
                            .filter((connection) => connection.platform === item.platform)
                            .map((connection) => (
                              <option key={connection.id} value={connection.id}>
                                {connection.name}
                              </option>
                            ))}
                        </select>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <button
            type="button"
            aria-label={`Adicionar conta ${tab === 'kick' ? 'Kick' : 'Twitch'}`}
            title={`Adicionar conta ${tab === 'kick' ? 'Kick' : 'Twitch'}`}
            onClick={() => {
              const platform = selectedConnectionPlatform ?? tab ?? inputPlatform;
              if (platform === 'google') setSelection({ kind: 'login', platform });
              else void addConnection(platform);
            }}
            className="h-8 w-full rounded-md bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] hover:border-white/[0.16] flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            <Icon icon="solar:add-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
          </button>
        </aside>

        {/* Right Stage */}
        <section className="flex-1 min-w-0 rounded-md bg-[#141414] border border-white/[0.06] flex flex-col overflow-hidden">
          {selection && effectiveSlotId ? (
            <>
              <div className="h-9 px-2.5 border-b border-white/[0.06] flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => void hubBridge.controlStreamHubView(effectiveSlotId, selection, 'back')}
                    className="h-6 w-6 rounded bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] text-white/75 hover:text-white flex items-center justify-center transition-colors duration-150 cursor-pointer active:scale-95"
                  >
                    <Icon icon="solar:alt-arrow-left-bold-duotone" className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void hubBridge.controlStreamHubView(effectiveSlotId, selection, 'reload')}
                    className="h-6 w-6 rounded bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] flex items-center justify-center transition-colors duration-150 cursor-pointer active:scale-95"
                  >
                    <Icon icon="solar:restart-bold-duotone" className="w-3.5 h-3.5 text-sky-400" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void hubBridge.controlStreamHubView(effectiveSlotId, selection, 'home')}
                    className="h-6 w-6 rounded bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] text-white/75 hover:text-white flex items-center justify-center transition-colors duration-150 cursor-pointer active:scale-95"
                  >
                    <Icon icon="solar:home-2-bold-duotone" className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="flex-1 min-w-0 h-6 rounded bg-[#0A0A0A] border border-white/[0.06] px-2.5 flex items-center gap-2 text-xs">
                  {selection.kind === 'login' && selection.platform === 'google' ? (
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
                  )}
                  <span className="text-white/80 font-medium truncate">
                    {selection.kind === 'login'
                      ? `${loginDetails[selection.platform].label} · ${activeSlot?.name}`
                      : `${activeStreamItem?.channel || 'Live'} · ${activeSlot?.name}`}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {selection.kind === 'stream' && (
                    <span className="text-[11px] text-white/40 hidden sm:inline">
                      {activeStreamItem && statusLabels[activeStreamItem.state]}
                      {activeStreamItem?.videoHeight ? ` · ${activeStreamItem.videoHeight}p` : ''}
                      {activeStreamItem?.hasView &&
                        (activeStreamItem.audioMuted !== false ? ' · Silenciada' : ' · Áudio ativo')}
                    </span>
                  )}
                  {selection.kind === 'stream' && activeStreamItem?.hasView && (
                    <button
                      type="button"
                      title={
                        activeStreamItem.audioMuted !== false ? 'Ativar áudio da live' : 'Silenciar live'
                      }
                      aria-label={
                        activeStreamItem.audioMuted !== false ? 'Ativar áudio da live' : 'Silenciar live'
                      }
                      onClick={() =>
                        void hubBridge.controlStreamHubView(effectiveSlotId, selection, 'toggle-audio')
                      }
                      className="h-6 w-6 rounded bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] text-white/75 hover:text-white flex items-center justify-center transition-colors duration-150 cursor-pointer active:scale-95"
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
                  <button
                    type="button"
                    onClick={() => setSelection(null)}
                    className="h-6 w-6 rounded bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] text-rose-400 flex items-center justify-center transition-colors duration-150 cursor-pointer active:scale-95"
                  >
                    <Icon icon="solar:close-bold-duotone" className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              <div ref={stageRef} className="flex-1 min-h-0 bg-[#0A0A0A]" />
            </>
          ) : (
            <div
              className={`${configConnection ? 'flex' : 'hidden'} flex-1 min-h-0 overflow-y-auto items-center justify-center p-6`}
            >
              {configConnection && (
                <div className="w-full max-w-xl rounded-md bg-[#141414] border border-white/[0.08] p-5 space-y-4">
                  <div className="flex items-center gap-3">
                    <Icon
                      icon={configConnection.platform === 'twitch' ? 'ri:twitch-fill' : 'ri:kick-fill'}
                      className={`h-5 w-5 ${configConnection.platform === 'twitch' ? 'text-purple-400' : 'text-emerald-400'}`}
                    />
                    <div>
                      <h2 className="text-sm font-semibold text-white">Configurar {configConnection.name}</h2>
                      <p className="text-[11px] text-white/45">
                        Escolha quais canais essa conta deve assistir.
                      </p>
                    </div>
                  </div>

                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (!configConnection || !configSlotId || !configChannelInput.trim()) return;
                      void hubBridge
                        .addSlotStream(
                          configSlotId,
                          configConnection.platform,
                          configChannelInput,
                          configConnection.id,
                        )
                        .then((result) => {
                          if (!result.error) setConfigChannelInput('');
                        });
                    }}
                    className="flex items-center gap-2"
                  >
                    <input
                      value={configChannelInput}
                      onChange={(event) => setConfigChannelInput(event.target.value)}
                      placeholder="Canal ou link da live"
                      className="min-w-0 flex-1 rounded-md bg-[#0A0A0A] border border-white/[0.08] px-3 py-2 text-xs text-white placeholder:text-white/30"
                    />
                    <button
                      type="submit"
                      aria-label="Adicionar live"
                      title="Adicionar live"
                      className="h-8 w-8 shrink-0 rounded-md bg-[#1A1A1A] border border-white/[0.08] text-emerald-400 hover:bg-emerald-400/10 flex items-center justify-center"
                    >
                      <Icon icon="solar:add-bold-duotone" className="h-4 w-4" />
                    </button>
                  </form>

                  {configuredStreams.length > 0 && (
                    <div className="space-y-2">
                      <p className="hidden text-[11px] uppercase tracking-wide text-white/40 mb-2">
                        Lives atribuídas
                      </p>
                      {configuredStreams.length === 0 ? (
                        <p className="text-xs text-white/45">Nenhuma live atribuída a esta conta.</p>
                      ) : (
                        <div className="space-y-1.5">
                          {configuredStreams.map(({ slot, stream }) => {
                            const status = snapshot?.streamStatus[slot.id]?.items.find(
                              (item) => item.id === stream.id,
                            );
                            const enabled = status?.enabled ?? stream.enabled;
                            return (
                              <div
                                key={`${slot.id}:${stream.id}`}
                                className="flex items-center gap-2 rounded bg-[#1A1A1A] px-2.5 py-2 text-xs"
                              >
                                <span className="min-w-0 flex-1 truncate text-white/80">
                                  {stream.url || 'Rotação global'}
                                </span>
                                <button
                                  type="button"
                                  aria-label={enabled ? 'Desligar live' : 'Iniciar live'}
                                  title={enabled ? 'Desligar live' : 'Iniciar live'}
                                  onClick={() =>
                                    void hubBridge.toggleSlotStream(slot.id, stream.id, !enabled)
                                  }
                                  className={`h-7 w-7 shrink-0 rounded flex items-center justify-center ${
                                    enabled
                                      ? 'text-rose-400 hover:bg-rose-400/10'
                                      : 'text-emerald-400 hover:bg-emerald-400/10'
                                  }`}
                                >
                                  <Icon
                                    icon={enabled ? 'solar:pause-bold-duotone' : 'solar:play-bold-duotone'}
                                    className="h-4 w-4"
                                  />
                                </button>
                                <button
                                  type="button"
                                  aria-label="Excluir live"
                                  title="Excluir live"
                                  onClick={() => void hubBridge.removeSlotStream(slot.id, stream.id)}
                                  className="h-7 w-7 shrink-0 rounded text-white/35 hover:bg-rose-400/10 hover:text-rose-400 flex items-center justify-center"
                                >
                                  <Icon icon="solar:trash-bin-trash-bold-duotone" className="h-4 w-4" />
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="flex items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => setConfigConnectionId(null)}
                      aria-label="Voltar para conexões"
                      title="Voltar para conexões"
                      className="h-8 w-8 rounded-md bg-[#1A1A1A] border border-white/[0.08] text-[0px] text-white/70 hover:text-white hover:bg-[#242424] flex items-center justify-center"
                    >
                      <Icon icon="solar:arrow-left-bold-duotone" className="h-4 w-4 text-white/70" />
                      Voltar para conexões
                    </button>
                  </div>
                </div>
              )}

              <div className="hidden w-full max-w-2xl space-y-5">
                <div className="text-center space-y-1.5">
                  <div className="mx-auto h-10 w-10 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center">
                    <Icon icon="solar:paperclip-bold-duotone" className="w-5 h-5 text-sky-400" />
                  </div>
                  <h2 className="text-base font-semibold text-white">Central de Conexões</h2>
                </div>

                <div className="hidden">
                  <button
                    type="button"
                    disabled={!effectiveSlotId}
                    onClick={() => setSelection({ kind: 'login', platform: 'google' })}
                    className="rounded-md bg-[#0A0A0A] border border-white/[0.08] hover:border-sky-400/40 hover:bg-[#1A1A1A] p-3.5 flex items-center gap-3 text-left transition-colors cursor-pointer"
                  >
                    <div className="h-9 w-9 rounded-md bg-white/[0.06] border border-white/[0.1] flex items-center justify-center shrink-0">
                      <GoogleIcon colored className="w-4 h-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium text-white flex items-center gap-1.5">
                        Google
                        <Icon
                          icon={googleLoggedIn ? 'solar:link-bold-duotone' : 'solar:unlink-bold-duotone'}
                          className={`w-3.5 h-3.5 ${googleLoggedIn ? 'text-emerald-400' : 'text-amber-400'}`}
                        />
                      </div>
                      <div className="text-[11px] text-white/45 truncate">
                        {googleLoggedIn
                          ? (streamStatus?.googleUser ?? 'Sessão conectada')
                          : 'Entrar no Google'}
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    disabled={!effectiveSlotId}
                    onClick={() => {
                      const connectionId = connectionFor('twitch');
                      if (connectionId) setSelection({ kind: 'login', platform: 'twitch', connectionId });
                      else void addConnection('twitch');
                    }}
                    className="rounded-md bg-[#0A0A0A] border border-white/[0.08] hover:border-purple-400/40 hover:bg-[#1A1A1A] p-3.5 flex items-center gap-3 text-left transition-colors cursor-pointer"
                  >
                    <div className="h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center shrink-0">
                      <Icon icon="ri:twitch-fill" className="w-4 h-4 text-purple-400" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium text-white flex items-center gap-1.5">
                        Twitch
                        <Icon
                          icon={twitchLoggedIn ? 'solar:link-bold-duotone' : 'solar:unlink-bold-duotone'}
                          className={`w-3.5 h-3.5 ${twitchLoggedIn ? 'text-emerald-400' : 'text-amber-400'}`}
                        />
                      </div>
                      <div className="text-[11px] text-white/45 truncate">
                        {twitchLoggedIn
                          ? twitchUser
                            ? `@${twitchUser.replace(/^@/, '')}`
                            : 'Sessão conectada'
                          : 'Entrar na Twitch'}
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    disabled={!effectiveSlotId}
                    onClick={() => {
                      const connectionId = connectionFor('kick');
                      if (connectionId) setSelection({ kind: 'login', platform: 'kick', connectionId });
                      else void addConnection('kick');
                    }}
                    className="rounded-md bg-[#0A0A0A] border border-white/[0.08] hover:border-emerald-400/40 hover:bg-[#1A1A1A] p-3.5 flex items-center gap-3 text-left transition-colors cursor-pointer"
                  >
                    <div className="h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center shrink-0">
                      <Icon icon="ri:kick-fill" className="w-4 h-4 text-emerald-400" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium text-white flex items-center gap-1.5">
                        Kick
                        <Icon
                          icon={kickLoggedIn ? 'solar:link-bold-duotone' : 'solar:unlink-bold-duotone'}
                          className={`w-3.5 h-3.5 ${kickLoggedIn ? 'text-emerald-400' : 'text-amber-400'}`}
                        />
                      </div>
                      <div className="text-[11px] text-white/45 truncate">
                        {kickLoggedIn
                          ? kickUser
                            ? `@${kickUser.replace(/^@/, '')}`
                            : 'Sessão conectada'
                          : 'Entrar na Kick'}
                      </div>
                    </div>
                  </button>
                </div>

                {connections.length > 0 && (
                  <div className="rounded-md bg-[#0A0A0A] border border-white/[0.06] p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] uppercase tracking-wide text-white/40">
                        Contas conectadas
                      </span>
                      <span className="text-[11px] text-white/35">{connections.length} contas globais</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {connections.map((connection: StreamConnection) => (
                        <div
                          key={connection.id}
                          className="flex items-center h-7 rounded-md bg-[#1A1A1A] border border-white/[0.08]"
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setSelection({
                                kind: 'login',
                                platform: connection.platform,
                                connectionId: connection.id,
                              })
                            }
                            className="h-full px-2.5 text-[11px] text-white/75 hover:text-white flex items-center gap-1.5"
                          >
                            <Icon
                              icon={connection.platform === 'twitch' ? 'ri:twitch-fill' : 'ri:kick-fill'}
                              className={
                                connection.platform === 'twitch' ? 'text-purple-400' : 'text-emerald-400'
                              }
                            />
                            {connection.name}
                          </button>
                          <button
                            type="button"
                            aria-label={`Remover ${connection.name}`}
                            onClick={() => void hubBridge.removeStreamConnection(connection.id)}
                            className="h-full px-1.5 text-white/30 hover:text-rose-400"
                          >
                            ×
                          </button>
                        </div>
                      ))}
                      <button
                        type="button"
                        onClick={() => void addConnection('twitch')}
                        className="h-7 rounded-md border border-purple-400/20 px-2.5 text-[11px] text-purple-300 hover:bg-purple-400/10"
                      >
                        + Twitch
                      </button>
                      <button
                        type="button"
                        onClick={() => void addConnection('kick')}
                        className="h-7 rounded-md border border-emerald-400/20 px-2.5 text-[11px] text-emerald-300 hover:bg-emerald-400/10"
                      >
                        + Kick
                      </button>
                    </div>
                  </div>
                )}

                <div className="h-px bg-white/[0.06]" />

                <form onSubmit={handleAddStream} className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-1.5 bg-[#0A0A0A] border border-white/[0.06] rounded-md p-1">
                    <button
                      type="button"
                      onClick={() => setInputPlatform('twitch')}
                      className={`h-8 rounded text-xs font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                        inputPlatform === 'twitch'
                          ? 'bg-[#1A1A1A] text-white'
                          : 'text-white/50 hover:text-white/80'
                      }`}
                    >
                      <Icon icon="ri:twitch-fill" className="w-3.5 h-3.5 text-purple-400" />
                      Twitch
                    </button>
                    <button
                      type="button"
                      onClick={() => setInputPlatform('kick')}
                      className={`h-8 rounded text-xs font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                        inputPlatform === 'kick'
                          ? 'bg-[#1A1A1A] text-white'
                          : 'text-white/50 hover:text-white/80'
                      }`}
                    >
                      <Icon icon="ri:kick-fill" className="w-3.5 h-3.5 text-emerald-400" />
                      Kick
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    <select
                      aria-label="Conta global da live"
                      value={inputConnectionId}
                      onChange={(event) => setInputConnectionId(event.target.value)}
                      className="h-8 max-w-36 rounded-md bg-[#0A0A0A] border border-white/[0.08] px-2 text-[11px] text-white/70 focus:outline-none focus:border-white/30"
                    >
                      {connections
                        .filter((connection) => connection.platform === inputPlatform)
                        .map((connection) => (
                          <option key={connection.id} value={connection.id}>
                            {connection.name}
                          </option>
                        ))}
                    </select>
                    <input
                      type="text"
                      value={channelInput}
                      onChange={(e) => {
                        setChannelInput(e.target.value);
                        if (errorMsg) setErrorMsg('');
                      }}
                      placeholder="Link, nome do canal ou vazio para rotação global"
                      className="flex-1 rounded-md bg-[#0A0A0A] border border-white/[0.08] px-3 py-2 text-xs text-white placeholder:text-white/30 focus:outline-none focus:border-white/30"
                    />
                    <button
                      type="submit"
                      aria-label="Adicionar"
                      title="Adicionar"
                      disabled={submitting || !effectiveSlotId || items.length >= MAX_STREAMS_PER_SLOT}
                      className="mg-btn-icon h-8 w-8 shrink-0"
                    >
                      <Icon icon="solar:add-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
                    </button>
                  </div>

                  {errorMsg && <p className="text-[11px] text-rose-400">{errorMsg}</p>}
                </form>
              </div>
            </div>
          )}
        </section>
      </div>

      {accountPickerOpen && (
        <div
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setAccountPickerOpen(false);
          }}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex flex-col items-center justify-center gap-3 p-4"
        >
          <div className="w-full max-w-sm rounded-md bg-[#141414] border border-white/[0.08] shadow-2xl overflow-hidden mg-pop-enter p-3">
            <div className="mx-auto h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center mb-3">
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
                    className={`h-12 rounded-md border px-3 flex items-center justify-between gap-2 transition-all cursor-pointer active:scale-95 ${
                      active
                        ? 'bg-[#242424] border-white/[0.28] text-white'
                        : 'bg-[#1A1A1A] border-white/[0.06] text-white/70 hover:bg-[#222222] hover:border-white/[0.14] hover:text-white'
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
            className="mg-btn-icon h-9 w-9 bg-[#141414] hover:bg-[#1E1E1E] mg-pop-enter"
          >
            <Icon icon="solar:close-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
          </button>
        </div>
      )}
    </div>
  );
}
