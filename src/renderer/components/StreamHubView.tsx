import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Icon } from '@iconify/react';
import {
  MAX_STREAMS_PER_SLOT,
  type AppSnapshot,
  type StreamHubSelection,
  type StreamItemStatus,
  type StreamPlatform,
} from '../../shared/types';
import { Select } from './Select';
import logoUrl from '../../../assets/logo.png';

function getStatusDotClass(item: StreamItemStatus): string {
  if (item.state === 'watching') return 'bg-emerald-400';
  if (item.state === 'loading') return 'bg-sky-400 animate-pulse';
  if (item.state === 'no-channel') return 'bg-amber-400';
  return 'bg-white/25';
}

interface StreamHubViewProps {
  initialSlotId: string;
}

export function StreamHubView({ initialSlotId }: StreamHubViewProps) {
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  const [slotId, setSlotId] = useState(initialSlotId);
  const [tab, setTab] = useState<StreamPlatform>('twitch');
  const [selection, setSelection] = useState<StreamHubSelection | null>(null);
  const [inputPlatform, setInputPlatform] = useState<StreamPlatform>('twitch');
  const [channelInput, setChannelInput] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    void window.midgard.getSnapshot().then(setSnapshot);
    const offState = window.midgard.onState(setSnapshot);
    const offMax = window.midgard.onStreamHubMaximized(setMaximized);
    const offFocus = window.midgard.onStreamHubFocus((payload) => {
      setSlotId(payload.slotId);
      setSelection(payload.selection ?? null);
      if (payload.selection?.kind === 'login') {
        setTab(payload.selection.platform);
        setInputPlatform(payload.selection.platform);
      }
      void window.midgard.refreshStreamAuth(payload.slotId);
    });
    return () => {
      offState();
      offMax();
      offFocus();
    };
  }, []);

  useEffect(() => {
    if (slotId) void window.midgard.refreshStreamAuth(slotId);
  }, [slotId]);

  const activeSlot = snapshot?.slots.find((s) => s.id === slotId) ?? snapshot?.slots[0] ?? null;
  const effectiveSlotId = activeSlot?.id ?? null;
  const streamStatus = effectiveSlotId ? snapshot?.streamStatus[effectiveSlotId] : undefined;
  const items = streamStatus?.items ?? [];
  const twitchItems = items.filter((i) => i.platform === 'twitch');
  const kickItems = items.filter((i) => i.platform === 'kick');
  const visibleItems = tab === 'twitch' ? twitchItems : kickItems;

  const activeStreamItem =
    selection?.kind === 'stream' ? items.find((i) => i.id === selection.streamId) ?? null : null;

  useEffect(() => {
    if (selection?.kind === 'stream' && !activeStreamItem) {
      setSelection(null);
    }
  }, [selection, activeStreamItem]);

  useEffect(() => {
    if (activeStreamItem) {
      setTab(activeStreamItem.platform);
    }
  }, [activeStreamItem?.id, activeStreamItem?.platform]);

  const syncStageBounds = useCallback(() => {
    if (!effectiveSlotId || !selection || !stageRef.current) {
      void window.midgard.setStreamHubView(null, null, null);
      return;
    }
    const box = stageRef.current.getBoundingClientRect();
    if (box.width < 2 || box.height < 2) {
      void window.midgard.setStreamHubView(null, null, null);
      return;
    }
    void window.midgard.setStreamHubView(effectiveSlotId, selection, {
      x: box.left,
      y: box.top,
      width: box.width,
      height: box.height,
    });
  }, [effectiveSlotId, selection]);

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
      void window.midgard.setStreamHubView(null, null, null);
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
      const res = await window.midgard.addSlotStream(effectiveSlotId, inputPlatform, channelInput);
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

  const twitchLoggedIn = Boolean(streamStatus?.twitchLoggedIn);
  const twitchUser = streamStatus?.twitchUser;
  const kickLoggedIn = Boolean(streamStatus?.kickLoggedIn);
  const kickUser = streamStatus?.kickUser;
  const accountOptions = snapshot.slots.map((s) => ({ value: s.id, label: s.name }));

  return (
    <div
      className={`h-screen w-screen flex flex-col bg-dot-grid text-white overflow-hidden gap-2 ${
        maximized ? 'p-1.5' : 'p-2'
      }`}
    >
      {/* Top Bar */}
      <div className="h-8 shrink-0 flex items-center justify-between gap-2 select-none app-drag">
        <div className="flex items-center gap-2.5 pl-[11px] shrink-0">
          <img src={logoUrl} alt="Midgard" className="h-[18px] w-auto object-contain" />
          <span className="text-white/20 text-xs">·</span>
          <span className="text-xs font-medium text-white/80">Lives</span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0 app-no-drag">
          <button
            type="button"
            disabled={!effectiveSlotId}
            onClick={() => setSelection({ kind: 'login', platform: 'twitch' })}
            className="h-8 px-2.5 rounded-md bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] hover:border-white/[0.16] text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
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
            className="h-8 px-2.5 rounded-md bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] hover:border-white/[0.16] text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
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
            onClick={() => void window.midgard.streamHubMinimize()}
            className="w-8 h-8 rounded-md flex items-center justify-center text-white/60 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer active:scale-95"
          >
            <Icon icon="solar:minus-bold-duotone" className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => void window.midgard.streamHubMaximize()}
            className="w-8 h-8 rounded-md flex items-center justify-center text-white/60 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer active:scale-95"
          >
            <Icon
              icon={maximized ? 'solar:minimize-bold-duotone' : 'solar:full-screen-bold-duotone'}
              className="w-4 h-4"
            />
          </button>

          <button
            type="button"
            onClick={() => void window.midgard.streamHubClose()}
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
              <Icon icon="solar:clapperboard-play-bold-duotone" className="w-4 h-4 text-fuchsia-400 shrink-0" />
              <span>Lives</span>
              {activeSlot && (
                <span className="text-[11px] font-normal text-white/45 truncate">· {activeSlot.name}</span>
              )}
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-[11px] font-medium text-white/45 tabular-nums">
                {items.length}/{MAX_STREAMS_PER_SLOT}
              </span>
              {accountOptions.length > 0 && effectiveSlotId && (
                <Select
                  value={effectiveSlotId}
                  options={accountOptions}
                  onChange={(nextId) => {
                    setSlotId(nextId);
                    setSelection(null);
                  }}
                  icon="solar:users-group-rounded-bold-duotone"
                  align="right"
                />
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
                        if (!item.enabled && effectiveSlotId) {
                          void window.midgard.toggleSlotStream(effectiveSlotId, item.id, true);
                        }
                        setSelection({ kind: 'stream', streamId: item.id });
                      }}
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
                          effectiveSlotId && void window.midgard.toggleSlotStream(effectiveSlotId, item.id)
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
                          effectiveSlotId && void window.midgard.removeSlotStream(effectiveSlotId, item.id)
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
                    onClick={() => void window.midgard.controlStreamHubView(effectiveSlotId, selection, 'back')}
                    className="h-6 w-6 rounded bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] text-white/75 hover:text-white flex items-center justify-center transition-colors duration-150 cursor-pointer active:scale-95"
                  >
                    <Icon icon="solar:alt-arrow-left-bold-duotone" className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void window.midgard.controlStreamHubView(effectiveSlotId, selection, 'reload')}
                    className="h-6 w-6 rounded bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] flex items-center justify-center transition-colors duration-150 cursor-pointer active:scale-95"
                  >
                    <Icon icon="solar:restart-bold-duotone" className="w-3.5 h-3.5 text-sky-400" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void window.midgard.controlStreamHubView(effectiveSlotId, selection, 'home')}
                    className="h-6 w-6 rounded bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] text-white/75 hover:text-white flex items-center justify-center transition-colors duration-150 cursor-pointer active:scale-95"
                  >
                    <Icon icon="solar:home-2-bold-duotone" className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="flex-1 min-w-0 h-6 rounded bg-[#0A0A0A] border border-white/[0.06] px-2.5 flex items-center gap-2 text-xs">
                  <Icon
                    icon={
                      (selection.kind === 'login' ? selection.platform : activeStreamItem?.platform) === 'kick'
                        ? 'ri:kick-fill'
                        : 'ri:twitch-fill'
                    }
                    className={`w-3.5 h-3.5 shrink-0 ${
                      (selection.kind === 'login' ? selection.platform : activeStreamItem?.platform) === 'kick'
                        ? 'text-emerald-400'
                        : 'text-purple-400'
                    }`}
                  />
                  <span className="text-white/80 font-medium truncate">
                    {selection.kind === 'login'
                      ? `${selection.platform === 'twitch' ? 'Twitch' : 'Kick'} · ${activeSlot?.name}`
                      : `${activeStreamItem?.channel || 'Live'} · ${activeSlot?.name}`}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {selection.kind === 'stream' && (
                    <span className="text-[11px] text-white/40 hidden sm:inline">
                      160p · Silenciada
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
              <div className="w-full max-w-lg space-y-5">
                <div className="text-center space-y-1.5">
                  <div className="mx-auto h-10 w-10 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center">
                    <Icon icon="solar:tv-bold-duotone" className="w-5 h-5 text-fuchsia-400" />
                  </div>
                  <h2 className="text-base font-semibold text-white">Conecte a sua Twitch ou Kick</h2>
                  <p className="text-xs text-white/50">
                    O bônus de live conta pela sessão isolada desta conta ({activeSlot?.name ?? 'Conta'}).
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-3">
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
                        Conectar Twitch
                        <Icon
                          icon={twitchLoggedIn ? 'solar:link-bold-duotone' : 'solar:unlink-bold-duotone'}
                          className={`w-3.5 h-3.5 ${twitchLoggedIn ? 'text-emerald-400' : 'text-amber-400'}`}
                        />
                      </div>
                      <div className="text-[11px] text-white/45 truncate">
                        {twitchLoggedIn
                          ? twitchUser
                            ? `Conectado como @${twitchUser.replace(/^@/, '')}`
                            : 'Sessão conectada'
                          : 'Entrar na conta Twitch'}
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
                        Conectar Kick
                        <Icon
                          icon={kickLoggedIn ? 'solar:link-bold-duotone' : 'solar:unlink-bold-duotone'}
                          className={`w-3.5 h-3.5 ${kickLoggedIn ? 'text-emerald-400' : 'text-amber-400'}`}
                        />
                      </div>
                      <div className="text-[11px] text-white/45 truncate">
                        {kickLoggedIn
                          ? kickUser
                            ? `Conectado como @${kickUser.replace(/^@/, '')}`
                            : 'Sessão conectada'
                          : 'Entrar na conta Kick'}
                      </div>
                    </div>
                  </button>
                </div>

                <div className="flex items-center gap-3 text-[11px] text-white/35">
                  <div className="h-px flex-1 bg-white/[0.06]" />
                  <span>depois, abra uma live</span>
                  <div className="h-px flex-1 bg-white/[0.06]" />
                </div>

                <form onSubmit={handleAddStream} className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-1.5 bg-[#0A0A0A] border border-white/[0.06] rounded-md p-1">
                    <button
                      type="button"
                      onClick={() => setInputPlatform('twitch')}
                      className={`h-8 rounded text-xs font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                        inputPlatform === 'twitch' ? 'bg-[#1A1A1A] text-white' : 'text-white/50 hover:text-white/80'
                      }`}
                    >
                      <Icon icon="ri:twitch-fill" className="w-3.5 h-3.5 text-purple-400" />
                      Twitch
                    </button>
                    <button
                      type="button"
                      onClick={() => setInputPlatform('kick')}
                      className={`h-8 rounded text-xs font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                        inputPlatform === 'kick' ? 'bg-[#1A1A1A] text-white' : 'text-white/50 hover:text-white/80'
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

                <div className="text-center space-y-1 text-[11px] text-white/40 pt-1">
                  <p>Clicou numa live dentro do jogo? Ela abre aqui sozinha.</p>
                  <p>Fechar esta janela não para as lives: elas continuam tocando em 2º plano enquanto a conta estiver ligada.</p>
                </div>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
