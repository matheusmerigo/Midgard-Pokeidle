import { isEmptyPokeIdleCardStatus, isReadyPokeIdleCardStatus } from '../shared/gameReadiness';
import type { SlotGameAccountInfo, SlotGameReadiness, SlotOverviewInfo } from '../shared/types';

function digits(raw: string | null | undefined): number | undefined {
  const value = (raw ?? '').replace(/\D/g, '');
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function findFirstMatchingText(root: HTMLElement, pattern: RegExp): string | undefined {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const candidate = node.textContent?.trim() ?? '';
    if (pattern.test(candidate)) return candidate.slice(0, 28);
    node = walker.nextNode();
  }
  return undefined;
}

function readRates(doc: Document): {
  xpPerHour?: string;
  goldPerHour?: string;
  killsPerHour?: string;
  capturesPerHour?: string;
} {
  let xpPerHour: string | undefined;
  let goldPerHour: string | undefined;
  let killsPerHour: string | undefined;
  let capturesPerHour: string | undefined;
  for (const card of doc.querySelectorAll<HTMLElement>('.eco-kpi')) {
    const text = card.textContent ?? '';
    const normalized = text
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    const isXp = normalized.includes('xp treinador');
    const isGold = normalized.includes('lucro');
    const isKills = normalized.includes('abates');
    const isCaptures = normalized.includes('capturas');
    if (
      (!isXp || xpPerHour) &&
      (!isGold || goldPerHour) &&
      (!isKills || killsPerHour) &&
      (!isCaptures || capturesPerHour)
    ) {
      continue;
    }

    let value: string | undefined;
    if (isCaptures || isKills) {
      value = findFirstMatchingText(card, /^\d[\d.,]*(?:\s*(?:mil|mi|bi|[kmbt])\b)?(?:\s*\/h)?$/i);
      if (!value) {
        const match = text.match(/(?:capturas|abates)\s*(\d[\d.,]*(?:\s*(?:mil|mi|bi|[kmbt])\b)?)/i);
        value = match?.[1]?.trim().slice(0, 28);
      }
    } else {
      value = findFirstMatchingText(card, /\/h\b/i);
      if (!value) {
        const match = text.match(/([0-9][0-9.,\s]*(?:mil|mi|bi|k|m|b)?\s*\/h)/i);
        value = match?.[1]?.trim().slice(0, 28);
      }
    }
    if (isXp && !xpPerHour) xpPerHour = value;
    if (isGold && !goldPerHour) goldPerHour = value;
    if (isKills && !killsPerHour) killsPerHour = value;
    if (isCaptures && !capturesPerHour) capturesPerHour = value;
    if (xpPerHour && goldPerHour && killsPerHour && capturesPerHour) break;
  }
  return { xpPerHour, goldPerHour, killsPerHour, capturesPerHour };
}

const SPRITE_REFRESH_MS = 30_000;
const EMPTY_MULTI_SETTLE_MS = 5_000;
const spriteCache = new WeakMap<HTMLCanvasElement, { identity: string; data: string; capturedAt: number }>();
let emptyMultiSince = 0;

function readCanvasSprite(
  canvas: HTMLCanvasElement | null | undefined,
  identity: string,
): string | undefined {
  if (!canvas || canvas.width <= 0 || canvas.height <= 0) return undefined;
  const cached = spriteCache.get(canvas);
  if (cached?.identity === identity && Date.now() - cached.capturedAt < SPRITE_REFRESH_MS) {
    return cached.data;
  }
  try {
    const data = canvas.toDataURL('image/png');
    if (data.length >= 200 && data.length <= 16_000) {
      spriteCache.set(canvas, { identity, data, capturedAt: Date.now() });
      return data;
    }
  } catch {
    // A canvas can be unavailable while the game is drawing its next frame.
  }
  return cached?.identity === identity ? cached.data : undefined;
}

function readNameWithoutLevel(element: HTMLElement | null | undefined): string {
  if (!element) return '';
  let text = '';
  for (const child of element.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      text += child.textContent ?? '';
    } else if (child.nodeType === Node.ELEMENT_NODE && !(child as Element).classList.contains('pl-lv')) {
      text += child.textContent ?? '';
    }
  }
  return text.trim();
}

function readGameAccount(doc: Document | null, index: number): SlotGameAccountInfo {
  if (!doc) return { index, loading: true };

  const card = doc.getElementById('ativo-card');
  const nameElement = card?.querySelector<HTMLElement>('.ativo-nome');
  const levelText = nameElement?.querySelector<HTMLElement>('.pl-lv')?.textContent ?? '';
  const rawName = readNameWithoutLevel(nameElement);
  const pokemonName = rawName ? rawName.slice(0, 48) : undefined;
  const levelMatch = levelText.match(/(?:nv|lvl?)\s*(\d+)/i);
  const pokemonLevel = levelMatch?.[1] ? Number(levelMatch[1]) : undefined;
  const pokemonSprite = pokemonName
    ? readCanvasSprite(card?.querySelector<HTMLCanvasElement>('canvas'), `pokemon:${pokemonName}`)
    : undefined;

  const sub = card?.querySelector<HTMLElement>('.ativo-sub');
  const powerMatch = sub?.textContent?.match(/poder\s+([0-9.,]+)/i);
  const pokemonPower = powerMatch?.[1]?.slice(0, 16);
  const typeElements = [...(sub?.querySelectorAll<HTMLElement>('.tipo') ?? [])].slice(0, 4);
  const pokemonXpBar = card?.querySelector<HTMLElement>('.barra.xp');
  const pokemonXpText = pokemonXpBar?.querySelector('span')?.textContent?.trim().slice(0, 48);
  const rawPokemonXpPercent = Number.parseFloat(
    pokemonXpBar?.querySelector<HTMLElement>('.fill')?.style.width ?? '',
  );
  const pokemonXpPercent = Number.isFinite(rawPokemonXpPercent)
    ? Math.max(0, Math.min(100, Math.round(rawPokemonXpPercent * 100) / 100))
    : undefined;
  const trainerLevel = digits(doc.getElementById('tr-level')?.textContent);
  const rawTrainerName = doc.getElementById('tr-nick')?.textContent?.trim();
  const trainerName = rawTrainerName && rawTrainerName !== '—' ? rawTrainerName.slice(0, 48) : undefined;
  const trainerCanvas = doc.querySelector<HTMLCanvasElement>('#tr-retrato canvas');
  const trainerSprite = readCanvasSprite(trainerCanvas, `trainer:${trainerName ?? ''}`);
  const xpBar = doc.getElementById('tr-xp-fill') as HTMLElement | null;
  const trainerXpText = doc.getElementById('tr-xp-txt')?.textContent?.trim().slice(0, 24);
  const trainerXpTooltip = xpBar?.parentElement?.title.trim().slice(0, 140);
  const xpFromStyle = Number.parseFloat(xpBar?.style.width ?? '');
  const xpFromText = /^\s*\d+(?:[.,]\d+)?\s*%/.test(trainerXpText ?? '')
    ? Number.parseFloat((trainerXpText ?? '').replace(',', '.'))
    : Number.NaN;
  const xpValue = Number.isFinite(xpFromStyle) ? xpFromStyle : xpFromText;
  const xpPercent = Number.isFinite(xpValue)
    ? Math.max(0, Math.min(100, Math.round(xpValue * 100) / 100))
    : undefined;
  const rates = readRates(doc);

  return {
    index,
    loading: trainerLevel === undefined,
    pokemonName,
    pokemonLevel: Number.isSafeInteger(pokemonLevel) && (pokemonLevel ?? 0) > 0 ? pokemonLevel : undefined,
    pokemonSprite,
    pokemonTypes: typeElements
      .map((element) => element.textContent?.trim().slice(0, 12))
      .filter((value): value is string => Boolean(value))
      .slice(0, 4),
    pokemonPower,
    pokemonPotential: card?.querySelector<HTMLElement>('.cm-pot')?.textContent?.trim().slice(0, 16),
    pokemonIv: card?.querySelector<HTMLElement>('.pk-selo-iv')?.textContent?.trim().slice(0, 16),
    pokemonQuality: card?.querySelector<HTMLElement>('.pk-selo-q')?.textContent?.trim().slice(0, 16),
    pokemonGrade: card?.querySelector<HTMLElement>('.pk-selo-n')?.textContent?.trim().slice(0, 16),
    pokemonXpText,
    pokemonXpPercent,
    trainerName,
    trainerSprite,
    trainerLevel,
    xpPercent,
    trainerXpText,
    trainerXpTooltip,
    xpPerHour: rates.xpPerHour,
    goldPerHour: rates.goldPerHour,
    killsPerHour: rates.killsPerHour,
    capturesPerHour: rates.capturesPerHour,
  };
}

function readMultiAccounts(): SlotGameAccountInfo[] {
  const frames: Array<{ doc: Document | null; explicitIndex?: number }> = [];
  for (const frame of document.querySelectorAll<HTMLIFrameElement>('iframe')) {
    let url: URL;
    try {
      url = new URL(frame.src, location.href);
    } catch {
      continue;
    }
    if (url.origin !== location.origin || url.pathname.replace(/\/$/, '') !== '/app') continue;

    const rawConta = url.searchParams.get('conta');
    const parsedIndex = rawConta !== null ? Number(rawConta) : Number.NaN;
    const explicitIndex =
      Number.isSafeInteger(parsedIndex) && parsedIndex >= 1 && parsedIndex <= 4 ? parsedIndex : undefined;
    let doc: Document | null = null;
    try {
      doc = frame.contentDocument;
    } catch {
      doc = null;
    }
    frames.push({ doc, explicitIndex });
  }

  const usedIndices = new Set<number>();
  for (const item of frames) {
    if (item.explicitIndex !== undefined) usedIndices.add(item.explicitIndex);
  }

  const accounts: SlotGameAccountInfo[] = [];
  for (const item of frames) {
    let index = item.explicitIndex;
    if (index === undefined) {
      for (let candidate = 1; candidate <= 4; candidate++) {
        if (!usedIndices.has(candidate)) {
          index = candidate;
          usedIndices.add(candidate);
          break;
        }
      }
    }
    if (index === undefined) continue;
    try {
      accounts.push(readGameAccount(item.doc, index));
    } catch {
      accounts.push({ index, loading: true });
    }
  }

  const seen = new Set<number>();
  return accounts
    .sort((a, b) => a.index - b.index)
    .filter((account) => {
      if (seen.has(account.index)) return false;
      seen.add(account.index);
      return true;
    })
    .slice(0, 4);
}

export function readOverviewTelemetry(): SlotOverviewInfo | null {
  const isMulti = location.pathname.replace(/\/$/, '') === '/multi';
  if (isMulti) return { isMulti: true, accounts: readMultiAccounts() };
  if (location.pathname.replace(/\/$/, '') !== '/app') return { isMulti: false, accounts: [] };
  return { isMulti: false, accounts: [readGameAccount(document, 1)] };
}

export function readGameReadiness(): SlotGameReadiness | null {
  const pathname = location.pathname.replace(/\/$/, '');
  if (pathname === '/multi') {
    const knownCards = [...document.querySelectorAll<HTMLElement>('section.mt-vaga')];
    if (knownCards.length === 0) {
      emptyMultiSince = 0;
      return { state: 'unknown', occupied: 0, ready: 0 };
    }

    const cardStatuses = knownCards
      .filter((card) => card.classList.contains('usada'))
      .slice(0, 4)
      .map((card) => card.querySelector<HTMLElement>('header.mt-cabeca .mt-onde')?.textContent?.trim() ?? '');
    const occupiedStatuses = cardStatuses.filter((status) => !isEmptyPokeIdleCardStatus(status));
    const occupied = occupiedStatuses.length;
    if (occupied === 0) {
      if (emptyMultiSince === 0) emptyMultiSince = Date.now();
      return {
        state: Date.now() - emptyMultiSince >= EMPTY_MULTI_SETTLE_MS ? 'ready' : 'loading',
        occupied: 0,
        ready: 0,
      };
    }
    emptyMultiSince = 0;
    const ready = occupiedStatuses.reduce((count, status) => {
      return count + Number(isReadyPokeIdleCardStatus(status));
    }, 0);
    return {
      state: ready === occupied ? 'ready' : 'loading',
      occupied,
      ready,
    };
  }

  emptyMultiSince = 0;
  if (pathname !== '/app') return null;
  const trainerLevel = digits(document.getElementById('tr-level')?.textContent);
  const activeCard = document.getElementById('ativo-card');
  const pokemonLevelText = activeCard?.querySelector<HTMLElement>('.ativo-nome .pl-lv')?.textContent ?? '';
  const hasPokemonLevel = /(?:nv|lvl?)\s*\d+/i.test(pokemonLevelText);
  const ready = trainerLevel !== undefined && trainerLevel > 0 && Boolean(activeCard) && hasPokemonLevel;
  return { state: ready ? 'ready' : 'loading', occupied: 1, ready: Number(ready) };
}
