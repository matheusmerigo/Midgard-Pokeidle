import type { StreamPlatform } from '../../shared/types';

export function platformForHost(host: string): StreamPlatform | null {
  const name = host.toLowerCase().replace(/^\./, '');
  if (name === 'twitch.tv' || name.endsWith('.twitch.tv')) return 'twitch';
  if (name === 'kick.com' || name.endsWith('.kick.com')) return 'kick';
  return null;
}

export function streamOrigin(raw: string): StreamPlatform | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
    return platformForHost(url.hostname);
  } catch {
    return null;
  }
}

const LOGIN_ORIGINS = new Set(['https://accounts.google.com', 'https://discord.com']);
const VOTE_ORIGINS = new Set(['https://idlehub.io', 'https://www.idlehub.io']);

export function allowedPopup(raw: string, slotUrl: string): boolean {
  try {
    const target = new URL(raw);
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) return false;
    return (
      target.origin === new URL(slotUrl).origin ||
      !!streamOrigin(raw) ||
      LOGIN_ORIGINS.has(target.origin) ||
      VOTE_ORIGINS.has(target.origin)
    );
  } catch {
    return false;
  }
}

export function allowedStorageOrigin(origin: string): boolean {
  return LOGIN_ORIGINS.has(origin) || origin === 'https://challenges.cloudflare.com';
}
