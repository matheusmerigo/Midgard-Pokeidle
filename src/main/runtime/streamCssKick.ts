// Kick-specific background economy selectors and native chat collapse helpers.
// Preserves the main video player while hiding chat feed, left navigation, and CSS animations.

export const KICK_ECO_CSS = `
  aside,
  nav[aria-label*="sidebar" i],
  [data-sidebar] {
    display: none !important;
  }
  #channel-chatroom,
  [data-testid="chatroom"],
  div:has(> #channel-chatroom):not(:has(video)) {
    visibility: hidden !important;
    pointer-events: none !important;
  }
  *, *::before, *::after {
    animation: none !important;
    transition: none !important;
  }
`;

export const KICK_COLLAPSE_CHAT_SCRIPT = `(() => {
  try {
    document.getAnimations?.().forEach((a) => {
      if (a.playState === 'running') a.pause();
    });
    const chat = document.getElementById('channel-chatroom');
    const container = chat?.closest('[data-chat]');
    if (container && container.getAttribute('data-chat') !== 'false') {
      window.__midgardCollapsedKickChat = true;
      const btn = document.querySelector('button[aria-label*="Hide chat" i], button[aria-label*="Collapse" i]');
      if (btn instanceof HTMLElement) btn.click();
      else container.setAttribute('data-chat', 'false');
    }
  } catch {}
})();`;

export const KICK_RESTORE_CHAT_SCRIPT = `(() => {
  try {
    document.getAnimations?.().forEach((a) => {
      if (a.playState === 'paused') a.play();
    });
    if (window.__midgardCollapsedKickChat) {
      window.__midgardCollapsedKickChat = false;
      const container = document.querySelector('[data-chat="false"]');
      if (container) container.setAttribute('data-chat', 'true');
    }
  } catch {}
})();`;
