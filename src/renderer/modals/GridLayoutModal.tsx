import { Icon } from '@iconify/react';
import { useEffect } from 'react';
import { GRID_PRESETS } from '../../shared/grid';
import type { GridPreset, ViewMode } from '../../shared/types';

interface GridLayoutModalProps {
  viewMode: ViewMode;
  value: GridPreset;
  onSelectGrid: (preset: GridPreset) => void;
  onClose: () => void;
}

export function GridLayoutModal({ viewMode, value, onSelectGrid, onClose }: GridLayoutModalProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex flex-col items-center justify-center gap-3 p-4"
    >
      <div className="w-full max-w-sm rounded-xl bg-[#121212] border border-white/[0.09] shadow-2xl overflow-hidden mg-pop-enter p-3">
        <div className="mx-auto h-9 w-9 rounded-lg bg-[#1A1A1A] border border-white/[0.09] flex items-center justify-center mb-3">
          <Icon icon="solar:widget-4-bold-duotone" className="w-5 h-5 text-white/75" />
        </div>
        <div className="grid grid-cols-4 gap-2">
          {GRID_PRESETS.map((preset) => {
            const active = viewMode === 'grid' && preset.value === value;
            return (
              <button
                key={preset.value}
                type="button"
                onClick={() => {
                  onSelectGrid(preset.value);
                  onClose();
                }}
                className={`h-14 rounded-lg border p-2 flex items-center justify-center transition-all duration-150 ease-out cursor-pointer active:scale-[0.96] ${
                  active
                    ? 'bg-[#1A1A1A] border-white/[0.11] bg-gradient-to-r from-white/[0.02] via-white/[0.008] to-transparent shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]'
                    : 'bg-[#1A1A1A] border-white/[0.08] hover:border-white/[0.15]'
                }`}
              >
                {preset.value === 'auto' ? (
                  <Icon
                    icon="solar:magic-stick-3-bold-duotone"
                    className={`w-6 h-6 ${active ? 'text-white' : 'text-white/45'}`}
                  />
                ) : (
                  <div
                    className="w-11 h-7 grid gap-0.5"
                    style={{
                      gridTemplateColumns: `repeat(${preset.cols}, minmax(0, 1fr))`,
                      gridTemplateRows: `repeat(${preset.rows}, minmax(0, 1fr))`,
                    }}
                  >
                    {Array.from({ length: preset.cols * preset.rows }).map((_, idx) => (
                      <span key={idx} className={`rounded-[2px] ${active ? 'bg-white/80' : 'bg-white/25'}`} />
                    ))}
                  </div>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <button
        type="button"
        onClick={onClose}
        className="mg-btn-icon h-9 w-9 bg-[#1A1A1A] hover:bg-[#222222] mg-pop-enter"
      >
        <Icon icon="solar:close-bold-duotone" className="w-[18px] h-[18px] text-rose-400" />
      </button>
    </div>
  );
}
