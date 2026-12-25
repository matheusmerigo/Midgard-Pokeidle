import { useEffect } from 'react';
import { Icon } from '@iconify/react';
import type { GridPreset, ViewMode } from '../../shared/types';

export const GRID_PRESETS: { value: GridPreset; label: string; cols: number; rows: number }[] = [
  { value: 'auto', label: 'Auto', cols: 0, rows: 0 },
  { value: '2x1', label: '2 × 1 (Colunas)', cols: 2, rows: 1 },
  { value: '3x1', label: '3 × 1 (Colunas)', cols: 3, rows: 1 },
  { value: '4x1', label: '4 × 1 (Colunas)', cols: 4, rows: 1 },
  { value: '2x2', label: '2 × 2', cols: 2, rows: 2 },
  { value: '1x2', label: '1 × 2 (Linhas)', cols: 1, rows: 2 },
  { value: '1x3', label: '1 × 3 (Linhas)', cols: 1, rows: 3 },
  { value: '1x4', label: '1 × 4 (Linhas)', cols: 1, rows: 4 },
  { value: '3x2', label: '3 × 2', cols: 3, rows: 2 },
  { value: '2x3', label: '2 × 3', cols: 2, rows: 3 },
  { value: '4x2', label: '4 × 2', cols: 4, rows: 2 },
  { value: '3x3', label: '3 × 3', cols: 3, rows: 3 },
];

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
      <div className="w-full max-w-sm rounded-md bg-[#141414] border border-white/[0.08] shadow-2xl overflow-hidden mg-pop-enter p-3">
        <div className="mx-auto h-9 w-9 rounded-md bg-[#1A1A1A] border border-white/[0.08] flex items-center justify-center mb-3">
          <Icon icon="solar:widget-4-bold-duotone" className="w-5 h-5 text-white/75" />
        </div>
        <div className="grid grid-cols-4 gap-2">
          {GRID_PRESETS.map((preset) => {
            const active = viewMode === 'grid' && preset.value === value;
            return (
              <button
                key={preset.value}
                type="button"
                title={preset.label}
                onClick={() => {
                  onSelectGrid(preset.value);
                  onClose();
                }}
                className={`h-14 rounded-md border p-2 flex items-center justify-center transition-all cursor-pointer active:scale-95 ${
                  active
                    ? 'bg-[#242424] border-white/[0.28]'
                    : 'bg-[#1A1A1A] border-white/[0.06] hover:bg-[#222222] hover:border-white/[0.14]'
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
                      <span
                        key={idx}
                        className={`rounded-[2px] ${
                          active ? 'bg-white/80' : 'bg-white/25'
                        }`}
                      />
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
        title="Fechar (Esc)"
        className="mg-btn-icon h-9 w-9 bg-[#141414] hover:bg-[#1E1E1E] mg-pop-enter"
      >
        <svg viewBox="0 0 16 16" className="w-4 h-4 text-rose-400" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      </button>
    </div>
  );
}
