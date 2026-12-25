import type { SlotStream } from '../shared/types';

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
