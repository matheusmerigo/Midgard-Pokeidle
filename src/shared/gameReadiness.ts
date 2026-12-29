export type GameReadinessState = 'unknown' | 'loading' | 'ready';

export interface GameReadiness {
  state: GameReadinessState;
  occupied: number;
  ready: number;
}

export function isPokeIdleUrl(rawUrl: string): boolean {
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase();
    return hostname === 'pokeidle.io' || hostname.endsWith('.pokeidle.io');
  } catch {
    return false;
  }
}

export function normalizeGameReadiness(raw: unknown): GameReadiness | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (value.state !== 'unknown' && value.state !== 'loading' && value.state !== 'ready') return null;
  if (
    typeof value.occupied !== 'number' ||
    !Number.isSafeInteger(value.occupied) ||
    value.occupied < 0 ||
    value.occupied > 4 ||
    typeof value.ready !== 'number' ||
    !Number.isSafeInteger(value.ready) ||
    value.ready < 0 ||
    value.ready > value.occupied
  ) {
    return null;
  }

  const state = value.state === 'ready' && value.ready !== value.occupied ? 'loading' : value.state;
  return { state, occupied: value.occupied, ready: value.ready };
}

export function isGameReadyForEco(
  readiness: GameReadiness | null,
  updatedAt: number,
  now = Date.now(),
  staleAfterMs = 5_000,
): boolean {
  return Boolean(
    readiness?.state === 'ready' &&
      Number.isFinite(updatedAt) &&
      updatedAt > 0 &&
      now >= updatedAt &&
      now - updatedAt <= staleAfterMs,
  );
}

export function isReadyPokeIdleCardStatus(status: string): boolean {
  const normalized = status.replace(/\s+/g, ' ').trim();
  return (
    /\b(?:nv|niv\.?|lv|lvl)\s*\d+\b/i.test(normalized) && /\b(?:nível|nivel|level)\s*\d+\b/i.test(normalized)
  );
}

export function isEmptyPokeIdleCardStatus(status: string): boolean {
  const normalized = status
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  return /^(?:esperando\s+(?:o\s+)?login|waiting\s+for\s+(?:the\s+)?login|esperando\s+el\s+(?:inicio\s+de\s+)?sesion)[.!…]*$/.test(
    normalized,
  );
}
