import { ipcRenderer } from 'electron';
import { streamOrigin } from '../main/runtime/origins';
import type { PlaybackState } from '../shared/types';

const platform = streamOrigin(window.location.href);
const isTwitchEmbedPage =
  window.location.protocol === 'http:' &&
  window.location.hostname === 'localhost' &&
  window.location.pathname === '/twitch-embed';
const CHEST_CHECK_MS = 15_000;
const PLAYER_RELOAD_COOLDOWN_MS = 60_000;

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
  try {
    if (platform === 'twitch') {
      window.localStorage.setItem('video-quality', JSON.stringify({ default: '160p30' }));
      window.localStorage.setItem('mature', 'true');
    } else if (platform === 'kick') {
      window.localStorage.setItem('kick_video_quality', '160p');
      window.localStorage.setItem('videoQuality', '160p');
      window.localStorage.setItem('player-quality', '160p');
    }
  } catch {
    // Ignore storage restrictions before origin load.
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

function enforceLowPowerPlayback(video: HTMLVideoElement | null): void {
  if (!video) return;
  video.muted = true;
  video.volume = 0;
  video.setAttribute('muted', '');
  video.setAttribute('playsinline', '');
  video.preload = 'metadata';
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
  enforceLowPowerPlayback(mainVideo);
  reportPlayback(mainVideo);
  if (mainVideo) {
    if (mainVideo.error && tryReloadErroredPlayer()) return;
    if (mainVideo.paused && mainVideo.readyState >= 2) {
      void mainVideo.play().catch(() => {});
    }
  }

  if (platform === 'twitch') {
    const reloadBtn = document.querySelector<HTMLButtonElement>(
      'button[data-a-target="player-error-reload-button"]',
    );
    if (reloadBtn && tryReloadErroredPlayer()) return;

    const chest = document.querySelector<HTMLButtonElement>(
      'button[aria-label*="Claim Bonus" i], button[aria-label*="Resgatar" i], .claimable-bonus__icon',
    );
    if (chest) {
      const btn = chest.closest('button') ?? chest;
      btn.click();
    }
  }
}

if (platform) {
  applyLowestQualityStorage();
  setInterval(tickStreamHelpers, CHEST_CHECK_MS);
  window.addEventListener('DOMContentLoaded', () => {
    applyLowestQualityStorage();
    setTimeout(tickStreamHelpers, 3000);
  });
} else if (isTwitchEmbedPage) {
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const data = event.data as { type?: unknown; state?: unknown; height?: unknown } | null;
    if (data?.type !== 'midgard:twitch-playback') return;
    const { state, height } = data;
    if (state !== 'watching' && state !== 'paused' && state !== 'buffering') return;
    if (typeof height !== 'number' || !Number.isInteger(height) || height < 0 || height > 16384) return;
    const report = `${state}:${height}`;
    if (lastReport === report) return;
    lastReport = report;
    ipcRenderer.send('midgard:playback', state, height);
  });
}
