export const OFFICIAL_STREAMS_WS_TAP = `(() => {
  if (window.__midgardOfficialWsHooked || typeof window.WebSocket !== 'function') return;
  window.__midgardOfficialWsHooked = true;
  const OrigWS = window.WebSocket;
  const extract = (node, platform) => {
    const raw = node && Array.isArray(node.oficiais) ? node.oficiais : null;
    if (!raw) return null;
    return raw
      .map((item) => {
        const slug = String(platform === 'twitch' ? (item?.login ?? '') : (item?.slug ?? '')).trim();
        if (!slug) return null;
        return {
          platform,
          slug,
          name: String(item?.nome || slug).trim().slice(0, 64),
          live: Boolean(item?.aoVivo),
          pointsActive: Boolean(item?.ativo),
          viewers: Number.isFinite(Number(item?.espectadores)) ? Number(item.espectadores) : undefined,
        };
      })
      .filter(Boolean);
  };
  const extractBonus = (estado) => {
    if (!estado || typeof estado !== 'object') return null;
    const eu = estado.eu ?? estado;
    const serverNow = Number(estado.agora ?? Date.now());
    const offset = Number.isFinite(serverNow) && serverNow > 1e12 ? Date.now() - serverNow : 0;
    const active = { xp: null, capture: null, shiny: null };
    const mark = (kind, ateRaw) => {
      const ate = Number(ateRaw);
      const localAte = Number.isFinite(ate) && ate > 1e12 ? ate + offset : null;
      if (localAte !== null && localAte > Date.now()) {
        if (active[kind] === null || localAte > active[kind]) active[kind] = localAte;
      }
    };
    const partes = eu?.bonusXp?.partes;
    if (Array.isArray(partes)) {
      for (const p of partes) {
        if (!p || typeof p !== 'object') continue;
        const id = String(p.id || '');
        const ate = Number(p.ate) || 0;
        if (ate > 0 && ate <= (Number.isFinite(serverNow) ? serverNow : Date.now())) continue;
        const kind = /captur/i.test(id) ? 'capture' : /shiny|lure/i.test(id) ? 'shiny' : 'xp';
        if (Number(p.tr) > 1 || Number(p.pk) > 1 || /xp|captur|shiny|lure|twitch|kick/i.test(id)) {
          mark(kind, ate > 0 ? ate : Date.now() - offset + 3600000);
        }
      }
    }
    const boosts = estado?.loja?.boosts ?? eu?.loja?.boosts;
    if (boosts && typeof boosts === 'object') {
      for (const [id, val] of Object.entries(boosts)) {
        const ate = Number(val?.ate ?? val);
        if (!Number.isFinite(ate) || ate <= (Number.isFinite(serverNow) ? serverNow : Date.now())) continue;
        if (/captur/i.test(id)) mark('capture', ate);
        else if (/shiny|lure/i.test(id)) mark('shiny', ate);
        else if (/xp/i.test(id)) mark('xp', ate);
      }
    }
    if (!Array.isArray(partes) || !boosts || typeof boosts !== 'object' || Array.isArray(boosts)) return null;
    return { active, outland: Boolean(eu?.emOutland || eu?.outland) };
  };
  const handleMsg = (data) => {
    if (typeof data !== 'string') return;
    const wantsStreams = data.includes('oficiais') || data.includes('"twitch"') || data.includes('"kick"');
    const wantsBonus = data.includes('bonusXp') || data.includes('"boosts"');
    if (!wantsStreams && !wantsBonus) return;
    try {
      const parsed = JSON.parse(data);
      const eu = parsed?.estado?.eu ?? parsed?.estado ?? parsed?.eu ?? parsed;
      if (wantsStreams) {
        const twitch = extract(eu?.twitch, 'twitch');
        const kick = extract(eu?.kick, 'kick');
        if (twitch || kick) {
          (window.top || window).postMessage({ __midgardOfficialStreams: { twitch, kick } }, window.location.origin);
        }
      }
      if (wantsBonus && parsed?.estado) {
        const bonus = extractBonus(parsed.estado);
        if (bonus) {
          (window.top || window).postMessage({ __midgardGameBonus: bonus }, window.location.origin);
        }
      }
    } catch {}
  };
  window.WebSocket = function (...args) {
    const ws = new OrigWS(...args);
    ws.addEventListener('message', (ev) => handleMsg(ev.data));
    return ws;
  };
  window.WebSocket.prototype = OrigWS.prototype;
  Object.assign(window.WebSocket, OrigWS);
})();`;
