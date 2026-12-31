import { ipcRenderer } from 'electron';
import { streamOrigin } from '../main/runtime/origins';
import {
  DEFAULT_STREAM_FLAGS,
  normalizeStreamFlags,
  type StreamOptimizationFlags,
} from '../shared/streamFlags';
import type { PlaybackState } from '../shared/types';

const platform = streamOrigin(window.location.href);
const CHEST_CHECK_MS = 15_000;
const PLAYER_RELOAD_COOLDOWN_MS = 60_000;
const STREAM_FLAGS_ARG_PREFIX = '--midgard-stream-flags=';

function readInitialFlags(): StreamOptimizationFlags {
  try {
    const argv = typeof process !== 'undefined' && Array.isArray(process.argv) ? process.argv : [];
    const arg = argv.find((entry) => entry.startsWith(STREAM_FLAGS_ARG_PREFIX));
    if (arg) {
      return normalizeStreamFlags(JSON.parse(arg.slice(STREAM_FLAGS_ARG_PREFIX.length)));
    }
  } catch {
    // Fallback to defaults when process.argv is unavailable or malformed.
  }
  return { ...DEFAULT_STREAM_FLAGS };
}

let activeFlags: StreamOptimizationFlags = readInitialFlags();
let userUnmuted = false;
let fallbackAppliedForPath = '';

function tryReloadErroredPlayer(): boolean {
  try {
    const last = Number(window.sessionStorage.getItem('__midgardStreamReloadAt') || 0);
    if (Date.now() - last < PLAYER_RELOAD_COOLDOWN_MS) return false;
    window.sessionStorage.setItem('__midgardStreamReloadAt', String(Date.now()));
  } catch {
    // Ignore storage errors and still attempt recovery.
  }
  window.location.reload();
  return true;
}

function applyLowestQualityStorage(): void {
  if (!activeFlags.minQuality) return;
  try {
    if (platform === 'twitch') {
      window.localStorage.setItem('video-quality', JSON.stringify({ default: '160p30' }));
      window.localStorage.setItem('mature', 'true');
    } else if (platform === 'kick') {
      // Kick's web player reads preferred resolution height from storage 'stream_quality'.
      window.sessionStorage.setItem('stream_quality', '160');
      window.localStorage.setItem('stream_quality', '160');
    }
  } catch {
    // Ignore storage restrictions before origin load.
  }
}

function trySelectLowestAvailableQuality(video: HTMLVideoElement): void {
  if (!activeFlags.minQuality) return;
  if (video.readyState < 2 || video.videoHeight <= 200) return;
  const currentPath = window.location.pathname;
  if (fallbackAppliedForPath === currentPath) return;
  fallbackAppliedForPath = currentPath;

  if (platform === 'twitch') {
    const settingsBtn = document.querySelector<HTMLButtonElement>(
      'button[data-a-target="player-settings-button"], button[data-a-target="player-settings"]',
    );
    if (!settingsBtn) return;
    settingsBtn.click();
    setTimeout(() => {
      const qualityBtn = document.querySelector<HTMLButtonElement>(
        'button[data-a-target="player-settings-menu-item-quality"]',
      );
      if (!qualityBtn) {
        settingsBtn.click();
        return;
      }
      qualityBtn.click();
      setTimeout(() => {
        const inputs = [
          ...document.querySelectorAll<HTMLInputElement>(
            'input[data-a-target="player-settings-menu-item-input"]',
          ),
        ];
        const nonAuto = inputs.filter((input) => {
          const label = (input.closest('div')?.textContent ?? input.value ?? '').toLowerCase();
          return !label.includes('auto');
        });
        const target =
          nonAuto.find((input) =>
            (input.closest('div')?.textContent ?? input.value ?? '').includes('160p'),
          ) ?? nonAuto[nonAuto.length - 1];
        if (target && !target.checked) {
          target.click();
        } else {
          settingsBtn.click();
        }
      }, 120);
    }, 120);
    return;
  }

  if (platform === 'kick') {
    const settingsBtn = document.querySelector<HTMLButtonElement>(
      'button[aria-label*="Quality" i], button[aria-label*="Qualidade" i], button[aria-label*="Settings" i], button[aria-label*="Config" i]',
    );
    if (settingsBtn) settingsBtn.click();
    const pickLowestFromMenu = (allowSubmenu: boolean) => {
      const candidates = [
        ...document.querySelectorAll<HTMLElement>(
          '[role="menuitemradio"], [role="menuitem"], [data-radix-collection-item], button',
        ),
      ];
      let lowestEl: HTMLElement | null = null;
      let lowestHeight = Number.POSITIVE_INFINITY;
      for (const el of candidates) {
        const text = el.textContent?.trim() ?? '';
        const match = /\b(\d{3,4})p(?:\d{2})?\b/i.exec(text);
        if (!match) continue;
        const height = Number(match[1]);
        if (height > 0 && height < lowestHeight) {
          lowestHeight = height;
          lowestEl = el;
        }
      }
      if (lowestEl && Number.isFinite(lowestHeight)) {
        try {
          window.sessionStorage.setItem('stream_quality', String(lowestHeight));
          window.localStorage.setItem('stream_quality', String(lowestHeight));
        } catch {
          // Ignore storage restrictions.
        }
        lowestEl.click();
      } else if (allowSubmenu) {
        const qualitySubmenu = candidates.find((el) =>
          /\b(quality|qualidade)\b/i.test(el.textContent?.trim() ?? ''),
        );
        if (qualitySubmenu) {
          qualitySubmenu.click();
          setTimeout(() => pickLowestFromMenu(false), 150);
          return;
        }
        if (settingsBtn) settingsBtn.click();
      } else if (settingsBtn) {
        settingsBtn.click();
      }
    };
    setTimeout(() => pickLowestFromMenu(true), 150);
  }
}

let lastVideo: HTMLVideoElement | null = null;
let lastTime = 0;
let lastReport = '';

function reportPlayback(video: HTMLVideoElement | null): void {
  let state: PlaybackState = 'buffering';
  if (video && !video.error) {
    if (video.paused || video.ended) state = 'paused';
    else if (video.readyState >= 2 && video.currentTime > (video === lastVideo ? lastTime : 0))
      state = 'watching';
  }
  lastVideo = video;
  lastTime = video?.currentTime ?? 0;
  const height = video?.videoHeight ?? 0;
  const report = `${state}:${height}`;
  if (lastReport === report) return;
  lastReport = report;
  ipcRenderer.send('midgard:playback', state, height);
}

function enforcePlaybackAudioAndAttrs(video: HTMLVideoElement | null): void {
  if (!video) return;
  video.setAttribute('playsinline', '');
  video.preload = 'metadata';

  if (activeFlags.audioMuteWebContents || userUnmuted) {
    // Keep the site player unmuted; Chromium WebContents handles muting unless user unmuted.
    if (video.muted) video.muted = false;
    video.removeAttribute('muted');
    if (video.volume === 0) video.volume = 0.5;
    return;
  }

  video.muted = true;
  video.volume = 0;
  video.setAttribute('muted', '');
}

function tickStreamHelpers(): void {
  const videos = document.querySelectorAll('video');
  let mainVideo: HTMLVideoElement | null = null;
  if (videos.length === 1) {
    const only = videos[0];
    if (only && (only.videoWidth > 0 || only.readyState >= 2 || only.error)) {
      mainVideo = only;
    }
  } else {
    let mainArea = -1;
    for (const video of videos) {
      if (video.videoWidth === 0 && video.readyState < 2 && !video.error) continue;
      const rect = video.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const area = rect.width * rect.height;
      if (area >= mainArea) {
        mainArea = area;
        mainVideo = video;
      }
    }
  }
  enforcePlaybackAudioAndAttrs(mainVideo);
  reportPlayback(mainVideo);
  if (mainVideo) {
    if (mainVideo.error && tryReloadErroredPlayer()) return;
    if (mainVideo.paused && mainVideo.readyState >= 2) {
      void mainVideo.play().catch(() => {});
    }
    trySelectLowestAvailableQuality(mainVideo);
  }

  if (platform === 'twitch') {
    const reloadBtn = document.querySelector<HTMLButtonElement>(
      'button[data-a-target="player-error-reload-button"]',
    );
    if (reloadBtn && tryReloadErroredPlayer()) return;

    const chest = document.querySelector<HTMLButtonElement>(
      'button[aria-label*="Claim Bonus" i], button[aria-label="Resgatar bônus" i], .claimable-bonus__icon',
    );
    if (chest) {
      const btn = chest.closest('button') ?? chest;
      btn.click();
    }
  }
}

if (platform) {
  applyLowestQualityStorage();
  ipcRenderer.on(
    'midgard:streamFlags',
    (_event, payload: { flags?: unknown; userUnmuted?: boolean } | null) => {
      if (payload && typeof payload === 'object') {
        if (payload.flags !== undefined) {
          activeFlags = normalizeStreamFlags(payload.flags, activeFlags);
          applyLowestQualityStorage();
        }
        if (typeof payload.userUnmuted === 'boolean') {
          userUnmuted = payload.userUnmuted;
        }
        if (lastVideo) enforcePlaybackAudioAndAttrs(lastVideo);
      }
    },
  );
  setInterval(tickStreamHelpers, CHEST_CHECK_MS);
  window.addEventListener('DOMContentLoaded', () => {
    applyLowestQualityStorage();
    setTimeout(tickStreamHelpers, 3000);
  });
}
