const UNIT_MULTIPLIERS: Record<string, number> = {
  k: 1e3,
  mil: 1e3,
  m: 1e6,
  mi: 1e6,
  b: 1e9,
  bi: 1e9,
  t: 1e12,
};

function parseLocalizedNumber(raw: string): number | undefined {
  let normalized = raw;
  const commaIndex = raw.lastIndexOf(',');
  const dotIndex = raw.lastIndexOf('.');

  if (commaIndex >= 0 && dotIndex >= 0) {
    normalized = commaIndex > dotIndex ? raw.replace(/\./g, '').replace(',', '.') : raw.replace(/,/g, '');
  } else if (commaIndex >= 0) {
    normalized = raw.replace(/\./g, '').replace(',', '.');
  } else if (dotIndex >= 0) {
    if (/^\d{1,3}(?:\.\d{3})+$/.test(raw)) {
      normalized = raw.replace(/\./g, '');
    } else {
      const lastDot = raw.lastIndexOf('.');
      normalized = `${raw.slice(0, lastDot).replace(/\./g, '')}.${raw.slice(lastDot + 1)}`;
    }
  }

  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function formatCompactNumber(value: number): string {
  const magnitude = Math.abs(value);
  const units = [
    { threshold: 1e12, suffix: 'T' },
    { threshold: 1e9, suffix: 'B' },
    { threshold: 1e6, suffix: 'M' },
    { threshold: 1e3, suffix: 'K' },
  ];
  const unit = units.find(({ threshold }) => magnitude >= threshold);
  if (!unit) return new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 }).format(value);

  const scaled = value / unit.threshold;
  const hasFraction = Math.abs(scaled % 1) > Number.EPSILON;
  return `${new Intl.NumberFormat('pt-BR', { maximumFractionDigits: hasFraction ? 1 : 0 }).format(scaled)}${unit.suffix}`;
}

export function formatCompactMetric(value?: string): string {
  if (!value?.trim()) return '—';

  return value.replace(/(\d[\d.,]*)(?:\s*(mil|mi|bi|[kmbt]))?/gi, (match, raw: string, unit?: string) => {
    const parsed = parseLocalizedNumber(raw);
    if (parsed === undefined) return match;
    const multiplier = unit ? (UNIT_MULTIPLIERS[unit.toLowerCase()] ?? 1) : 1;
    return formatCompactNumber(parsed * multiplier);
  });
}
