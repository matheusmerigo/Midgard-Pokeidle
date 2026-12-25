// Forces lowest video quality (160p), mutes playback, and auto-claims Twitch point chests.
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
    const host = window.location.hostname.toLowerCase();
    if (host.includes('twitch.tv')) {
      window.localStorage.setItem('video-quality', JSON.stringify({ default: '160p30' }));
      window.localStorage.setItem('mature', 'true');
    } else if (host.includes('kick.com')) {
      window.localStorage.setItem('kick_video_quality', '160p');
      window.localStorage.setItem('videoQuality', '160p');
      window.localStorage.setItem('player-quality', '160p');
    }
  } catch {
    // Ignore storage restrictions before origin load.
  }
}

applyLowestQualityStorage();

function tickStreamHelpers(): void {
  const host = window.location.hostname.toLowerCase();

  let mainVideo: HTMLVideoElement | null = null;
  let mainArea = -1;
  for (const video of document.querySelectorAll('video')) {
    if (video.videoWidth === 0 && video.readyState < 2 && !video.error) continue;
    const rect = video.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const area = rect.width * rect.height;
    if (area >= mainArea) {
      mainArea = area;
      mainVideo = video;
    }
  }
  if (mainVideo) {
    if (mainVideo.error && tryReloadErroredPlayer()) return;
    if (mainVideo.paused && mainVideo.readyState >= 2) {
      void mainVideo.play().catch(() => {});
    }
  }

  if (host.includes('twitch.tv')) {
    const reloadBtn = document.querySelector<HTMLButtonElement>('button[data-a-target="player-error-reload-button"]');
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

setInterval(tickStreamHelpers, CHEST_CHECK_MS);
window.addEventListener('DOMContentLoaded', () => {
  applyLowestQualityStorage();
  setTimeout(tickStreamHelpers, 3000);
});
