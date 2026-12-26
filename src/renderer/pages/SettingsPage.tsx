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
  const [clearingCache, setClearingCache] = useState(false);
  const [backupMessage, setBackupMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>({
    status: 'idle',
    currentVersion: '0.1.0',
  });

  useEffect(() => {
    void window.midgard.getUpdateStatus().then(setUpdateStatus);
    return window.midgard.onUpdateStatus(setUpdateStatus);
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

  const handleClearCacheNow = async () => {
    if (clearingCache) return;
    setClearingCache(true);
    try {
      await Promise.all([window.midgard.clearAllCache(), new Promise((resolve) => setTimeout(resolve, 650))]);
    } catch {
      // Ignore transient errors while clearing session cache.
    } finally {
      setClearingCache(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto pr-0.5 space-y-3">
      {/* Row 1: Numeric resource & maintenance timers */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-3">
        <div className="rounded-md bg-[#141414] border border-white/[0.06] p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center shrink-0">
              <Icon icon="solar:server-square-bold-duotone" className="w-[18px] h-[18px] text-amber-400" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-medium text-white truncate">Memory Guard (MB)</div>
              <div className="text-xs text-white/45 truncate">
                Recarrega ao ultrapassar o limite de RAM (0 = off)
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
              className="w-16 h-8 rounded-md bg-[#0A0A0A] border border-white/[0.08] px-2 text-xs text-white text-center tabular-nums focus:outline-none"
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

        <div className="rounded-md bg-[#141414] border border-white/[0.06] p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center shrink-0">
              <Icon icon="solar:restart-bold-duotone" className="w-[18px] h-[18px] text-sky-400" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-medium text-white truncate">Auto-reiniciar (min)</div>
              <div className="text-xs text-white/45 truncate">Reinicia contas em sequência (0 = off)</div>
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
              className="w-16 h-8 rounded-md bg-[#0A0A0A] border border-white/[0.08] px-2 text-xs text-white text-center tabular-nums focus:outline-none"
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

        <div className="rounded-md bg-[#141414] border border-white/[0.06] p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center shrink-0">
              <Icon icon="solar:broom-bold-duotone" className="w-[18px] h-[18px] text-amber-400" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-medium text-white truncate">Limpeza de cache (min)</div>
              <div className="text-xs text-white/45 truncate">
                Limpa HTTP, CacheStorage e shaders (0 = off)
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={clearingCache}
              onClick={() => void handleClearCacheNow()}
              aria-label="Limpar cache agora"
              className="mg-btn-icon mr-1"
            >
              <Icon
                icon={clearingCache ? 'solar:refresh-bold-duotone' : 'solar:broom-bold-duotone'}
                className={`w-[18px] h-[18px] text-amber-400 ${clearingCache ? 'animate-spin' : ''}`}
              />
            </button>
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
              className="w-16 h-8 rounded-md bg-[#0A0A0A] border border-white/[0.08] px-2 text-xs text-white text-center tabular-nums focus:outline-none"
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
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
        <div className="rounded-md bg-[#141414] border border-white/[0.06] p-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center shrink-0">
              <Icon icon="solar:minimize-square-3-bold-duotone" className="w-[18px] h-[18px] text-sky-400" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-medium text-white">Fechar para a bandeja (System Tray)</div>
              <div className="text-xs text-white/45 truncate">
                Mantém as contas rodando em economia ao fechar a janela
              </div>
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
              <div className="text-xs text-white/45 truncate">
                Abre o Midgard minimizado na bandeja ao ligar o PC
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
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
        <div className="rounded-md bg-[#141414] border border-white/[0.06] p-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center shrink-0">
              <Icon icon="solar:refresh-circle-bold-duotone" className="w-[18px] h-[18px] text-amber-400" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-medium text-white">Reconexão automática</div>
              <div className="text-xs text-white/45 truncate">
                Reconecta contas após queda de rede, erro ou suspensão do PC
              </div>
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
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
        <div className="rounded-md bg-[#141414] border border-white/[0.06] p-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center shrink-0">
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
              className="h-8 px-3 rounded-md bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] hover:border-white/[0.16] text-xs font-medium text-white/85 flex items-center gap-1.5 transition-colors cursor-pointer"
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
              className="h-8 px-3 rounded-md bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] hover:border-white/[0.16] text-xs font-medium text-white/85 flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Icon icon="solar:folder-with-files-bold-duotone" className="w-4 h-4 text-sky-400" />
              Importar
            </button>
          </div>
        </div>

        <div className="rounded-md bg-[#141414] border border-white/[0.06] p-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center shrink-0">
              <Icon icon="solar:refresh-circle-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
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
                {updateStatus.status === 'idle' && 'Verifique novas versões publicadas no GitHub Releases.'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {updateStatus.status === 'available' ? (
              <button
                type="button"
                onClick={() => void window.midgard.downloadUpdate()}
                className="h-8 px-3 rounded-md bg-[#1A1A1A] border border-emerald-500/30 hover:bg-emerald-500/15 text-xs font-medium text-emerald-300 flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Icon icon="solar:download-minimalistic-bold-duotone" className="w-4 h-4" />
                Baixar
              </button>
            ) : updateStatus.status === 'downloaded' ? (
              <button
                type="button"
                onClick={() => void window.midgard.installUpdate()}
                className="h-8 px-3 rounded-md bg-[#1A1A1A] border border-emerald-500/30 hover:bg-emerald-500/15 text-xs font-medium text-emerald-300 flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Icon icon="solar:restart-bold-duotone" className="w-4 h-4" />
                Reiniciar e atualizar
              </button>
            ) : (
              <button
                type="button"
                disabled={updateStatus.status === 'checking' || updateStatus.status === 'downloading'}
                onClick={() => void window.midgard.checkForUpdates()}
                className="h-8 px-3 rounded-md bg-[#1A1A1A] border border-white/[0.08] hover:bg-[#242424] hover:border-white/[0.16] disabled:opacity-40 text-xs font-medium text-white/85 flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Icon
                  icon="solar:refresh-bold-duotone"
                  className={`w-4 h-4 text-sky-400 ${updateStatus.status === 'checking' ? 'animate-spin' : ''}`}
                />
                Verificar
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Row 5: Stream channels (full width) */}
      <div className="rounded-md bg-[#141414] border border-white/[0.06] p-4 space-y-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center shrink-0">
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
