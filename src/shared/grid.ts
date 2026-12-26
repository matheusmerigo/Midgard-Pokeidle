export const GRID_PRESETS = [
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
] as const;

export type GridPreset = (typeof GRID_PRESETS)[number]['value'];

export function isGridPreset(value: unknown): value is GridPreset {
  return GRID_PRESETS.some((item) => item.value === value);
}

export function resolveGridDimensions(value: GridPreset, count: number) {
  const preset = GRID_PRESETS.find((item) => item.value === value);
  const cols = preset?.cols || Math.min(3, Math.ceil(Math.sqrt(Math.max(1, count))));
  // At minimum window height, a fifth row would leave too little space for the game.
  const rows = Math.min(4, Math.max(preset?.rows || 1, Math.ceil(count / cols)));
  const capacity = cols * rows;
  return { cols, rows, capacity, pages: Math.max(1, Math.ceil(count / capacity)) };
}
