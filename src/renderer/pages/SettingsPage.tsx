import { Icon } from '@iconify/react';
import { useEffect, useState } from 'react';
import { type AppSnapshot, MAX_CACHE_CLEAN_MINUTES, type UpdateStatus } from '../../shared/types';

interface SettingsPageProps {
  snapshot: AppSnapshot;
}

function SettingToggleButton({
  checked,
  onClick,
  label,
}: {
  checked: boolean;
  onClick: () => void;
  label: string;
}) {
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
        <Icon icon="solar:check-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
      ) : (
        <Icon icon="solar:close-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
      )}
    </button>
  );
}

export function SettingsPage({ snapshot }: SettingsPageProps) {
  const { settings } = snapshot;
  const twitchJoined = (settings.twitchChannels || []).join(', ');
  const kickJoined = (settings.kickChannels || []).join(', ');
  const [twitchText, setTwitchText] = useState(twitchJoined);
  const [kickText, setKickText] = useState(kickJoined);
  const [backupMessage, setBackupMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>({
    status: 'idle',
    currentVersion: '0.2.0',
  });

  useEffect(() => {
    let active = true;
    let eventSeen = false;
    const off = window.midgard.onUpdateStatus((status) => {
      eventSeen = true;
      setUpdateStatus(status);
    });
    void window.midgard.getUpdateStatus().then((status) => {
      if (active && !eventSeen) setUpdateStatus(status);
    });
    return () => {
      active = false;
      off();
    };
  }, []);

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

  const setCacheCleanMinutes = (next: number) => {
    const clamped = Math.min(MAX_CACHE_CLEAN_MINUTES, Math.max(0, Math.round(next) || 0));
    void window.midgard.updateSettings({ autoCacheCleanMinutes: clamped });
  };

  return (
    <div className="h-full overflow-y-auto pr-0.5 grid grid-cols-1 xl:grid-cols-2 gap-3 auto-rows-max">
      {/* Row 1: Numeric resource & maintenance timers */}
      <div className="contents">
        <div className="rounded-xl bg-[#121212] border border-white/[0.08] p-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-lg bg-[#1A1A1A] border border-white/[0.09] flex items-center justify-center shrink-0">
              <Icon icon="solar:server-square-bold-duotone" className="w-[18px] h-[18px] text-amber-400" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-medium text-white truncate">Limite de memória</div>
              <div className="text-xs text-white/45 truncate">
                Reinicia a conta quando o uso de memória ultrapassa o limite definido.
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
              className="mg-btn-icon"
            >
              <Icon icon="solar:minus-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
            </button>
            <input
              type="number"
              min={0}
              step={128}
              value={settings.memoryGuardMB}
              onChange={(e) =>
                void window.midgard.updateSettings({
                  memoryGuardMB: Math.max(0, Number(e.target.value) || 0),
                })
              }
              className="w-16 h-8 rounded-lg bg-[#070707] border border-white/[0.09] px-2 text-xs text-white text-center tabular-nums focus:outline-none"
            />
            <button
              type="button"
              onClick={() =>
                void window.midgard.updateSettings({
                  memoryGuardMB: settings.memoryGuardMB + 128,
                })
              }
              className="mg-btn-icon"
            >
              <Icon icon="solar:add-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
            </button>
          </div>
        </div>

        <div className="rounded-xl bg-[#121212] border border-white/[0.08] p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-lg bg-[#1A1A1A] border border-white/[0.09] flex items-center justify-center shrink-0">
              <Icon icon="solar:restart-bold-duotone" className="w-[18px] h-[18px] text-sky-400" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-medium text-white truncate">Reinício automático</div>
              <div className="text-xs text-white/45 truncate">
                Reinicia as contas em sequência no intervalo configurado.
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() =>
                void window.midgard.updateSettings({
                  autoReloadMinutes: Math.max(0, (settings.autoReloadMinutes ?? 0) - 60),
                })
              }
              className="mg-btn-icon"
            >
              <Icon icon="solar:minus-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
            </button>
            <input
              type="number"
              min={0}
              step={60}
              value={settings.autoReloadMinutes ?? 0}
              onChange={(e) =>
                void window.midgard.updateSettings({
                  autoReloadMinutes: Math.max(0, Number(e.target.value) || 0),
                })
              }
              className="w-16 h-8 rounded-lg bg-[#070707] border border-white/[0.09] px-2 text-xs text-white text-center tabular-nums focus:outline-none"
            />
            <button
              type="button"
              onClick={() =>
                void window.midgard.updateSettings({
                  autoReloadMinutes: (settings.autoReloadMinutes ?? 0) + 60,
                })
              }
              className="mg-btn-icon"
            >
              <Icon icon="solar:add-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
            </button>
          </div>
        </div>

        <div className="hidden">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-lg bg-[#1A1A1A] border border-white/[0.09] flex items-center justify-center shrink-0">
              <Icon icon="solar:broom-bold-duotone" className="w-[18px] h-[18px] text-amber-400" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-medium text-white truncate">Limpeza de cache</div>
              <div className="text-xs text-white/45 truncate">Remove caches temporários do Chromium.</div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setCacheCleanMinutes((settings.autoCacheCleanMinutes ?? 0) - 30)}
              className="mg-btn-icon"
            >
              <Icon icon="solar:minus-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
            </button>
            <input
              type="number"
              min={0}
              max={MAX_CACHE_CLEAN_MINUTES}
              step={30}
              value={settings.autoCacheCleanMinutes ?? 0}
              onChange={(e) => setCacheCleanMinutes(Number(e.target.value))}
              className="w-16 h-8 rounded-lg bg-[#070707] border border-white/[0.09] px-2 text-xs text-white text-center tabular-nums focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setCacheCleanMinutes((settings.autoCacheCleanMinutes ?? 0) + 30)}
              className="mg-btn-icon"
            >
              <Icon icon="solar:add-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
            </button>
          </div>
        </div>
      </div>

      {/* Row 2: System tray & startup */}
      <div className="contents">
        <div className="hidden">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-lg bg-[#1A1A1A] border border-white/[0.09] flex items-center justify-center shrink-0">
              <Icon icon="solar:minimize-square-3-bold-duotone" className="w-[18px] h-[18px] text-sky-400" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-medium text-white">Fechar na bandeja</div>
              <div className="text-xs text-white/45 truncate">Mantém o Midgard ativo ao fechar a janela.</div>
            </div>
          </div>
          <SettingToggleButton
            checked={settings.closeToTray}
            onClick={() => toggle('closeToTray')}
            label="Fechar para a bandeja"
          />
        </div>

        <div className="hidden">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-lg bg-[#1A1A1A] border border-white/[0.09] flex items-center justify-center shrink-0">
              <Icon icon="solar:rocket-2-bold-duotone" className="hidden" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-medium text-white">Iniciar com o sistema</div>
              <div className="text-xs text-white/45 truncate">
                Abre o Midgard automaticamente com o Windows.
              </div>
            </div>
          </div>
          <SettingToggleButton
            checked={settings.openAtLogin}
            onClick={() => toggle('openAtLogin')}
            label="Iniciar junto com o sistema"
          />
        </div>
      </div>

      {/* Row 3: Stability & power */}
      <div className="contents">
        <div className="rounded-xl bg-[#121212] border border-white/[0.08] p-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-lg bg-[#1A1A1A] border border-white/[0.09] flex items-center justify-center shrink-0">
              <Icon icon="solar:wi-fi-cog-bold-duotone" className="w-[18px] h-[18px] text-amber-400" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-medium text-white">Reconexão automática</div>
              <div className="text-xs text-white/45 truncate">
                Restaura a conexão das contas após uma falha de rede.
              </div>
            </div>
          </div>
          <SettingToggleButton
            checked={settings.autoReconnect}
            onClick={() => toggle('autoReconnect')}
            label="Reconexão automática"
          />
        </div>

        <div className="hidden">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-lg bg-[#1A1A1A] border border-white/[0.09] flex items-center justify-center shrink-0">
              <Icon icon="solar:moon-sleep-bold-duotone" className="w-[18px] h-[18px] text-sky-400" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-medium text-white">Evitar suspensão do Windows</div>
              <div className="text-xs text-white/45 truncate">
                Impede o PC de suspender enquanto houver contas ativas (o monitor pode apagar)
              </div>
            </div>
          </div>
          <SettingToggleButton
            checked={settings.preventSleep}
            onClick={() => toggle('preventSleep')}
            label="Evitar suspensão do Windows"
          />
        </div>
      </div>

      {/* Row 4: Backup & updates */}
      <div className="contents">
        <div className="hidden">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-lg bg-[#1A1A1A] border border-white/[0.09] flex items-center justify-center shrink-0">
              <Icon icon="solar:folder-with-files-bold-duotone" className="w-[18px] h-[18px] text-sky-400" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-medium text-white">Backup de configurações</div>
              <div className="text-xs text-white/45 truncate">
                {backupMessage ? (
                  <span className={backupMessage.kind === 'error' ? 'text-rose-400' : 'text-emerald-400'}>
                    {backupMessage.text}
                  </span>
                ) : (
                  'Exporte ou importe contas, grupos e canais em JSON'
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={async () => {
                setBackupMessage(null);
                const res = await window.midgard.exportConfig();
                if (res.canceled) return;
                if (res.error) setBackupMessage({ kind: 'error', text: res.error });
                else setBackupMessage({ kind: 'ok', text: 'Backup exportado com sucesso.' });
              }}
              className="h-8 px-3 rounded-lg bg-[#1A1A1A] border border-white/[0.09] hover:bg-[#222222] hover:border-white/[0.15] active:bg-[#222222] text-xs font-medium text-white/85 flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Icon icon="solar:download-minimalistic-bold-duotone" className="w-4 h-4 text-emerald-400" />
              Exportar
            </button>
            <button
              type="button"
              onClick={async () => {
                setBackupMessage(null);
                const res = await window.midgard.importConfig();
                if (res.canceled) return;
                if (res.error) setBackupMessage({ kind: 'error', text: res.error });
                else {
                  setBackupMessage({
                    kind: 'ok',
                    text: `Importado: ${res.groups ?? 0} grupo(s) e ${res.slots ?? 0} conta(s).`,
                  });
                }
              }}
              className="h-8 px-3 rounded-lg bg-[#1A1A1A] border border-white/[0.09] hover:bg-[#222222] hover:border-white/[0.15] active:bg-[#222222] text-xs font-medium text-white/85 flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Icon icon="solar:folder-with-files-bold-duotone" className="w-4 h-4 text-sky-400" />
              Importar
            </button>
          </div>
        </div>

        <div className="rounded-xl bg-[#121212] border border-white/[0.08] p-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-lg bg-[#1A1A1A] border border-white/[0.09] flex items-center justify-center shrink-0">
              <Icon icon="solar:cloud-download-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-medium text-white">
                Atualizações{' '}
                <span className="text-xs font-normal text-white/40">v{updateStatus.currentVersion}</span>
              </div>
              <div className="text-xs text-white/45 truncate">
                {updateStatus.status === 'checking' && 'Verificando novas versões...'}
                {updateStatus.status === 'available' && `Nova versão disponível: v${updateStatus.version}`}
                {updateStatus.status === 'downloading' &&
                  `Baixando atualização... ${updateStatus.percent ?? 0}%`}
                {updateStatus.status === 'downloaded' &&
                  `Versão v${updateStatus.version} pronta para instalar.`}
                {updateStatus.status === 'up-to-date' &&
                  (updateStatus.message || 'Você já está na versão mais recente.')}
                {updateStatus.status === 'error' && (
                  <span className="text-rose-400">
                    {updateStatus.message || 'Falha ao verificar atualizações.'}
                  </span>
                )}
                {updateStatus.status === 'idle' && 'Consulta a versão mais recente do Midgard no GitHub.'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {updateStatus.status === 'available' ? (
              <button
                type="button"
                onClick={() => void window.midgard.downloadUpdate()}
                className="h-8 px-3 rounded-lg bg-[#1A1A1A] border border-white/[0.09] hover:bg-[#222222] hover:border-white/[0.15] active:bg-[#222222] text-xs font-medium text-emerald-400 flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Icon icon="solar:download-minimalistic-bold-duotone" className="w-4 h-4" />
                Baixar
              </button>
            ) : updateStatus.status === 'downloaded' ? (
              <button
                type="button"
                onClick={() => void window.midgard.installUpdate()}
                className="h-8 px-3 rounded-lg bg-[#1A1A1A] border border-white/[0.09] hover:bg-[#222222] hover:border-white/[0.15] active:bg-[#222222] text-xs font-medium text-emerald-400 flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Icon icon="solar:restart-bold-duotone" className="w-4 h-4" />
                Reiniciar e atualizar
              </button>
            ) : (
              <button
                type="button"
                aria-label="Verificar atualizações"
                title="Verificar atualizações"
                disabled={updateStatus.status === 'checking' || updateStatus.status === 'downloading'}
                onClick={() => void window.midgard.checkForUpdates()}
                className="mg-btn-icon"
              >
                <Icon
                  icon="solar:refresh-bold-duotone"
                  className={`w-[18px] h-[18px] text-sky-400 ${updateStatus.status === 'checking' ? 'animate-spin' : ''}`}
                />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Row 5: Stream channels (full width) */}
      <div className="hidden">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-9 w-9 rounded-lg bg-[#1A1A1A] border border-white/[0.09] flex items-center justify-center shrink-0">
            <Icon
              icon="solar:clapperboard-play-bold-duotone"
              className="w-[18px] h-[18px] text-fuchsia-400"
            />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-medium text-white">Canais de Stream (ordem de prioridade)</div>
            <div className="text-xs text-white/45">
              Separe por vírgula. O Midgard abre automaticamente o primeiro canal ao vivo (160p + resgate de
              baú).
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="rounded-xl bg-[#070707] border border-white/[0.08] p-3 space-y-1.5">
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
              className="w-full rounded-lg bg-[#121212] border border-white/[0.09] px-3 py-1.5 text-xs text-white placeholder:text-white/30 focus:outline-none focus:border-white/[0.11]"
            />
          </div>

          <div className="rounded-xl bg-[#070707] border border-white/[0.08] p-3 space-y-1.5">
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
              className="w-full rounded-lg bg-[#121212] border border-white/[0.09] px-3 py-1.5 text-xs text-white placeholder:text-white/30 focus:outline-none focus:border-white/[0.11]"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
