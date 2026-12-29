// Twitch-specific background economy selectors and native chat collapse helpers.
// Preserves the video player and community-points summary container so passive watch & bonus chest stay active.

export const TWITCH_ECO_CSS = `
  #side-nav,
  .side-nav,
  [data-a-target="side-nav-bar"],
  [data-a-target="chat-scroller"],
  .chat-scrollable-area__message-container,
  [data-a-target="chat-welcome-message"],
  [data-a-target="channel-leaderboard"],
  #live-channel-stream-information,
  .channel-panels-container,
  [data-a-target="recommended-channels"] {
    display: none !important;
  }
  .channel-root__right-column,
  [data-a-target="right-column-chat-bar"],
  [data-test-selector="chat-room-component-layout"] {
    visibility: hidden !important;
    pointer-events: none !important;
  }
  *, *::before, *::after {
    animation: none !important;
    transition: none !important;
  }
`;

export const TWITCH_COLLAPSE_CHAT_SCRIPT = `(() => {
  try {
    document.getAnimations?.().forEach((a) => {
      if (a.playState === 'running') a.pause();
    });
    const expanded = document.querySelector('.channel-root__right-column--expanded');
    const btn = document.querySelector('button[data-a-target="right-column__toggle-collapse-btn"]');
    if (expanded && btn instanceof HTMLElement) {
      window.__midgardCollapsedTwitchChat = true;
      btn.click();
    }
  } catch {}
})();`;

export const TWITCH_RESTORE_CHAT_SCRIPT = `(() => {
  try {
    document.getAnimations?.().forEach((a) => {
      if (a.playState === 'paused') a.play();
    });
    if (window.__midgardCollapsedTwitchChat) {
      window.__midgardCollapsedTwitchChat = false;
      const expanded = document.querySelector('.channel-root__right-column--expanded');
      const btn = document.querySelector('button[data-a-target="right-column__toggle-collapse-btn"]');
      if (!expanded && btn instanceof HTMLElement) btn.click();
    }
  } catch {}
})();`;
