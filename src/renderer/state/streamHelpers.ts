import type { SlotStream, SlotStreamStatus } from '../../shared/types';

export function getStreamIconClass(
  streams?: SlotStream[],
  inactiveClass = 'text-white/45',
): string {
  const twitch = Boolean(streams?.some((s) => s.platform === 'twitch' && s.enabled));
  const kick = Boolean(streams?.some((s) => s.platform === 'kick' && s.enabled));
  if (twitch && kick) return 'text-fuchsia-400';
  if (twitch) return 'text-purple-400';
  if (kick) return 'text-pink-400';
  return inactiveClass;
}

export function hasSlotConnection(
  streams?: SlotStream[],
  status?: SlotStreamStatus,
): boolean {
  return Boolean(
    streams?.some((s) => s.enabled) ||
      status?.googleSessionDetected ||
      status?.twitchLoggedIn ||
      status?.kickLoggedIn,
  );
}

export function getConnectionsIconClass(
  streams?: SlotStream[],
  status?: SlotStreamStatus,
  inactiveClass = 'text-white/45',
): string {
  return hasSlotConnection(streams, status) ? 'text-sky-400' : inactiveClass;
}
