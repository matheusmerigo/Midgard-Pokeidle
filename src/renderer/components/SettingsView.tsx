import { useEffect, useState } from 'react';
import { Icon } from '@iconify/react';
import type { AppSnapshot } from '../../shared/types';

interface SettingsViewProps {
  snapshot: AppSnapshot;
}

function SettingToggleButton({ checked, onClick, label }: { checked: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onClick}
      className="mg-btn-icon"
    >
      {checked ? (
        <svg viewBox="0 0 16 16" className="w-4 h-4 text-emerald-400" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
        </svg>
      ) : (
        <svg viewBox="0 0 16 16" className="w-4 h-4 text-rose-400" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      )}
    </button>
  );
}

export function SettingsView({ snapshot }: SettingsViewProps) {
  const { settings } = snapshot;
  const twitchJoined = (settings.twitchChannels || []).join(', ');
  const kickJoined = (settings.kickChannels || []).join(', ');
  const [twitchText, setTwitchText] = useState(twitchJoined);
  const [kickText, setKickText] = useState(kickJoined);

  useEffect(() => {
    setTwitchText(twitchJoined);
  }, [twitchJoined]);

  useEffect(() => {
    setKickText(kickJoined);
  }, [kickJoined]);

  const saveChannels = (key: 'twitchChannels' | 'kickChannels', raw: string) => {
    const list = raw
      .split(/[,\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (list.join(', ') === (key === 'twitchChannels' ? twitchJoined : kickJoined)) return;
    void window.midgard.updateSettings({ [key]: list });
  };

  const toggle = (key: 'closeToTray' | 'openAtLogin' | 'autoReconnect' | 'preventSleep') => {
    void window.midgard.updateSettings({ [key]: !settings[key] });
  };

  return (
    <div className="h-full overflow-y-auto space-y-3">
      <div className="rounded-md bg-[#141414] border border-white/[0.06] p-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center shrink-0">
            <Icon icon="solar:minimize-square-3-bold-duotone" className="w-[18px] h-[18px] text-sky-400" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-medium text-white">Fechar para a bandeja (System Tray)</div>
            <div className="text-xs text-white/45">Mantém as contas rodando em economia ao fechar a janela</div>
          </div>
        </div>
        <SettingToggleButton
          checked={settings.closeToTray}
          onClick={() => toggle('closeToTray')}
          label="Fechar para a bandeja"
        />
      </div>

      <div className="rounded-md bg-[#141414] border border-white/[0.06] p-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center shrink-0">
            <Icon icon="solar:rocket-2-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-medium text-white">Iniciar junto com o sistema</div>
            <div className="text-xs text-white/45">Abre o Midgard minimizado na bandeja ao ligar o PC</div>
          </div>
        </div>
        <SettingToggleButton
          checked={settings.openAtLogin}
          onClick={() => toggle('openAtLogin')}
          label="Iniciar junto com o sistema"
        />
      </div>

      <div className="rounded-md bg-[#141414] border border-white/[0.06] p-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center shrink-0">
            <Icon icon="solar:refresh-circle-bold-duotone" className="w-[18px] h-[18px] text-amber-400" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-medium text-white">Reconexão automática</div>
            <div className="text-xs text-white/45">Reconecta contas após queda de rede, erro ou suspensão do PC</div>
          </div>
        </div>
        <SettingToggleButton
          checked={settings.autoReconnect}
          onClick={() => toggle('autoReconnect')}
          label="Reconexão automática"
        />
      </div>

      <div className="rounded-md bg-[#141414] border border-white/[0.06] p-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center shrink-0">
            <Icon icon="solar:moon-sleep-bold-duotone" className="w-[18px] h-[18px] text-violet-400" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-medium text-white">Evitar suspensão do Windows</div>
            <div className="text-xs text-white/45">Impede o PC de suspender enquanto houver contas ativas (o monitor pode apagar)</div>
          </div>
        </div>
        <SettingToggleButton
          checked={settings.preventSleep}
          onClick={() => toggle('preventSleep')}
          label="Evitar suspensão do Windows"
        />
      </div>

      <div className="rounded-md bg-[#141414] border border-white/[0.06] p-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center shrink-0">
            <Icon icon="solar:server-square-bold-duotone" className="w-[18px] h-[18px] text-amber-400" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-medium text-white">Memory Guard (MB)</div>
            <div className="text-xs text-white/45">
              Recarrega automaticamente uma conta se ela ultrapassar esse limite de RAM (0 = desativado)
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() =>
              void window.midgard.updateSettings({
                memoryGuardMB: Math.max(0, settings.memoryGuardMB - 128),
              })
            }
            title="Diminuir 128 MB"
            className="mg-btn-icon"
          >
            <svg viewBox="0 0 16 16" className="w-3.5 h-3.5 text-rose-400" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M3.5 8h9" />
            </svg>
          </button>
          <input
            type="number"
            min={0}
            step={128}
            value={settings.memoryGuardMB}
            onChange={(e) =>
              void window.midgard.updateSettings({ memoryGuardMB: Math.max(0, Number(e.target.value) || 0) })
            }
            className="w-20 h-8 rounded-md bg-[#0A0A0A] border border-white/[0.08] px-2.5 text-xs text-white text-center tabular-nums focus:outline-none"
          />
          <button
            type="button"
            onClick={() =>
              void window.midgard.updateSettings({
                memoryGuardMB: settings.memoryGuardMB + 128,
              })
            }
            title="Aumentar 128 MB"
            className="mg-btn-icon"
          >
            <svg viewBox="0 0 16 16" className="w-3.5 h-3.5 text-emerald-400" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M8 3.5v9M3.5 8h9" />
            </svg>
          </button>
        </div>
      </div>

      <div className="rounded-md bg-[#141414] border border-white/[0.06] p-4 space-y-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center shrink-0">
            <Icon icon="solar:clapperboard-play-bold-duotone" className="w-[18px] h-[18px] text-fuchsia-400" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-medium text-white">Canais de Stream (ordem de prioridade)</div>
            <div className="text-xs text-white/45">
              Separe por vírgula. O Midgard abre automaticamente o primeiro canal ao vivo (160p + resgate de baú).
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="rounded-md bg-[#0A0A0A] border border-white/[0.06] p-3 space-y-1.5">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-purple-400">
              <Icon icon="ri:twitch-fill" className="w-3.5 h-3.5" />
              Twitch
            </span>
            <input
              type="text"
              value={twitchText}
              onChange={(e) => setTwitchText(e.target.value)}
              onBlur={() => saveChannels('twitchChannels', twitchText)}
              onKeyDown={(e) => e.key === 'Enter' && saveChannels('twitchChannels', twitchText)}
              placeholder="canal1, canal2, canal3..."
              className="w-full rounded-md bg-[#141414] border border-white/[0.08] px-3 py-1.5 text-xs text-white placeholder:text-white/30 focus:outline-none focus:border-white/30"
            />
          </div>

          <div className="rounded-md bg-[#0A0A0A] border border-white/[0.06] p-3 space-y-1.5">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400">
              <Icon icon="ri:kick-fill" className="w-3.5 h-3.5" />
              Kick
            </span>
            <input
              type="text"
              value={kickText}
              onChange={(e) => setKickText(e.target.value)}
              onBlur={() => saveChannels('kickChannels', kickText)}
              onKeyDown={(e) => e.key === 'Enter' && saveChannels('kickChannels', kickText)}
              placeholder="canal1, canal2, canal3..."
              className="w-full rounded-md bg-[#141414] border border-white/[0.08] px-3 py-1.5 text-xs text-white placeholder:text-white/30 focus:outline-none focus:border-white/30"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
