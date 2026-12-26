import * as electron from 'electron';
import type { EcoMode } from '../shared/types';

const { ipcRenderer } = electron;
const webFrame = (electron as { webFrame?: Electron.WebFrame }).webFrame;

export interface RebuyTelemetry {
  connected: boolean;
  bagReady: boolean;
  gold: number | null;
  bag: Record<string, number>;
  icons: Record<string, string>;
}

export interface ExecuteRebuyRequest {
  kind: 'pokeball' | 'revive' | 'potion';
  item: string;
  buyQty: number;
  minQty?: number;
  minGold: number;
  prioritizeFirst?: boolean;
}

type BuyOutcome =
  | { handled: false }
  | { handled: true; ok: true; name: string; totalCost: number; queueDelayMs: number }
  | { handled: true; ok: false; name: string; insufficientGold: true }
  | { handled: true; ok: false; message: string };

const CHIP_CONTAINERS = ['#auto-ball-opts', '#auto-revive-opts', '#auto-potion-opts'] as const;
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const cachedDataUrls = new Map<string, string>();
const unconfirmedBaseline = new Map<string, number>();

function parseDigits(raw: string | null | undefined): number | null {
  const digits = (raw ?? '').replace(/\D/g, '');
  if (!digits) return null;
  const n = Number(digits);
  return Number.isFinite(n) ? n : null;
}

function normalizeLabel(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function readChipName(btn: Element): string {
  const title = btn.getAttribute('title');
  if (title) {
    const clean = title.split(/[—–-]/)[0]?.trim();
    if (clean) return clean;
  }
  const clone = btn.cloneNode(true) as Element;
  for (const el of clone.querySelectorAll('.q')) el.remove();
  return clone.textContent?.trim() ?? '';
}

function readImageDataUrl(img: HTMLImageElement | null | undefined): string | undefined {
  if (!img?.complete || !img.naturalWidth || !img.naturalHeight) return undefined;
  const src = img.src;
  if (!src) return undefined;
  if (src.startsWith('data:image/png;base64,') || src.startsWith('data:image/webp;base64,')) {
    return src;
  }
  if (!src.startsWith('blob:')) {
    try {
      const parsed = new URL(src, location.origin);
      if (
        parsed.origin !== location.origin &&
        parsed.hostname !== 'pokeidle.io' &&
        !parsed.hostname.endsWith('.pokeidle.io')
      ) {
        return undefined;
      }
    } catch {
      return undefined;
    }
  }
  const cached = cachedDataUrls.get(src);
  if (cached) return cached;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.drawImage(img, 0, 0);
    const dataUrl = canvas.toDataURL('image/png');
    cachedDataUrls.set(src, dataUrl);
    return dataUrl;
  } catch {
    return undefined;
  }
}

export function readGameTelemetry(includeIcons = true): RebuyTelemetry {
  const goldEl = document.getElementById('tr-gold');
  const gold = goldEl ? parseDigits(goldEl.textContent) : null;
  const bag: Record<string, number> = {};
  const icons: Record<string, string> = {};
  let totalChips = 0;
  let validChips = 0;

  if (includeIcons) {
    const goldImg =
      goldEl?.querySelector('img') ??
      goldEl?.previousElementSibling?.querySelector?.('img') ??
      (goldEl?.previousElementSibling instanceof HTMLImageElement ? goldEl.previousElementSibling : null) ??
      goldEl?.parentElement?.querySelector('img');
    const goldIcon = readImageDataUrl(goldImg as HTMLImageElement | null | undefined);
    if (goldIcon) icons.gold = goldIcon;
  }

  for (const selector of CHIP_CONTAINERS) {
    const host = document.querySelector(selector);
    if (!host) continue;
    for (const btn of host.querySelectorAll('button.auto-chip')) {
      totalChips += 1;
      const name = readChipName(btn);
      const qty = parseDigits(btn.querySelector('.q')?.textContent);
      if (!name || qty === null) continue;
      validChips += 1;
      bag[name] = qty;
      if (includeIcons) {
        const icon = readImageDataUrl(btn.querySelector('img'));
        if (icon) icons[name] = icon;
      }
    }
  }

  const bagReady = totalChips > 0 && validChips === totalChips;
  const connected = Boolean(goldEl) && bagReady;
  return { connected, bagReady, gold, bag, icons };
}

export interface OverviewTelemetry {
  pokemonName?: string;
  pokemonLevel?: number;
  pokemonSprite?: string;
  trainerLevel?: number;
  xpPercent?: number;
  xpPerHour?: string;
  goldPerHour?: string;
}

export function readOverviewTelemetry(): OverviewTelemetry | null {
  let wsOverview: Partial<OverviewTelemetry> | null = null;
  const rawDataset = document.documentElement?.dataset?.midgardOverview;
  if (rawDataset) {
    try {
      wsOverview = JSON.parse(rawDataset) as Partial<OverviewTelemetry>;
    } catch {
      // Ignore malformed dataset JSON.
    }
  }

  const card = document.getElementById('ativo-card');
  const goldEl = document.getElementById('tr-gold');
  if (!card && !goldEl && !wsOverview) return null;

  let pokemonName: string | undefined = wsOverview?.pokemonName;
  let pokemonLevel: number | undefined = wsOverview?.pokemonLevel;
  let pokemonSprite: string | undefined = wsOverview?.pokemonSprite;
  if (card && (!pokemonName || pokemonLevel === undefined || !pokemonSprite)) {
    if (!pokemonName) {
      const rawName = (
        card.querySelector('strong, b, .nome, .name')?.textContent ??
        card.textContent
          ?.split('\n')
          .map((s) => s.trim())
          .find(Boolean) ??
        ''
      ).trim();
      if (rawName && !/nenhum pok[eé]mon/i.test(rawName)) pokemonName = rawName.slice(0, 48);
    }
    if (pokemonLevel === undefined) {
      const lvMatch = (card.textContent ?? '').match(/Nv\s*(\d+)/i);
      if (lvMatch?.[1]) {
        const parsedLv = Number(lvMatch[1]);
        if (Number.isFinite(parsedLv) && parsedLv > 0) pokemonLevel = parsedLv;
      }
    }
    if (!pokemonSprite) {
      const img = card.querySelector<HTMLImageElement>('img');
      pokemonSprite = readImageDataUrl(img);
      if (!pokemonSprite && img?.src) {
        try {
          const parsed = new URL(img.src, location.origin);
          if (
            parsed.origin === location.origin ||
            parsed.hostname === 'pokeidle.io' ||
            parsed.hostname.endsWith('.pokeidle.io')
          ) {
            pokemonSprite = parsed.href;
          }
        } catch {
          // Ignore malformed sprite URL.
        }
      }
      if (!pokemonSprite) {
        const canvas = card.querySelector<HTMLCanvasElement>('canvas');
        if (canvas && canvas.width > 0 && canvas.height > 0) {
          try {
            pokemonSprite = canvas.toDataURL('image/png');
          } catch {
            // Ignore tainted canvas.
          }
        }
      }
    }
  }

  let trainerLevel: number | undefined = wsOverview?.trainerLevel;
  if (trainerLevel === undefined) {
    const lvEl = document.getElementById('tr-lv') ?? document.getElementById('tr-nivel');
    const lvVal = parseDigits(lvEl?.textContent);
    if (lvVal !== null) trainerLevel = lvVal;
  }

  let xpPercent: number | undefined = wsOverview?.xpPercent;
  if (xpPercent === undefined) {
    const xpBar = document.querySelector<HTMLElement>('#tr-xp-fill, .tr-xp-fill, #tr-xp [style*="width"]');
    const widthStr = xpBar?.style?.width;
    if (widthStr?.endsWith('%')) {
      const pct = Number.parseFloat(widthStr);
      if (Number.isFinite(pct) && pct >= 0 && pct <= 100) xpPercent = Math.round(pct);
    }
  }

  let xpPerHour: string | undefined;
  let goldPerHour: string | undefined;
  for (const kpi of document.querySelectorAll<HTMLElement>('.eco-kpi')) {
    const fullText = normalizeLabel(kpi.textContent ?? '');
    if (!fullText.includes('xp treinador') && !fullText.includes('lucro')) continue;
    let rateLine: string | undefined;
    for (const child of kpi.querySelectorAll<HTMLElement>('*')) {
      const txt = (child.textContent ?? '').trim();
      if (/\/h\b/i.test(txt) && child.children.length === 0) {
        rateLine = txt;
        break;
      }
    }
    if (!rateLine) {
      const match = (kpi.textContent ?? '').match(/([0-9][0-9.,\s]*(?:mil|mi|bi|k|m|b)?\s*\/h)/i);
      if (match?.[1]) rateLine = match[1].trim();
    }
    if (!rateLine) continue;
    if (fullText.includes('xp treinador')) xpPerHour = rateLine.slice(0, 28);
    else if (fullText.includes('lucro')) goldPerHour = rateLine.slice(0, 28);
  }
  if (!xpPerHour) {
    const ultraXp = document
      .querySelector<HTMLElement>('#ultra [data-u="xpTreinador"] small')
      ?.textContent?.trim();
    if (ultraXp && /\/h\b/i.test(ultraXp)) xpPerHour = ultraXp.slice(0, 28);
  }
  if (!goldPerHour) {
    const ultraGold = document
      .querySelector<HTMLElement>('#ultra [data-u="gold"] small')
      ?.textContent?.trim();
    if (ultraGold && /\/h\b/i.test(ultraGold)) goldPerHour = ultraGold.slice(0, 28);
  }

  return { pokemonName, pokemonLevel, pokemonSprite, trainerLevel, xpPercent, xpPerHour, goldPerHour };
}

function findButtonByText(root: ParentNode, selector: string, pattern: RegExp): HTMLButtonElement | null {
  for (const btn of root.querySelectorAll<HTMLButtonElement>(selector)) {
    if (pattern.test(normalizeLabel(btn.textContent ?? ''))) return btn;
  }
  return null;
}

function setNativeInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (setter) setter.call(input, value);
  else input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function scanMarketCards(modal: Element): Array<{
  name: string;
  price: number;
  input: HTMLInputElement;
  buyBtn: HTMLButtonElement;
}> {
  const cards: Array<{
    name: string;
    price: number;
    input: HTMLInputElement;
    buyBtn: HTMLButtonElement;
  }> = [];

  const structured = modal.querySelectorAll('.mk-card[data-chave]');
  if (structured.length > 0) {
    for (const card of structured) {
      const buyBtn =
        card.querySelector<HTMLButtonElement>('button.mk-acao.mk-pal-comprar') ??
        findButtonByText(card, 'button', /comprar/);
      const input = card.querySelector<HTMLInputElement>('.mk-qtd input[type="number"]');
      const nameEl = card.querySelector('.mk-nome');
      const name = (
        nameEl?.getAttribute?.('title') ??
        nameEl?.textContent ??
        card.querySelector('h3, h4, strong, b, .name, .title')?.textContent ??
        ''
      ).trim();
      const priceText =
        card.querySelector('.mk-pal-preco .mk-moeda')?.textContent ??
        buyBtn?.querySelector('.mk-moeda')?.textContent ??
        buyBtn?.textContent ??
        '';
      const price = parseDigits(priceText) ?? 0;
      if (buyBtn && input && name && price > 0) {
        cards.push({ name, price, input, buyBtn });
      }
    }
    return cards;
  }

  for (const buyBtn of modal.querySelectorAll('button')) {
    if (!normalizeLabel(buyBtn.textContent ?? '').includes('comprar')) continue;
    const card = buyBtn.closest('div, li, article') ?? buyBtn.parentElement;
    const input = card?.querySelector<HTMLInputElement>('input[type="number"], input');
    if (!card || !input) continue;

    const fullText = card.textContent ?? '';
    const titleEl = card.querySelector('h3, h4, strong, b, .name, .title');
    const name = (titleEl?.textContent ?? fullText.split('\n')[0] ?? '').trim();
    const priceMatch =
      fullText.match(/(\d[\d.]*)\s*(?:ouro|gold|g\b)/i) ?? (buyBtn.textContent ?? '').match(/(\d[\d.]*)/);
    const price = parseDigits(priceMatch?.[1]) ?? 0;
    if (name && price > 0) cards.push({ name, price, input, buyBtn });
  }
  return cards;
}

async function ensurePotionFirstInQueue(potionName: string): Promise<void> {
  const host = document.querySelector('#auto-potion-opts');
  if (!host) return;
  const targetNorm = normalizeLabel(potionName);
  const chips = [...host.querySelectorAll<HTMLButtonElement>('button.auto-chip')];
  const activeBefore = chips.filter((c) => c.classList.contains('on'));
  const targetChip = chips.find((c) => normalizeLabel(readChipName(c)) === targetNorm);
  if (!targetChip || activeBefore[0] === targetChip) return;

  // Uncheck currently active chips so clicking targetChip first makes it index 0 in potionIds.
  for (const c of activeBefore) c.click();
  await wait(40);
  targetChip.click();
  for (const c of activeBefore) {
    if (c !== targetChip) c.click();
  }
}

function closeMarket(modal: Element | null): void {
  if (!modal) return;
  const closeBtn =
    modal.querySelector<HTMLElement>('#modal-fechar') ??
    modal.querySelector<HTMLElement>('button.close') ??
    findButtonByText(modal, 'button', /^(x|fechar|close)$/);
  if (closeBtn) {
    closeBtn.click();
    return;
  }
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
}

const WS_HOOK_SOURCE = `(() => {
  if (window.__midgardRebuyHooked) return;
  window.__midgardRebuyHooked = true;
  const catalog = (window.__midgardCatalog = window.__midgardCatalog || {});
  const norm = (window.__midgardNorm = (s) =>
    String(s || '').normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().trim());
  const indexEntry = (kind, name, id, price) => {
    const key = norm(name);
    if (key && id != null) catalog[key] = { kind, id, price: Number(price) || 0, name: String(name) };
  };
  let lastOverviewJson = '';
  let lastEu = null;
  let mesclar = null;
  let pendingEstados = [];
  const spriteCache = new Map();
  let outfitsPromise = null;
  let lookFallbackPromise = null;
  import('/shared/estado-delta.mjs')
    .then((mod) => {
      if (mod && typeof mod.criarMescladorDeEstado === 'function') {
        mesclar = mod.criarMescladorDeEstado();
        for (const pending of pendingEstados) {
          lastEu = mesclar(pending);
        }
        pendingEstados = [];
        if (lastEu) publishOverview(lastEu);
      }
    })
    .catch(() => {
      pendingEstados = [];
    });

  const getOutfits = () => {
    if (!outfitsPromise) {
      outfitsPromise = fetch('/assets/asset-packs/outfits-index.json')
        .then((r) => r.json())
        .then((j) => (j && j.outfits) || {})
        .catch(() => ({}));
    }
    return outfitsPromise;
  };
  const getLookMap = () => {
    if (!lookFallbackPromise) {
      lookFallbackPromise = Promise.all(
        ['creatures', 'creatures-novos', 'creatures-outland-novos', 'creatures-formas'].map((n) =>
          fetch('/assets/' + n + '.json')
            .then((r) => r.json())
            .catch(() => null),
        ),
      ).then((lists) => {
        const map = new Map();
        for (const data of lists) {
          for (const c of (data && data.creatures) || []) {
            if (c && c.pokeId != null && c.looktype) map.set(Number(c.pokeId), Number(c.looktype));
          }
        }
        return map;
      });
    }
    return lookFallbackPromise;
  };
  const resolveSprite = async (speciesId, shiny) => {
    const key = speciesId + '_' + (shiny ? 1 : 0);
    if (spriteCache.has(key)) return spriteCache.get(key);
    spriteCache.set(key, '');
    try {
      const outfits = await getOutfits();
      let normal = 60000 + Number(speciesId);
      if (!outfits[normal]) {
        const looks = await getLookMap();
        normal = looks.get(Number(speciesId)) || 0;
      }
      if (!normal || !outfits[normal]) return '';
      let look = normal;
      if (shiny && normal >= 60000) {
        const shinyLook = [normal + 10000, normal + 30000, normal + 5000].find(
          (l) => outfits[l] && /shiny/i.test(outfits[l].name || ''),
        );
        if (shinyLook) look = shinyLook;
      }
      const entry = outfits[look];
      if (!entry || !entry.manifest) return '';
      const pack = (p) => String(p).replace(/^\\/assets-packs/, '/assets/asset-packs');
      const man = await fetch(pack(entry.manifest)).then((r) => r.json());
      const pages = Object.values((man && man.categories) || {})[0]?.pages;
      if (!pages) return '';
      const quadros = {};
      for (const [nome, a] of Object.entries((man && man.assets) || {})) {
        const p = nome.split('/').pop().replace('.png', '');
        if (p.endsWith('_template') || !a || !a.frames || !a.frames[0]) continue;
        const n = p.split('_').map(Number);
        (quadros[n[3]] = quadros[n[3]] || [])[n[0] - 1] = a.frames[0];
      }
      const q = ((quadros[3] || Object.values(quadros)[0]) || []).find(Boolean);
      if (!q || !pages[q.page || 0]) return '';
      const blob = await fetch(pack(pages[q.page || 0].image)).then((r) => r.blob());
      const bmp = await createImageBitmap(blob);
      const c = document.createElement('canvas');
      c.width = q.w;
      c.height = q.h;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) return '';
      ctx.drawImage(bmp, q.x, q.y, q.w, q.h, 0, 0, q.w, q.h);
      bmp.close();
      const dataUrl = c.toDataURL('image/webp', 0.92);
      if (dataUrl && dataUrl.length <= 32000) {
        spriteCache.set(key, dataUrl);
        return dataUrl;
      }
    } catch {}
    return '';
  };

  const publishOverview = (eu) => {
    if (!eu || typeof eu !== 'object' || !document.documentElement) return;
    const pk = Array.isArray(eu.pokemons) ? eu.pokemons.find((p) => p && p.id === eu.activeId) : null;
    const pokemonName = pk ? String(pk.apelido || pk.nome || pk.name || '').trim().slice(0, 48) || undefined : undefined;
    const rawPkLv = pk ? (pk.level ?? pk.nivel ?? pk.lvl) : undefined;
    const pokemonLevel = typeof rawPkLv === 'number' && Number.isFinite(rawPkLv) && rawPkLv > 0 ? Math.round(rawPkLv) : undefined;
    const speciesId = pk && pk.speciesId != null ? Number(pk.speciesId) : null;
    const shiny = Boolean(pk && pk.shiny);
    let pokemonSprite;
    if (speciesId != null) {
      const cacheKey = speciesId + '_' + (shiny ? 1 : 0);
      const cached = spriteCache.get(cacheKey);
      if (cached) {
        pokemonSprite = cached;
      } else if (document.documentElement.dataset.midgardOverviewActive === '1' && !spriteCache.has(cacheKey)) {
        void resolveSprite(speciesId, shiny).then((url) => {
          if (url && lastEu) publishOverview(lastEu);
        });
      }
    }
    const rawLv = eu.level ?? eu.nivel ?? eu.lvl;
    const trainerLevel = typeof rawLv === 'number' && Number.isFinite(rawLv) ? rawLv : undefined;
    let xpPercent;
    if (typeof eu.xpProximo === 'number' && typeof eu.xpNivel === 'number' && eu.xpProximo > eu.xpNivel) {
      const xp = typeof eu.xp === 'number' ? eu.xp : eu.xpNivel;
      xpPercent = Math.round(Math.max(0, Math.min(100, ((xp - eu.xpNivel) / (eu.xpProximo - eu.xpNivel)) * 100)));
    }
    const payload = JSON.stringify({ pokemonName, pokemonLevel, pokemonSprite, trainerLevel, xpPercent });
    if (payload !== lastOverviewJson) {
      lastOverviewJson = payload;
      document.documentElement.dataset.midgardOverview = payload;
    }
  };
  document.addEventListener('midgard:refreshOverview', () => {
    if (lastEu) publishOverview(lastEu);
  });

  const updateOverviewFromMessage = (m) => {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'welcome' || m.t === 'estado') {
      if (document.documentElement && document.documentElement.dataset.midgardWsConnected !== '1') {
        document.documentElement.dataset.midgardWsConnected = '1';
        document.dispatchEvent(new CustomEvent('midgard:gameWsReady'));
      }
      const rawEstado = m.estado && typeof m.estado === 'object' ? m.estado : m;
      if (!mesclar && pendingEstados.length < 20) pendingEstados.push(rawEstado);
      const merged = mesclar ? mesclar(rawEstado) : (lastEu && m.t === 'estado' ? Object.assign({}, lastEu, rawEstado) : rawEstado);
      if (merged && typeof merged === 'object') {
        lastEu = merged;
        publishOverview(merged);
      }
    } else if (Array.isArray(m.pokemons) && m.activeId !== undefined) {
      lastEu = m;
      publishOverview(m);
    }
  };
  const inspectPayload = (raw) => {
    if (typeof raw !== 'string' || raw[0] !== '{') return;
    try {
      const m = JSON.parse(raw);
      updateOverviewFromMessage(m);
      if (Array.isArray(m.catalogoBolas)) {
        for (const b of m.catalogoBolas) {
          if (b && b.compravel !== false) indexEntry('ball', b.nome || b.name, b.id, b.priceGold);
        }
      }
      const list = Array.isArray(m.itensNossos) ? m.itensNossos : Array.isArray(m.items) ? m.items : null;
      if (list) {
        for (const it of list) {
          if (it && (it.category === 'heal' || it.category === 'revive')) {
            indexEntry('item', it.name || it.nome, it.id, it.npcPrice);
          }
        }
      }
    } catch {}
  };
  const OrigWS = window.WebSocket;
  window.WebSocket = function(url, protocols) {
    const ws = protocols !== undefined ? new OrigWS(url, protocols) : new OrigWS(url);
    try {
      if (String(url).includes('pokeidle.io')) {
        window.__midgardWs = ws;
        ws.addEventListener('message', (ev) => inspectPayload(ev.data));
      }
    } catch {}
    return ws;
  };
  window.WebSocket.prototype = OrigWS.prototype;
  Object.assign(window.WebSocket, OrigWS);
  const origSend = OrigWS.prototype.send;
  OrigWS.prototype.send = function(data) {
    try {
      if (this.url && String(this.url).includes('pokeidle.io') && this.readyState === 1) {
        window.__midgardWs = this;
      }
    } catch {}
    return origSend.call(this, data);
  };
})();`;

export function installRemoteMarketHook(): void {
  if (!webFrame) return;
  void webFrame.executeJavaScript(WS_HOOK_SOURCE).catch(() => {});
}

async function tryRemoteBuy(req: ExecuteRebuyRequest, gold: number): Promise<BuyOutcome> {
  if (!webFrame) return { handled: false };
  const target = normalizeLabel(req.item);
  const qty = Math.max(1, Math.round(req.buyQty));
  const script = `(async () => {
    const ws = window.__midgardWs;
    if (!ws || ws.readyState !== 1) return { handled: false };
    const catalog = (window.__midgardCatalog = window.__midgardCatalog || {});
    const norm = window.__midgardNorm || ((s) =>
      String(s || '').normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().trim());
    if (!catalog[${JSON.stringify(target)}] && ${JSON.stringify(req.kind !== 'pokeball')}) {
      try {
        const res = await fetch('/assets/items.json');
        const data = await res.json();
        for (const it of data?.items || []) {
          if (it && (it.category === 'heal' || it.category === 'revive') && Number(it.npcPrice) > 0) {
            const key = norm(it.name || it.nome);
            if (key) catalog[key] = { kind: 'item', id: it.id, price: Number(it.npcPrice) || 0, name: String(it.name || it.nome) };
          }
        }
      } catch {}
    }
    const entry = catalog[${JSON.stringify(target)}];
    if (!entry) return { handled: false };
    const unitPrice = Number(entry.price) || 0;
    if (unitPrice <= 0) {
      return { handled: true, ok: false, message: 'Preço indisponível para ' + entry.name };
    }
    const totalCost = unitPrice * ${qty};
    if (${gold} - totalCost < ${req.minGold}) {
      return { handled: true, ok: false, insufficientGold: true, name: entry.name };
    }

    return await new Promise((resolve) => {
      let settled = false;
      const done = (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ws.removeEventListener('message', onMsg);
        resolve(res);
      };
      const onMsg = (ev) => {
        if (typeof ev.data !== 'string' || ev.data[0] !== '{') return;
        try {
          const m = JSON.parse(ev.data);
          if (m.t === 'erro') {
            done({ handled: true, ok: false, message: String(m.msg || m.chave || 'Erro do servidor') });
            return;
          }
          if (m.t === 'estado') {
            done({ handled: true, ok: true, name: entry.name, totalCost, queueDelayMs: 120 });
          }
        } catch {}
      };
      const timer = setTimeout(() => {
        done({ handled: true, ok: false, message: 'Sem confirmação do servidor para ' + entry.name });
      }, 4000);
      ws.addEventListener('message', onMsg);
      ws.send(JSON.stringify({ t: 'shop.buy', kind: entry.kind, id: entry.id, qty: ${qty} }));
    });
  })()`;
  try {
    const result = (await webFrame.executeJavaScript(script)) as BuyOutcome | null;
    return result && typeof result === 'object' ? result : { handled: false };
  } catch {
    return { handled: false };
  }
}

async function tryDomBuy(
  req: ExecuteRebuyRequest,
  gold: number,
  isActive: () => boolean,
): Promise<BuyOutcome> {
  let modal: Element | null = null;
  try {
    if (!isActive() || isHumanChallengeVisible()) {
      return { handled: true, ok: false, message: 'Recompra cancelada' };
    }
    const marketBtn =
      document.querySelector<HTMLElement>('button[data-modal="market"]') ??
      document.querySelector<HTMLElement>('[data-modal="market"]') ??
      findButtonByText(document, 'button', /^market$/);
    if (!marketBtn) return { handled: true, ok: false, message: 'Botão Market não encontrado' };
    marketBtn.click();
    await wait(90);
    if (!isActive()) return { handled: true, ok: false, message: 'Recompra cancelada' };

    modal =
      document.querySelector('#modal:not(.hidden)') ??
      document.querySelector('[data-modal-box="market"], .modal.open, [role="dialog"]') ??
      document.querySelector('#modal');
    if (!modal) return { handled: true, ok: false, message: 'Modal do Market não abriu' };

    const buyTab =
      modal.querySelectorAll<HTMLButtonElement>('button.cmp-op')[0] ??
      findButtonByText(modal, 'button', /^comprar$/);
    if (buyTab && !buyTab.classList.contains('on')) {
      buyTab.click();
      await wait(50);
    }

    const catPattern = req.kind === 'pokeball' ? /pokebola/ : req.kind === 'revive' ? /revive/ : /poc/;
    const catTab =
      findButtonByText(modal, 'button.mk-cat', catPattern) ?? findButtonByText(modal, 'button', catPattern);
    if (catTab && !catTab.classList.contains('on')) {
      catTab.click();
      await wait(70);
    }
    if (!isActive()) return { handled: true, ok: false, message: 'Recompra cancelada' };

    const cards = scanMarketCards(modal);
    const picked = cards.find((c) => normalizeLabel(c.name) === normalizeLabel(req.item));
    if (!picked) {
      return { handled: true, ok: false, message: `Item "${req.item}" não encontrado no Market` };
    }

    const totalCost = picked.price * req.buyQty;
    if (gold - totalCost < req.minGold) {
      return { handled: true, ok: false, insufficientGold: true, name: picked.name };
    }

    const prevQty = readGameTelemetry(false).bag[req.item] ?? 0;
    setNativeInputValue(picked.input, String(req.buyQty));
    if (!isActive()) return { handled: true, ok: false, message: 'Recompra cancelada' };

    // Verify dynamic button price matches expected totalCost before clicking.
    const liveBtnPrice = parseDigits(picked.buyBtn.querySelector('.mk-moeda')?.textContent);
    if (liveBtnPrice !== null && liveBtnPrice > 0 && liveBtnPrice !== totalCost) {
      return { handled: true, ok: false, message: `Preço divergente para ${picked.name}` };
    }

    picked.buyBtn.click();
    await wait(250);
    const afterQty = readGameTelemetry(false).bag[req.item] ?? prevQty;
    if (afterQty <= prevQty) {
      unconfirmedBaseline.set(req.item, prevQty);
      return { handled: true, ok: false, message: `Compra de ${picked.name} não confirmada` };
    }
    unconfirmedBaseline.delete(req.item);
    return { handled: true, ok: true, name: picked.name, totalCost, queueDelayMs: 0 };
  } finally {
    closeMarket(modal);
  }
}

function isHumanChallengeVisible(): boolean {
  const el = document.querySelector<HTMLElement>('#desafio-humano');
  if (!el) return false;
  if (el.classList?.contains('hidden')) return false;
  if (el.style?.display === 'none' || el.getAttribute?.('aria-hidden') === 'true') return false;
  if (typeof getComputedStyle === 'function') {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
  }
  return true;
}

function reportRebuy(ok: boolean, message: string): void {
  ipcRenderer.send('midgard:rebuyResult', { ok, message });
}

let rebuyRunning = false;
let gameEcoDesired: EcoMode | null = null;
let gameEcoPromise: Promise<void> | null = null;
let lastAppliedGameEcoMode: EcoMode | null = null;

export function setGameEcoMode(mode: EcoMode): Promise<void> {
  gameEcoDesired = mode;
  if (gameEcoPromise) return gameEcoPromise;
  gameEcoPromise = (async () => {
    while (gameEcoDesired !== null) {
      const target = gameEcoDesired;
      gameEcoDesired = null;
      await applyGameEcoModeOnce(target);
    }
  })().finally(() => {
    gameEcoPromise = null;
  });
  return gameEcoPromise;
}

function isSwitchChecked(el: HTMLElement): boolean {
  return el.getAttribute('aria-checked') === 'true';
}

async function applyGameEcoModeOnce(mode: EcoMode): Promise<void> {
  if (isHumanChallengeVisible()) return;

  const isUltraScreen = () => document.documentElement.classList.contains('modo-ultra');
  const isEcoScreen = () => document.documentElement.classList.contains('modo-economia');
  const alreadyMatchesScreen =
    mode === 'ultra'
      ? isUltraScreen()
      : mode === 'eco'
        ? isEcoScreen() && !isUltraScreen()
        : !isEcoScreen() && !isUltraScreen();
  if (lastAppliedGameEcoMode === mode && alreadyMatchesScreen) return;

  const wantOptimized = mode === 'eco' || mode === 'ultra';
  const wantEconomy = mode === 'eco';
  const wantUltra = mode === 'ultra';

  if (!wantUltra && isUltraScreen()) {
    const exitBtn = document.getElementById('ultra-sair');
    if (exitBtn instanceof HTMLElement) {
      exitBtn.click();
      for (let i = 0; i < 20 && isUltraScreen(); i++) await wait(80);
    }
  }

  const isVisibleEl = (el: Element | null): el is HTMLElement =>
    el instanceof HTMLElement && el.offsetParent !== null;
  const cfgBtn = document.getElementById('btn-config');
  if (!(cfgBtn instanceof HTMLElement)) return;

  const hideStyle = document.createElement('style');
  hideStyle.id = 'midgard-hide-modal';
  hideStyle.textContent =
    '#modal,.modal{opacity:0!important;pointer-events:none!important;animation:none!important;transition:none!important}';
  (document.head ?? document.documentElement)?.appendChild(hideStyle);

  const openPerfTab = async (): Promise<{
    opt: HTMLElement;
    eco: HTMLElement;
    ultra: HTMLElement;
  } | null> => {
    if (!isVisibleEl(document.getElementById('cfg-ultra'))) {
      cfgBtn.click();
    }
    for (let i = 0; i < 30; i++) {
      const opt = document.getElementById('cfg-otimizado');
      const eco = document.getElementById('cfg-economia');
      const ultra = document.getElementById('cfg-ultra');
      if (isVisibleEl(opt) && isVisibleEl(eco) && isVisibleEl(ultra)) {
        return { opt, eco, ultra };
      }
      const perfTab = [...document.querySelectorAll('button, [role="tab"], [data-aba]')].find(
        (b) => isVisibleEl(b) && /desempenho/i.test(b.textContent ?? ''),
      );
      if (perfTab instanceof HTMLElement) {
        perfTab.click();
        const opt2 = document.getElementById('cfg-otimizado');
        const eco2 = document.getElementById('cfg-economia');
        const ultra2 = document.getElementById('cfg-ultra');
        if (isVisibleEl(opt2) && isVisibleEl(eco2) && isVisibleEl(ultra2)) {
          return { opt: opt2, eco: eco2, ultra: ultra2 };
        }
      }
      await wait(25);
    }
    return null;
  };

  try {
    const switches = await openPerfTab();
    if (!switches) return;

    // 1. Toggle Optimized first (does not close modal).
    if (isSwitchChecked(switches.opt) !== wantOptimized) {
      switches.opt.click();
    }

    // 2. Turn OFF any unwanted modes before turning ON (turning ON auto-closes modal).
    if (!wantEconomy && isSwitchChecked(switches.eco)) {
      switches.eco.click();
    }
    if (!wantUltra && isSwitchChecked(switches.ultra)) {
      switches.ultra.click();
    }

    // 3. Turn ON the target economy/ultra mode last.
    if (wantEconomy && !isSwitchChecked(switches.eco)) {
      if (!isVisibleEl(switches.eco)) {
        const reopened = await openPerfTab();
        if (reopened && !isSwitchChecked(reopened.eco)) reopened.eco.click();
      } else {
        switches.eco.click();
      }
    }
    if (wantUltra && !isSwitchChecked(switches.ultra)) {
      if (!isVisibleEl(switches.ultra)) {
        const reopened = await openPerfTab();
        if (reopened && !isSwitchChecked(reopened.ultra)) reopened.ultra.click();
      } else {
        switches.ultra.click();
      }
    }

    await wait(80);
    const activeModal = document.getElementById('modal');
    if (
      activeModal &&
      !activeModal.classList.contains('hidden') &&
      getComputedStyle(activeModal).display !== 'none'
    ) {
      closeMarket(activeModal);
    }
    lastAppliedGameEcoMode = mode;
    ipcRenderer.send('midgard:gameEcoSynced');
  } finally {
    hideStyle.remove();
  }
}

export async function executeRebuyAction(
  req: ExecuteRebuyRequest,
  isActive: () => boolean = () => true,
): Promise<boolean> {
  if (rebuyRunning || !isActive()) return false;
  rebuyRunning = true;
  try {
    if (isHumanChallengeVisible()) {
      reportRebuy(false, 'Desafio humano ativo');
      return true;
    }
    const telemetry = readGameTelemetry(false);
    if (!telemetry.connected || telemetry.gold === null) {
      reportRebuy(false, 'Jogo não conectado');
      return true;
    }
    const currentQty = telemetry.bag[req.item] ?? 0;
    if (typeof req.minQty === 'number' && currentQty >= req.minQty) {
      unconfirmedBaseline.delete(req.item);
      return true;
    }
    const prevUnconfirmed = unconfirmedBaseline.get(req.item);
    if (prevUnconfirmed !== undefined) {
      if (currentQty <= prevUnconfirmed) {
        reportRebuy(false, `Compra anterior de ${req.item} ainda aguarda confirmação`);
        return true;
      }
      unconfirmedBaseline.delete(req.item);
    }

    let outcome: BuyOutcome = webFrame ? await tryRemoteBuy(req, telemetry.gold) : { handled: false };
    if (!outcome.handled) {
      outcome = await tryDomBuy(req, telemetry.gold, isActive);
    }
    if (!outcome.handled) {
      reportRebuy(false, 'Falha ao executar recompra');
      return true;
    }
    if (!outcome.ok) {
      const msg =
        'insufficientGold' in outcome
          ? `Ouro insuficiente para ${req.buyQty}× ${outcome.name} (reserva ${req.minGold.toLocaleString('pt-BR')})`
          : outcome.message;
      reportRebuy(false, msg);
      return true;
    }

    if (req.kind === 'potion' && req.prioritizeFirst) {
      if (outcome.queueDelayMs > 0) await wait(outcome.queueDelayMs);
      await ensurePotionFirstInQueue(outcome.name);
    }
    const costText = outcome.totalCost > 0 ? ` (-${outcome.totalCost.toLocaleString('pt-BR')} ouro)` : '';
    reportRebuy(true, `Comprou ${req.buyQty}× ${outcome.name}${costText}`);
    return true;
  } catch {
    reportRebuy(false, 'Falha ao executar recompra');
    return true;
  } finally {
    rebuyRunning = false;
  }
}
