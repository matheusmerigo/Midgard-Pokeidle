import type { SlotGameAccountInfo, SlotOverviewInfo } from '../shared/types';

function digits(raw: string | null | undefined): number | undefined {
  const value = (raw ?? '').replace(/\D/g, '');
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function readRate(doc: Document, label: 'xp treinador' | 'lucro'): string | undefined {
  for (const card of doc.querySelectorAll<HTMLElement>('.eco-kpi')) {
    const text = card.textContent ?? '';
    const normalized = text
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    if (label === 'xp treinador' ? !normalized.includes(label) : !normalized.includes('lucro')) continue;
    for (const child of card.querySelectorAll<HTMLElement>('*')) {
      if (child.children.length !== 0) continue;
      const value = child.textContent?.trim() ?? '';
      if (/\/h\b/i.test(value)) return value.slice(0, 28);
    }
    const match = text.match(/([0-9][0-9.,\s]*(?:mil|mi|bi|k|m|b)?\s*\/h)/i);
    if (match?.[1]) return match[1].trim().slice(0, 28);
  }
  return undefined;
}

function readPercent(doc: Document, selector: string): number | undefined {
  const fill = doc.querySelector<HTMLElement>(selector);
  const width = Number.parseFloat(fill?.style.width ?? '');
  return Number.isFinite(width) ? Math.max(0, Math.min(100, Math.round(width * 10) / 10)) : undefined;
}

const spriteCache = new Map<number, { key: string; data: string }>();

function readGameAccount(doc: Document | null, index: number): SlotGameAccountInfo {
  if (!doc) return { index, loading: true };

  const card = doc.getElementById('ativo-card');
  const nameElement = card?.querySelector<HTMLElement>('.ativo-nome');
  const levelText = nameElement?.querySelector<HTMLElement>('.pl-lv')?.textContent ?? '';
  const nameCopy = nameElement?.cloneNode(true) as HTMLElement | undefined;
  nameCopy?.querySelector('.pl-lv')?.remove();
  const rawName = (nameCopy?.textContent ?? '').trim();
  const pokemonName = rawName ? rawName.slice(0, 48) : undefined;
  const levelMatch = levelText.match(/(?:nv|lvl?)\s*(\d+)/i);
  const pokemonLevel = levelMatch?.[1] ? Number(levelMatch[1]) : undefined;
  let pokemonSprite: string | undefined;

  if (pokemonName && pokemonLevel) {
    const key = JSON.stringify([pokemonName, pokemonLevel]);
    let cached = spriteCache.get(index);
    if (!cached || cached.key !== key || !cached.data) {
      let data = '';
      const canvas = card?.querySelector<HTMLCanvasElement>('canvas');
      if (canvas && canvas.width > 0 && canvas.height > 0) {
        try {
          const result = canvas.toDataURL('image/png');
          if (result.length >= 500 && result.length <= 16_000) data = result;
        } catch {
          // A tainted canvas must not break the rest of the overview data.
        }
      }
      cached = data ? { key, data } : undefined;
      if (cached) spriteCache.set(index, cached);
      else spriteCache.delete(index);
    }
    pokemonSprite = cached?.data;
  } else {
    spriteCache.delete(index);
  }

  const sub = card?.querySelector<HTMLElement>('.ativo-sub');
  const powerMatch = sub?.textContent?.match(/poder\s+([0-9.,]+)/i);
  const pokemonPower = powerMatch?.[1]?.slice(0, 16);
  const typeElements = [...(sub?.querySelectorAll<HTMLElement>('.tipo') ?? [])].slice(0, 4);
  const rangeText = (selector: string) =>
    card?.querySelector<HTMLElement>(selector)?.textContent?.trim().slice(0, 40) || undefined;
  const trainerLevel = digits(doc.getElementById('tr-level')?.textContent);
  const xpBar = doc.getElementById('tr-xp-fill') as HTMLElement | null;
  const xpFromStyle = Number.parseFloat(xpBar?.style.width ?? '');
  const xpFromText = Number.parseFloat(
    (doc.getElementById('tr-xp-txt')?.textContent ?? '').replace(',', '.'),
  );
  const xpValue = Number.isFinite(xpFromStyle) ? xpFromStyle : xpFromText;
  const xpPercent = Number.isFinite(xpValue)
    ? Math.max(0, Math.min(100, Math.round(xpValue * 10) / 10))
    : undefined;

  return {
    index,
    loading: trainerLevel === undefined || Boolean(pokemonName && (!pokemonLevel || !pokemonSprite)),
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
    pokemonHpText: rangeText('.barra.hp span'),
    pokemonHpPercent: readPercent(doc, '#ativo-card .barra.hp .fill'),
    pokemonXpText: rangeText('.barra.xp span'),
    pokemonXpPercent: readPercent(doc, '#ativo-card .barra.xp .fill'),
    trainerLevel,
    xpPercent,
    xpPerHour: readRate(doc, 'xp treinador'),
    goldPerHour: readRate(doc, 'lucro'),
  };
}

function readMultiAccounts(): SlotGameAccountInfo[] {
  const accounts: SlotGameAccountInfo[] = [];
  for (const frame of document.querySelectorAll<HTMLIFrameElement>('iframe')) {
    let url: URL;
    try {
      url = new URL(frame.src, location.href);
    } catch {
      continue;
    }
    if (url.origin !== location.origin || url.pathname.replace(/\/$/, '') !== '/app') continue;

    const parsedIndex = Number(url.searchParams.get('conta'));
    const index =
      Number.isSafeInteger(parsedIndex) && parsedIndex >= 1 && parsedIndex <= 4
        ? parsedIndex
        : accounts.length + 1;
    try {
      accounts.push(readGameAccount(frame.contentDocument, index));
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
  if (!document.getElementById('ativo-card') && !document.getElementById('tr-level')) return null;
  return { isMulti: false, accounts: [readGameAccount(document, 1)] };
}
