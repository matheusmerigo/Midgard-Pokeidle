// Forces lowest video quality (160p), mutes playback, and auto-claims Twitch point chests.
const CHEST_CHECK_MS = 15_000;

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

  for (const video of document.querySelectorAll('video')) {
    if (!video.muted || video.volume !== 0) {
      video.muted = true;
      video.volume = 0;
    }
    if (video.paused && video.readyState >= 2) {
      void video.play().catch(() => {});
    }
  }

  if (host.includes('twitch.tv')) {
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
