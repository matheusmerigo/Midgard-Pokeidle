import { Icon } from '@iconify/react';
import type { LoginPlatform, StreamHubSelection } from '../../shared/types';

interface ConnectionAuthButtonsProps {
  disabled?: boolean;
  selection: StreamHubSelection | null;
  twitchLoggedIn: boolean;
  kickLoggedIn: boolean;
  onSelect: (platform: LoginPlatform) => void;
}

export function ConnectionAuthButtons({
  disabled = false,
  selection,
  twitchLoggedIn,
  kickLoggedIn,
  onSelect,
}: ConnectionAuthButtonsProps) {
  const items: Array<{
    platform: LoginPlatform;
    label: string;
    loggedIn: boolean;
    activeBorder: string;
  }> = [
    {
      platform: 'twitch',
      label: 'Twitch',
      loggedIn: twitchLoggedIn,
      activeBorder:
        'border-white/[0.11] bg-[#141414] bg-gradient-to-r from-white/[0.02] via-white/[0.008] to-transparent shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]',
    },
    {
      platform: 'kick',
      label: 'Kick',
      loggedIn: kickLoggedIn,
      activeBorder:
        'border-white/[0.11] bg-[#141414] bg-gradient-to-r from-white/[0.02] via-white/[0.008] to-transparent shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]',
    },
  ];

  return (
    <>
      {items.map((item) => {
        const active = selection?.kind === 'login' && selection.platform === item.platform;
        return (
          <button
            key={item.platform}
            type="button"
            disabled={disabled}
            onClick={() => onSelect(item.platform)}
            className={`h-8 px-2.5 rounded-md bg-[#141414] border hover:bg-[#1A1A1A] text-xs flex items-center gap-1.5 transition-colors cursor-pointer ${
              active ? item.activeBorder : 'border-white/[0.07] hover:border-white/[0.11]'
            }`}
          >
            {item.platform === 'twitch' ? (
              <Icon icon="ri:twitch-fill" className="w-3.5 h-3.5 text-purple-400" />
            ) : (
              <Icon icon="ri:kick-fill" className="w-3.5 h-3.5 text-emerald-400" />
            )}
            <span className="text-white/85">{item.label}</span>
            <Icon
              icon={item.loggedIn ? 'solar:link-bold-duotone' : 'solar:unlink-bold-duotone'}
              className={`w-3.5 h-3.5 ${item.loggedIn ? 'text-emerald-400' : 'text-amber-400'}`}
            />
          </button>
        );
      })}
    </>
  );
}
