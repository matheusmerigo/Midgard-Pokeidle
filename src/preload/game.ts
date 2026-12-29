import { ipcRenderer, webFrame } from 'electron';
import { OFFICIAL_STREAMS_WS_TAP } from '../shared/gameStreamTap';
import { isSameOverview } from '../shared/overview';
import { readGameReadiness, readOverviewTelemetry } from './gameOverview';

let lastPing = 0;
const isTopFrame = window === window.top;
const globalFlag = globalThis as { __midgardGamePreloadInit?: boolean };
const shouldInit = !globalFlag.__midgardGamePreloadInit;
if (shouldInit) globalFlag.__midgardGamePreloadInit = true;

// Keep the page's loading color out of view until its assets finish loading.
if (
  shouldInit &&
  isTopFrame &&
  (location.hostname === 'pokeidle.io' || location.hostname.endsWith('.pokeidle.io'))
) {
  if (document.readyState !== 'complete') {
    const cover = document.createElement('div');
    cover.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#0A0A0A;pointer-events:auto';
    let observer: MutationObserver | null = null;
    if (document.documentElement) {
      document.documentElement.appendChild(cover);
    } else {
      observer = new MutationObserver(() => {
        if (!document.documentElement) return;
        observer?.disconnect();
        document.documentElement.appendChild(cover);
      });
      observer.observe(document, { childList: true });
    }

    const removeCover = () => {
      clearTimeout(timeout);
      observer?.disconnect();
      cover.remove();
    };
    const timeout = setTimeout(removeCover, 20_000);
    window.addEventListener('load', removeCover, { once: true });
  }

  let gameReadySent = false;

  const isGameReady = () => {
    const hudReady = Boolean(document.getElementById('btn-config') || document.getElementById('tr-gold'));
    if (!hudReady) return false;
    return (
      document.documentElement?.dataset?.midgardWsConnected === '1' ||
      Boolean(document.getElementById('tr-gold'))
    );
  };

  let readyObserver: MutationObserver | null = null;
  let readyTimer: ReturnType<typeof setTimeout> | null = null;
  const checkGameReady = () => {
    if (gameReadySent || !isGameReady()) return;
    gameReadySent = true;
    readyObserver?.disconnect();
    readyObserver = null;
    if (readyTimer) {
      clearTimeout(readyTimer);
      readyTimer = null;
    }
    ipcRenderer.send('midgard:gameReady');
  };

  document.addEventListener?.('midgard:gameWsReady', checkGameReady);
  window.addEventListener?.('load', checkGameReady, { once: true });
  const startReadyObserver = () => {
    if (
      gameReadySent ||
      readyObserver ||
      !document.documentElement ||
      typeof MutationObserver !== 'function'
    ) {
      return;
    }
    readyObserver = new MutationObserver(checkGameReady);
    readyObserver.observe(document.documentElement, { childList: true, subtree: true });
    readyTimer = setTimeout(() => {
      readyObserver?.disconnect();
      readyObserver = null;
      readyTimer = null;
    }, 30_000);
  };
  if (document.documentElement) startReadyObserver();
  else window.addEventListener?.('DOMContentLoaded', startReadyObserver, { once: true });

  let overviewTimer: ReturnType<typeof setInterval> | null = null;
  let lastOverviewPayload: ReturnType<typeof readOverviewTelemetry> = null;
  const sendOverview = () => {
    const payload = readOverviewTelemetry();
    if (!payload) return;
    if (lastOverviewPayload && isSameOverview(lastOverviewPayload, payload)) return;
    lastOverviewPayload = payload;
    ipcRenderer.send('midgard:overviewTelemetry', payload);
  };
  ipcRenderer.on('midgard:overviewActive', (_event, active: boolean) => {
    if (active) {
      if (!overviewTimer) overviewTimer = setInterval(sendOverview, 5000);
      sendOverview();
      return;
    }
    if (overviewTimer) clearInterval(overviewTimer);
    overviewTimer = null;
    lastOverviewPayload = null;
  });

  let readinessTimer: ReturnType<typeof setInterval> | null = null;
  let readinessObserver: MutationObserver | null = null;
  let readinessDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let readinessObservedTargets: Node[] = [];
  let lastReadinessPayload = '';
  let lastReadinessSentAt = 0;
  const publishGameReadiness = (readiness: NonNullable<ReturnType<typeof readGameReadiness>>) => {
    const serialized = JSON.stringify(readiness);
    const now = Date.now();
    if (serialized === lastReadinessPayload && now - lastReadinessSentAt < 2_000) return;
    lastReadinessPayload = serialized;
    lastReadinessSentAt = now;
    ipcRenderer.send('midgard:gameReadiness', readiness);
  };
  const readinessTargets = (): Node[] => {
    const pathname = location.pathname.replace(/\/$/, '');
    const selectors =
      pathname === '/multi'
        ? ['section.mt-vaga', 'section.mt-vaga header.mt-cabeca .mt-onde']
        : pathname === '/app'
          ? ['#tr-level', '#ativo-card .ativo-nome .pl-lv']
          : [];
    const targets = new Set<Node>();
    for (const selector of selectors) {
      for (const element of document.querySelectorAll(selector)) {
        targets.add(element);
        if (element.parentNode) targets.add(element.parentNode);
      }
    }
    return [...targets];
  };
  const bindReadinessObserver = () => {
    if (typeof MutationObserver !== 'function') return;
    const targets = readinessTargets();
    if (
      targets.length === readinessObservedTargets.length &&
      targets.every((target, index) => target === readinessObservedTargets[index])
    ) {
      return;
    }
    readinessObserver?.disconnect();
    readinessObservedTargets = targets;
    readinessObserver = new MutationObserver(() => {
      if (readinessDebounceTimer) clearTimeout(readinessDebounceTimer);
      readinessDebounceTimer = setTimeout(() => {
        readinessDebounceTimer = null;
        bindReadinessObserver();
        const readiness = readGameReadiness();
        if (readiness) publishGameReadiness(readiness);
      }, 200);
    });
    const optionsByTarget = new Map<Node, MutationObserverInit>();
    for (const target of targets) {
      const options = optionsByTarget.get(target) ?? { childList: true };
      if (target instanceof Element && target.matches('section.mt-vaga')) {
        options.attributes = true;
        options.attributeFilter = ['class'];
      }
      if (
        target instanceof Element &&
        target.matches('header.mt-cabeca .mt-onde, #tr-level, #ativo-card .ativo-nome .pl-lv')
      ) {
        options.characterData = true;
        options.subtree = true;
      }
      optionsByTarget.set(target, options);
    }
    for (const [target, options] of optionsByTarget) readinessObserver.observe(target, options);
  };
  const readAndPublishGameReadiness = () => {
    const readiness = readGameReadiness();
    if (!readiness) return;
    publishGameReadiness(readiness);
  };
  ipcRenderer.on('midgard:ecoReadinessActive', (_event, active: boolean) => {
    if (active) {
      bindReadinessObserver();
      if (!readinessTimer) {
        readinessTimer = setInterval(() => {
          bindReadinessObserver();
          readAndPublishGameReadiness();
        }, 2_000);
      }
      readAndPublishGameReadiness();
      return;
    }
    if (readinessTimer) clearInterval(readinessTimer);
    readinessTimer = null;
    readinessObserver?.disconnect();
    readinessObserver = null;
    readinessObservedTargets = [];
    if (readinessDebounceTimer) clearTimeout(readinessDebounceTimer);
    readinessDebounceTimer = null;
    lastReadinessPayload = '';
    lastReadinessSentAt = 0;
  });
}

if (shouldInit && (location.hostname === 'pokeidle.io' || location.hostname.endsWith('.pokeidle.io'))) {
  let lastOfficialStreamsPayload = '';
  const lastBonuses = new WeakMap<Window, { payload: string; sentAt: number }>();
  window.addEventListener('message', (event) => {
    if (event.origin !== window.location.origin) return;
    const msg = event.data as { __midgardOfficialStreams?: unknown; __midgardGameBonus?: unknown } | null;
    if (!msg || typeof msg !== 'object') return;
    if (msg.__midgardOfficialStreams && typeof msg.__midgardOfficialStreams === 'object') {
      const serialized = JSON.stringify(msg.__midgardOfficialStreams);
      if (serialized && serialized !== lastOfficialStreamsPayload) {
        lastOfficialStreamsPayload = serialized;
        ipcRenderer.send('midgard:officialStreams', msg.__midgardOfficialStreams);
      }
    }
    if (msg.__midgardGameBonus && typeof msg.__midgardGameBonus === 'object') {
      if (!isTopFrame || !event.source) return;
      let source: Window = window;
      let account = 0;
      let occupied = 1;
      if (location.pathname.replace(/\/$/, '') === '/multi') {
        const frames = [...document.querySelectorAll<HTMLIFrameElement>('iframe')].filter((frame) => {
          const url = URL.parse(frame.src, location.href);
          return url?.origin === location.origin && url.pathname.replace(/\/$/, '') === '/app';
        });
        const frame = frames.find((item) => item.contentWindow === event.source);
        if (!frame?.contentWindow) return;
        source = frame.contentWindow;
        const index = Number(URL.parse(frame.src, location.href)?.searchParams.get('conta'));
        account = Number.isInteger(index) && index >= 1 && index <= 4 ? index : frames.indexOf(frame) + 1;
        occupied = readGameReadiness()?.occupied ?? 0;
        if (!occupied || occupied > 4 || account > 4) return;
      } else if (event.source !== window) return;
      const bonus = { ...msg.__midgardGameBonus, account, occupied };
      const serialized = JSON.stringify(bonus);
      const last = lastBonuses.get(source);
      if (serialized !== last?.payload || Date.now() - last.sentAt >= 30_000) {
        lastBonuses.set(source, { payload: serialized, sentAt: Date.now() });
        ipcRenderer.send('midgard:gameBonus', bonus);
      }
    }
  });

  void webFrame?.executeJavaScript?.(OFFICIAL_STREAMS_WS_TAP).catch(() => {});
}

function pingInteraction(force = false): void {
  if (!isTopFrame) return;
  const now = Date.now();
  if (!force && now - lastPing < 2000) return;
  lastPing = now;
  ipcRenderer.send('midgard:slotInteraction');
}

window.addEventListener('pointerdown', () => pingInteraction(true), true);
window.addEventListener('keydown', () => pingInteraction(false), true);
window.addEventListener('wheel', () => pingInteraction(false), { capture: true, passive: true });
