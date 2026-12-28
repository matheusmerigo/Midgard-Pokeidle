import { ipcRenderer } from 'electron';
import { readOverviewTelemetry } from './gameOverview';

let lastPing = 0;

// Keep the page's loading color out of view until its assets finish loading.
if (location.hostname === 'pokeidle.io' || location.hostname.endsWith('.pokeidle.io')) {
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
  let lastOverviewPayload = '';
  const sendOverview = () => {
    const payload = readOverviewTelemetry();
    if (!payload) return;
    const serialized = JSON.stringify(payload);
    if (serialized === lastOverviewPayload) return;
    lastOverviewPayload = serialized;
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
    lastOverviewPayload = '';
  });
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
