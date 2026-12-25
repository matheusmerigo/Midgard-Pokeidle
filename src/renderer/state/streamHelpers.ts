import type { SlotStream, SlotStreamStatus } from '../../shared/types';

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
