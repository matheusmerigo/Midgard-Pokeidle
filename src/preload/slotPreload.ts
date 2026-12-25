import { ipcRenderer } from 'electron';

let lastPing = 0;

// Keep the page's loading color out of view until its assets finish loading.
if (location.hostname === 'pokeidle.io' || location.hostname.endsWith('.pokeidle.io')) {
  const cover = document.createElement('div');
  cover.style.cssText =
    'position:fixed;inset:0;z-index:2147483647;background:#0A0A0A;pointer-events:auto';
  let observer: MutationObserver | null = null;
  const root = document.documentElement;
  if (root) {
    root.appendChild(cover);
  } else {
    observer = new MutationObserver(() => {
      if (!document.documentElement) return;
      observer?.disconnect();
      document.documentElement.appendChild(cover);
    });
    observer.observe(document, { childList: true });
  }

  let timeout: ReturnType<typeof setTimeout>;
  const removeCover = () => {
    clearTimeout(timeout);
    observer?.disconnect();
    cover.remove();
  };
  window.addEventListener('load', removeCover, { once: true });
  timeout = setTimeout(removeCover, 20_000);
  if (document.readyState === 'complete') removeCover();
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
