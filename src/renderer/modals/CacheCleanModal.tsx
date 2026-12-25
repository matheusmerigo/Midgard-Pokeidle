import { useEffect, useState } from 'react';
import { Icon } from '@iconify/react';
import { MAX_CACHE_CLEAN_MINUTES } from '../../shared/types';

interface CacheCleanModalProps {
  minutes: number;
  onClose: () => void;
}

export function CacheCleanModal({ minutes, onClose }: CacheCleanModalProps) {
  const [clearing, setClearing] = useState(false);
  const [lastEnabledMinutes, setLastEnabledMinutes] = useState(minutes > 0 ? minutes : 120);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const setMinutes = (next: number) => {
    const clamped = Math.min(MAX_CACHE_CLEAN_MINUTES, Math.max(0, Math.round(next) || 0));
    if (clamped > 0) setLastEnabledMinutes(clamped);
    void window.midgard.updateSettings({ autoCacheCleanMinutes: clamped });
  };

  const handleClearNow = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      await Promise.all([
        window.midgard.clearAllCache(),
        new Promise((resolve) => setTimeout(resolve, 650)),
      ]);
    } catch {
      // Ignore transient errors while clearing session cache.
    } finally {
      setClearing(false);
    }
  };

  const enabled = minutes > 0;

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex flex-col items-center justify-center gap-3 p-4"
    >
      <div className="w-full max-w-sm rounded-md bg-[#141414] border border-white/[0.08] shadow-2xl overflow-hidden mg-pop-enter p-5 space-y-4">
        <div className="mx-auto h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center">
          <Icon icon="solar:broom-bold-duotone" className="w-5 h-5 text-amber-400" />
        </div>

        <div className="text-center space-y-1">
          <p className="text-sm font-medium text-white">Limpeza de cache (RAM)</p>
          <p className="text-xs text-white/45">
            Limpa cache de memória e shaders sem apagar cookies ou logins
          </p>
        </div>

        <div className="rounded-md bg-[#0A0A0A] border border-white/[0.06] p-3 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-white">Limpeza automática</span>
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              aria-label="Limpeza automática"
              onClick={() => setMinutes(enabled ? 0 : lastEnabledMinutes)}
              className="mg-btn-icon"
            >
              {enabled ? (
                <Icon icon="solar:check-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
              ) : (
                <Icon icon="solar:close-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
              )}
            </button>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-white/60">Intervalo (min)</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setMinutes(minutes - 30)}
                className="mg-btn-icon"
              >
                <Icon icon="solar:minus-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
              </button>
              <input
                type="number"
                min={0}
                max={MAX_CACHE_CLEAN_MINUTES}
                step={30}
                value={minutes}
                onChange={(e) => setMinutes(Number(e.target.value))}
                className="w-20 h-8 rounded-md bg-[#141414] border border-white/[0.08] px-2.5 text-xs text-white text-center tabular-nums focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setMinutes(minutes + 30)}
                className="mg-btn-icon"
              >
                <Icon icon="solar:add-bold-duotone" className="w-[18px] h-[18px] text-emerald-400" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 mg-pop-enter">
        <button
          type="button"
          onClick={onClose}
          className="mg-btn-icon h-9 w-9 bg-[#141414] hover:bg-[#1E1E1E]"
        >
          <Icon icon="solar:close-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
        </button>

        <button
          type="button"
          disabled={clearing}
          onClick={() => void handleClearNow()}
          className="mg-btn-icon h-9 w-9 bg-[#141414] hover:bg-[#1E1E1E]"
        >
          <Icon
            icon="solar:broom-bold-duotone"
            className={`w-[18px] h-[18px] text-amber-400 ${clearing ? 'mg-sweep' : ''}`}
          />
        </button>
      </div>
    </div>
  );
}
