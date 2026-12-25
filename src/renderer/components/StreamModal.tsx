import { useEffect, useState, type FormEvent } from 'react';
import { Icon } from '@iconify/react';
import type { Slot, SlotStreamStatus, StreamPlatformStatus } from '../../shared/types';

interface StreamModalProps {
  slot: Slot;
  streamStatus?: SlotStreamStatus;
  onSave: (patch: {
    twitchUrl: string;
    twitchEnabled: boolean;
    kickUrl: string;
    kickEnabled: boolean;
  }) => Promise<void>;
  onTogglePlatform: (platform: 'twitch' | 'kick', enabled: boolean, url: string) => Promise<void>;
  onOpenWindow: (platform: 'twitch' | 'kick', url?: string) => void;
  onClose: () => void;
}

interface PlatformRowProps {
  label: string;
  platformIcon: string;
  placeholder: string;
  url: string;
  enabled: boolean;
  status?: StreamPlatformStatus;
  accentClass: string;
  onChangeUrl: (url: string) => void;
  onBlurUrl: () => void;
  onToggleEnabled: () => void;
  onOpenWindow: () => void;
}

function renderStatusLine(status?: StreamPlatformStatus) {
  const state = status?.state ?? 'off';
  if (state === 'watching') {
    return (
      <div className="flex items-center gap-1.5 text-[11px] text-white/55">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shrink-0" />
        <span className="truncate">Assistindo {status?.channel || 'live'} · 160p em 2º plano</span>
      </div>
    );
  }
  if (state === 'loading') {
    return (
      <div className="flex items-center gap-1.5 text-[11px] text-white/55">
        <span className="h-1.5 w-1.5 rounded-full bg-sky-400 animate-pulse shrink-0" />
        <span className="truncate">Conectando{status?.channel ? ` a ${status.channel}` : ''}...</span>
      </div>
    );
  }
  if (state === 'waiting-account') {
    return (
      <div className="flex items-center gap-1.5 text-[11px] text-white/45">
        <span className="h-1.5 w-1.5 rounded-full bg-white/30 shrink-0" />
        <span>Aguardando a conta iniciar</span>
      </div>
    );
  }
  if (state === 'no-channel') {
    return (
      <div className="flex items-center gap-1.5 text-[11px] text-amber-400/90">
        <span className="h-1.5 w-1.5 rounded-full bg-amber-400 shrink-0" />
        <span>Cole um link acima ou defina canais nas Configurações</span>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-1.5 text-[11px] text-white/35">
      <span className="h-1.5 w-1.5 rounded-full bg-white/20 shrink-0" />
      <span>Desligada</span>
    </div>
  );
}

function PlatformRow({
  label,
  platformIcon,
  placeholder,
  url,
  enabled,
  status,
  accentClass,
  onChangeUrl,
  onBlurUrl,
  onToggleEnabled,
  onOpenWindow,
}: PlatformRowProps) {
  const loggedIn = Boolean(status?.loggedIn);
  return (
    <div className="rounded-md bg-[#0A0A0A] border border-white/[0.06] p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${accentClass}`}>
            <Icon icon={platformIcon} className="w-3.5 h-3.5 shrink-0" />
            {label}
          </span>
          <span title={loggedIn ? 'Sessão logada' : 'Sem login'} className="inline-flex items-center">
            <Icon
              icon="solar:user-rounded-bold-duotone"
              className={`w-4 h-4 shrink-0 ${loggedIn ? 'text-emerald-400' : 'text-white/25'}`}
            />
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onOpenWindow}
            title={loggedIn ? `Visualizar janela da ${label}` : `Fazer login na ${label}`}
            className="mg-btn-icon"
          >
            {loggedIn ? (
              <Icon icon="solar:tv-bold-duotone" className={`w-[18px] h-[18px] ${accentClass}`} />
            ) : (
              <Icon icon="solar:key-minimalistic-bold-duotone" className="w-[18px] h-[18px] text-amber-400" />
            )}
          </button>
          <button
            type="button"
            onClick={onToggleEnabled}
            title={enabled ? `Desligar ${label}` : `Ligar ${label} em 2º plano`}
            className="mg-btn-icon"
          >
            {enabled ? (
              <Icon icon="solar:power-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
            ) : (
              <Icon icon="solar:play-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
            )}
          </button>
        </div>
      </div>

      <input
        type="text"
        value={url}
        onChange={(e) => onChangeUrl(e.target.value)}
        onBlur={onBlurUrl}
        placeholder={placeholder}
        className="w-full rounded-md bg-[#141414] border border-white/[0.08] px-3 py-2 text-xs text-white placeholder:text-white/30 focus:outline-none focus:border-white/30"
      />

      {renderStatusLine(status)}
    </div>
  );
}

export function getStreamIconClass(
  twitchEnabled?: boolean,
  kickEnabled?: boolean,
  inactiveClass = 'text-white/45',
): string {
  if (twitchEnabled && kickEnabled) return 'text-fuchsia-400';
  if (twitchEnabled) return 'text-purple-400';
  if (kickEnabled) return 'text-emerald-400';
  return inactiveClass;
}

export function StreamModal({ slot, streamStatus, onSave, onTogglePlatform, onOpenWindow, onClose }: StreamModalProps) {
  const [twitchUrl, setTwitchUrl] = useState(slot.twitchUrl || '');
  const [twitchEnabled, setTwitchEnabled] = useState(Boolean(slot.twitchEnabled));
  const [kickUrl, setKickUrl] = useState(slot.kickUrl || '');
  const [kickEnabled, setKickEnabled] = useState(Boolean(slot.kickEnabled));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setTwitchUrl(slot.twitchUrl || '');
    setTwitchEnabled(Boolean(slot.twitchEnabled));
    setKickUrl(slot.kickUrl || '');
    setKickEnabled(Boolean(slot.kickEnabled));
    void window.midgard.refreshStreamAuth(slot.id);
  }, [slot.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSave({ twitchUrl, twitchEnabled, kickUrl, kickEnabled });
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
        <form id="midgard-stream-form" onSubmit={handleSubmit} className="p-5 space-y-3">
          <div className="mx-auto h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center">
            <Icon
              icon="solar:clapperboard-play-bold-duotone"
              className={`w-5 h-5 ${getStreamIconClass(twitchEnabled, kickEnabled, 'text-fuchsia-400')}`}
            />
          </div>

          <div className="text-center pb-1">
            <p className="text-sm font-medium text-white">{slot.name}</p>
            <p className="text-xs text-white/45">Twitch e Kick em segundo plano (160p, silenciadas)</p>
          </div>

          <PlatformRow
            label="Twitch"
            platformIcon="ri:twitch-fill"
            placeholder="Opcional — vazio usa a lista de canais das Configurações"
            url={twitchUrl}
            enabled={twitchEnabled}
            status={streamStatus?.twitch}
            accentClass="text-purple-400"
            onChangeUrl={setTwitchUrl}
            onBlurUrl={() => {
              if (twitchEnabled && twitchUrl.trim() !== (slot.twitchUrl || '').trim()) {
                void onTogglePlatform('twitch', true, twitchUrl);
              }
            }}
            onToggleEnabled={() => {
              const next = !twitchEnabled;
              setTwitchEnabled(next);
              void onTogglePlatform('twitch', next, twitchUrl);
            }}
            onOpenWindow={() => onOpenWindow('twitch', twitchUrl)}
          />

          <PlatformRow
            label="Kick"
            platformIcon="ri:kick-fill"
            placeholder="Opcional — vazio usa a lista de canais das Configurações"
            url={kickUrl}
            enabled={kickEnabled}
            status={streamStatus?.kick}
            accentClass="text-emerald-400"
            onChangeUrl={setKickUrl}
            onBlurUrl={() => {
              if (kickEnabled && kickUrl.trim() !== (slot.kickUrl || '').trim()) {
                void onTogglePlatform('kick', true, kickUrl);
              }
            }}
            onToggleEnabled={() => {
              const next = !kickEnabled;
              setKickEnabled(next);
              void onTogglePlatform('kick', next, kickUrl);
            }}
            onOpenWindow={() => onOpenWindow('kick', kickUrl)}
          />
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
          form="midgard-stream-form"
          disabled={saving}
          title={saving ? 'Salvando...' : 'Salvar'}
          className="mg-btn-icon h-9 w-9 bg-[#141414] hover:bg-[#1E1E1E]"
        >
          {saving ? (
            <Icon icon="solar:refresh-bold-duotone" className="w-4 h-4 text-emerald-400 animate-spin" />
          ) : (
            <svg viewBox="0 0 16 16" className="w-4 h-4 text-emerald-400" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
            </svg>
          )}
        </button>
      </div>
    </div>
  );
}
