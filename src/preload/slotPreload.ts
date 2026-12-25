import { ipcRenderer } from 'electron';

let lastPing = 0;

function pingInteraction(force = false): void {
  const now = Date.now();
  if (!force && now - lastPing < 2000) return;
  lastPing = now;
  ipcRenderer.send('midgard:slotInteraction');
}

window.addEventListener('pointerdown', () => pingInteraction(true), true);
window.addEventListener('keydown', () => pingInteraction(false), true);
window.addEventListener('wheel', () => pingInteraction(false), { capture: true, passive: true });
