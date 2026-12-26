import { Icon } from '@iconify/react';
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import logoUrl from '../../../assets/logo.png';
import {
  type HubSnapshot,
  type LoginPlatform,
  MAX_STREAMS_PER_SLOT,
  type StreamHubSelection,
  type StreamItemStatus,
  type StreamPlatform,
} from '../../shared/types';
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
}

export function ConnectionsPage({ initialSlotId }: ConnectionsPageProps) {
  const [snapshot, setSnapshot] = useState<HubSnapshot | null>(null);
  const [slotId, setSlotId] = useState(initialSlotId);
  const [tab, setTab] = useState<StreamPlatform>('twitch');
  const [selection, setSelection] = useState<StreamHubSelection | null>(null);
  const [inputPlatform, setInputPlatform] = useState<StreamPlatform>('twitch');
  const [channelInput, setChannelInput] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [accountPickerOpen, setAccountPickerOpen] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let needsInitial = true;
    const offState = window.midgardHub.onState((next) => {
      needsInitial = false;
      setSnapshot(next);
    });
    void window.midgardHub.getSnapshot().then((next) => {
      if (needsInitial) setSnapshot(next);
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
  }, []);

  useEffect(() => {
    if (slotId) void window.midgardHub.refreshStreamAuth(slotId);
  }, [slotId]);

  const activeSlot = snapshot?.slots.find((s) => s.id === slotId) ?? null;
  const effectiveSlotId = activeSlot?.id ?? null;
  const fallbackId = snapshot?.slots[0]?.id;
  useEffect(() => {
    if (!snapshot || effectiveSlotId) return;
    setSelection(null);
    if (fallbackId) setSlotId(fallbackId);
  }, [snapshot, effectiveSlotId, fallbackId]);
  const streamStatus = effectiveSlotId ? snapshot?.streamStatus[effectiveSlotId] : undefined;
  const items = streamStatus?.items ?? [];
  const twitchItems = items.filter((i) => i.platform === 'twitch');
  const kickItems = items.filter((i) => i.platform === 'kick');
  const visibleItems = tab === 'twitch' ? twitchItems : kickItems;

  const activeStreamItem =
    selection?.kind === 'stream' ? (items.find((i) => i.id === selection.streamId) ?? null) : null;

  useEffect(() => {
    if (snapshot && selection?.kind === 'stream' && !activeStreamItem) {
      setSelection(null);
    }
  }, [snapshot, selection, activeStreamItem]);

  const selectedPlatform = activeStreamItem?.platform;
  useEffect(() => {
    if (selectedPlatform) setTab(selectedPlatform);
  }, [selectedPlatform]);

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
      void window.midgardHub.setStreamHubView(null, null, null);
      return;
    }
    const box = stageRef.current.getBoundingClientRect();
    if (box.width < 2 || box.height < 2) {
      void window.midgardHub.setStreamHubView(null, null, null);
      return;
    }
    void window.midgardHub.setStreamHubView(effectiveSlotId, selection, {
      x: box.left,
      y: box.top,
      width: box.width,
      height: box.height,
    });
  }, [accountPickerOpen, effectiveSlotId, selection, waitingForView]);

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
      void window.midgardHub.setStreamHubView(null, null, null);
    };
  }, []);

  if (!snapshot) {
    return (
      <div className="h-screen w-screen bg-[#0A0A0A] flex items-center justify-center text-xs text-white/50">
        Carregando Lives...
      </div>
    );
  }

  const handleAddStream = async (e: FormEvent) => {
    e.preventDefault();
    if (!effectiveSlotId) return;
    setErrorMsg('');
    setSubmitting(true);
    try {
      const res = await window.midgardHub.addSlotStream(effectiveSlotId, inputPlatform, channelInput);
      if (res.error) {
        setErrorMsg(res.error);
        return;
      }
      setChannelInput('');
      setTab(inputPlatform);
      if (res.streamId) {
        setSelection({ kind: 'stream', streamId: res.streamId });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const googleLoggedIn = Boolean(streamStatus?.googleSessionDetected);
  const twitchLoggedIn = Boolean(streamStatus?.twitchLoggedIn);
  const twitchUser = streamStatus?.twitchUser;
  const kickLoggedIn = Boolean(streamStatus?.kickLoggedIn);
  const kickUser = streamStatus?.kickUser;

  return (
    <div
      className={`h-screen w-screen flex flex-col bg-dot-grid text-white overflow-hidden gap-2 ${
        maximized ? 'p-1.5' : 'p-2'
      }`}
    >
      {/* Top Bar */}
      <div className="h-8 shrink-0 flex items-center justify-between gap-2 select-none app-drag">
        <div className="flex items-center pl-[11px] shrink-0">
          <img src={logoUrl} alt="Midgard" className="h-[18px] w-auto object-contain" />
        </div>

        <div className="flex items-center gap-1.5 shrink-0 app-no-drag">
          <button
            type="button"
            disabled={!effectiveSlotId}
            onClick={() => setSelection({ kind: 'login', platform: 'google' })}
            className={`h-8 px-2.5 rounded-md bg-[#1A1A1A] border hover:bg-[#242424] text-xs flex items-center gap-1.5 transition-colors cursor-pointer ${
              selection?.kind === 'login' && selection.platform === 'google'
                ? 'border-white/25 bg-[#222222]'
                : 'border-white/[0.08] hover:border-white/[0.16]'
            }`}
          >
            <GoogleIcon colored={googleLoggedIn} className="w-3.5 h-3.5" />
            <span className="text-white/85">Google</span>
            <Icon
              icon={googleLoggedIn ? 'solar:link-bold-duotone' : 'solar:unlink-bold-duotone'}
              className={`w-3.5 h-3.5 ${googleLoggedIn ? 'text-emerald-400' : 'text-amber-400'}`}
            />
          </button>

          <button
            type="button"
            disabled={!effectiveSlotId}
            onClick={() => setSelection({ kind: 'login', platform: 'twitch' })}
            className={`h-8 px-2.5 rounded-md bg-[#1A1A1A] border hover:bg-[#242424] text-xs flex items-center gap-1.5 transition-colors cursor-pointer ${
              selection?.kind === 'login' && selection.platform === 'twitch'
                ? 'border-purple-400/40 bg-[#222222]'
                : 'border-white/[0.08] hover:border-white/[0.16]'
            }`}
          >
            <Icon icon="ri:twitch-fill" className="w-3.5 h-3.5 text-purple-400" />
            <span className="text-white/85">Twitch</span>
            <Icon
              icon={twitchLoggedIn ? 'solar:link-bold-duotone' : 'solar:unlink-bold-duotone'}
              className={`w-3.5 h-3.5 ${twitchLoggedIn ? 'text-emerald-400' : 'text-amber-400'}`}
            />
          </button>

          <button
            type="button"
            disabled={!effectiveSlotId}
            onClick={() => setSelection({ kind: 'login', platform: 'kick' })}
            className={`h-8 px-2.5 rounded-md bg-[#1A1A1A] border hover:bg-[#242424] text-xs flex items-center gap-1.5 transition-colors cursor-pointer ${
              selection?.kind === 'login' && selection.platform === 'kick'
                ? 'border-emerald-400/40 bg-[#222222]'
                : 'border-white/[0.08] hover:border-white/[0.16]'
            }`}
          >
            <Icon icon="ri:kick-fill" className="w-3.5 h-3.5 text-emerald-400" />
            <span className="text-white/85">Kick</span>
            <Icon
              icon={kickLoggedIn ? 'solar:link-bold-duotone' : 'solar:unlink-bold-duotone'}
              className={`w-3.5 h-3.5 ${kickLoggedIn ? 'text-emerald-400' : 'text-amber-400'}`}
            />
          </button>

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

      {/* Main Content */}
      <div className="flex-1 min-h-0 flex gap-2 overflow-hidden">
        {/* Left Sidebar */}
        <aside className="w-64 shrink-0 rounded-md bg-[#141414] border border-white/[0.06] p-3 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-white/80 flex items-center gap-1.5 pl-1 min-w-0">
              <Icon
                icon="solar:clapperboard-play-bold-duotone"
                className="w-4 h-4 text-fuchsia-400 shrink-0"
              />
              <span>Lives</span>
              {activeSlot && (
                <span className="text-[11px] font-normal text-white/45 truncate">· {activeSlot.name}</span>
              )}
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-[11px] font-medium text-white/45 tabular-nums">
                {items.length}/{MAX_STREAMS_PER_SLOT}
              </span>
              {snapshot.slots.length > 0 && effectiveSlotId && (
                <button
                  type="button"
                  onClick={() => setAccountPickerOpen(true)}
                  className="h-7 w-7 rounded-md bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] hover:border-white/[0.16] flex items-center justify-center text-white/75 hover:text-white transition-colors cursor-pointer active:scale-95"
                >
                  <Icon icon="solar:users-group-rounded-bold-duotone" className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1.5 bg-[#0A0A0A] border border-white/[0.06] rounded-md p-1">
            <button
              type="button"
              onClick={() => setTab('twitch')}
              className={`h-7 rounded text-xs font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                tab === 'twitch' ? 'bg-[#1A1A1A] text-white' : 'text-white/50 hover:text-white/80'
              }`}
            >
              <Icon icon="ri:twitch-fill" className="w-3.5 h-3.5 text-purple-400" />
              <span>Twitch</span>
              <span className="text-[10px] text-white/45 tabular-nums">{twitchItems.length}</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('kick')}
              className={`h-7 rounded text-xs font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                tab === 'kick' ? 'bg-[#1A1A1A] text-white' : 'text-white/50 hover:text-white/80'
              }`}
            >
              <Icon icon="ri:kick-fill" className="w-3.5 h-3.5 text-emerald-400" />
              <span>Kick</span>
              <span className="text-[10px] text-white/45 tabular-nums">{kickItems.length}</span>
            </button>
          </div>

          {/* Stream list */}
          <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5 pr-1">
            {visibleItems.length === 0 ? (
              <div className="rounded-md bg-[#0A0A0A]/60 border border-dashed border-white/[0.06] p-4 text-center text-[11px] text-white/40">
                Nenhuma live da {tab === 'twitch' ? 'Twitch' : 'Kick'} nesta conta.
              </div>
            ) : (
              visibleItems.map((item) => {
                const selected = selection?.kind === 'stream' && selection.streamId === item.id;
                return (
                  <div
                    key={item.id}
                    className={`rounded-md border px-2.5 py-2 flex items-center justify-between gap-2 transition-colors ${
                      selected
                        ? 'bg-[#1E1E1E] border-white/[0.2]'
                        : 'bg-[#0A0A0A]/80 border-white/[0.06] hover:bg-[#1A1A1A]/70'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if ((!item.enabled || item.state === 'crash-paused') && effectiveSlotId) {
                          void window.midgardHub.toggleSlotStream(effectiveSlotId, item.id, true);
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
                      <span className="text-xs font-medium text-white truncate">
                        {item.channel || 'Auto (Lista Global)'}
                      </span>
                    </button>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          effectiveSlotId && void window.midgardHub.toggleSlotStream(effectiveSlotId, item.id)
                        }
                        className="h-6 w-6 rounded bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] flex items-center justify-center transition-colors duration-150 cursor-pointer active:scale-95"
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
                          effectiveSlotId && void window.midgardHub.removeSlotStream(effectiveSlotId, item.id)
                        }
                        className="h-6 w-6 rounded bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] text-white/45 hover:text-rose-400 flex items-center justify-center transition-colors duration-150 cursor-pointer active:scale-95"
                      >
                        <Icon icon="solar:trash-bin-trash-bold-duotone" className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <button
            type="button"
            onClick={() => setSelection(null)}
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
                    onClick={() =>
                      void window.midgardHub.controlStreamHubView(effectiveSlotId, selection, 'back')
                    }
                    className="h-6 w-6 rounded bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] text-white/75 hover:text-white flex items-center justify-center transition-colors duration-150 cursor-pointer active:scale-95"
                  >
                    <Icon icon="solar:alt-arrow-left-bold-duotone" className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void window.midgardHub.controlStreamHubView(effectiveSlotId, selection, 'reload')
                    }
                    className="h-6 w-6 rounded bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] flex items-center justify-center transition-colors duration-150 cursor-pointer active:scale-95"
                  >
                    <Icon icon="solar:restart-bold-duotone" className="w-3.5 h-3.5 text-sky-400" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void window.midgardHub.controlStreamHubView(effectiveSlotId, selection, 'home')
                    }
                    className="h-6 w-6 rounded bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] text-white/75 hover:text-white flex items-center justify-center transition-colors duration-150 cursor-pointer active:scale-95"
                  >
                    <Icon icon="solar:home-2-bold-duotone" className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="flex-1 min-w-0 h-6 rounded bg-[#0A0A0A] border border-white/[0.06] px-2.5 flex items-center gap-2 text-xs">
                  {selection.kind === 'login' && selection.platform === 'google' ? (
                    <GoogleIcon colored={googleLoggedIn} className="w-3.5 h-3.5 shrink-0" />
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
                      {activeStreamItem?.hasView && ' · Silenciada'}
                    </span>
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
            <div className="flex-1 min-h-0 overflow-y-auto flex items-center justify-center p-6">
              <div className="w-full max-w-2xl space-y-5">
                <div className="text-center space-y-1.5">
                  <div className="mx-auto h-10 w-10 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center">
                    <Icon icon="solar:paperclip-bold-duotone" className="w-5 h-5 text-sky-400" />
                  </div>
                  <h2 className="text-base font-semibold text-white">Central de Conexões</h2>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <button
                    type="button"
                    disabled={!effectiveSlotId}
                    onClick={() => setSelection({ kind: 'login', platform: 'google' })}
                    className="rounded-md bg-[#0A0A0A] border border-white/[0.08] hover:border-sky-400/40 hover:bg-[#1A1A1A] p-3.5 flex items-center gap-3 text-left transition-colors cursor-pointer"
                  >
                    <div className="h-9 w-9 rounded-md bg-white/[0.06] border border-white/[0.1] flex items-center justify-center shrink-0">
                      <GoogleIcon colored={googleLoggedIn} className="w-4 h-4" />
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
                        {googleLoggedIn ? 'Sessão conectada' : 'Entrar no Google'}
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    disabled={!effectiveSlotId}
                    onClick={() => setSelection({ kind: 'login', platform: 'twitch' })}
                    className="rounded-md bg-[#0A0A0A] border border-white/[0.08] hover:border-purple-400/40 hover:bg-[#1A1A1A] p-3.5 flex items-center gap-3 text-left transition-colors cursor-pointer"
                  >
                    <div className="h-9 w-9 rounded-md bg-purple-500/15 border border-purple-400/25 flex items-center justify-center shrink-0">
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
                    onClick={() => setSelection({ kind: 'login', platform: 'kick' })}
                    className="rounded-md bg-[#0A0A0A] border border-white/[0.08] hover:border-emerald-400/40 hover:bg-[#1A1A1A] p-3.5 flex items-center gap-3 text-left transition-colors cursor-pointer"
                  >
                    <div className="h-9 w-9 rounded-md bg-emerald-500/15 border border-emerald-400/25 flex items-center justify-center shrink-0">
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
                      disabled={submitting || !effectiveSlotId || items.length >= MAX_STREAMS_PER_SLOT}
                      className="h-8 px-4 rounded-md bg-[#1A1A1A] border border-white/[0.12] hover:bg-[#242424] disabled:opacity-40 text-xs font-medium text-white flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
                    >
                      <Icon icon="solar:play-bold-duotone" className="w-3.5 h-3.5 text-emerald-400" />
                      Abrir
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
