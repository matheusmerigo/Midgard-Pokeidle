import { ipcRenderer } from 'electron';
import type { EcoMode } from '../shared/types';
import { installRemoteMarketHook, readOverviewTelemetry, setGameEcoMode } from './rebuyRunner';

let lastPing = 0;

// Keep the page's loading color out of view until its assets finish loading.
if (location.hostname === 'pokeidle.io' || location.hostname.endsWith('.pokeidle.io')) {
  installRemoteMarketHook();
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

  let lastRequestedEcoMode: EcoMode | null = null;
  let gameReadySent = false;

  const isGameReady = () => {
    const hudReady = Boolean(
      document.getElementById('btn-config') ||
        document.getElementById('ultra-sair') ||
        document.getElementById('tr-gold'),
    );
    if (!hudReady) return false;
    return (
      document.documentElement?.dataset?.midgardWsConnected === '1' ||
      Boolean(document.getElementById('tr-gold') || document.getElementById('ultra'))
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
    if (lastRequestedEcoMode) {
      void setGameEcoMode(lastRequestedEcoMode);
    }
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

  ipcRenderer.on('midgard:setGameEcoMode', (_event, mode: EcoMode) => {
    const normalized: EcoMode = mode === 'ultra' || mode === 'eco' ? mode : 'normal';
    lastRequestedEcoMode = normalized;
    void setGameEcoMode(normalized);
  });

  let overviewTimer: ReturnType<typeof setInterval> | null = null;
  let lastOverviewKey = '';
  const sendOverview = () => {
    const data = readOverviewTelemetry();
    if (!data) return;
    const key = JSON.stringify(data);
    if (key === lastOverviewKey) return;
    lastOverviewKey = key;
    ipcRenderer.send('midgard:overviewTelemetry', data);
  };
  ipcRenderer.on('midgard:overviewActive', (_event, isOverview: boolean) => {
    if (document.documentElement) {
      document.documentElement.dataset.midgardOverviewActive = isOverview ? '1' : '0';
    }
    if (isOverview) {
      document.dispatchEvent(new CustomEvent('midgard:refreshOverview'));
      if (!overviewTimer) overviewTimer = setInterval(sendOverview, 5000);
      sendOverview();
    } else if (overviewTimer) {
      clearInterval(overviewTimer);
      overviewTimer = null;
      lastOverviewKey = '';
    }
  });

  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', () => ipcRenderer.send('midgard:rebuyReady'), { once: true });
  } else {
    ipcRenderer.send('midgard:rebuyReady');
  }
}

function pingInteraction(force = false): void {
  const now = Date.now();
  if (!force && now - lastPing < 2000) return;
  lastPing = now;
  ipcRenderer.send('midgard:slotInteraction');
}

window.addEventListener('pointerdown', () => pingInteraction(true), true);
window.addEventListener('keydown', () => pingInteraction(false), true);
window.addEventListener('wheel', () => pingInteraction(false), { capture: true, passive: true });
