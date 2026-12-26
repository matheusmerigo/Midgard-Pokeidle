import { Icon } from '@iconify/react';
import type { LoginPlatform, StreamHubSelection } from '../../shared/types';
import { GoogleIcon } from './GoogleIcon';

interface ConnectionAuthButtonsProps {
  disabled?: boolean;
  selection: StreamHubSelection | null;
  googleLoggedIn: boolean;
  twitchLoggedIn: boolean;
  kickLoggedIn: boolean;
  onSelect: (platform: LoginPlatform) => void;
}

export function ConnectionAuthButtons({
  disabled = false,
  selection,
  googleLoggedIn,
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
      platform: 'google',
      label: 'Google',
      loggedIn: googleLoggedIn,
      activeBorder: 'border-white/25 bg-[#222222]',
    },
    {
      platform: 'twitch',
      label: 'Twitch',
      loggedIn: twitchLoggedIn,
      activeBorder: 'border-purple-400/40 bg-[#222222]',
    },
    {
      platform: 'kick',
      label: 'Kick',
      loggedIn: kickLoggedIn,
      activeBorder: 'border-emerald-400/40 bg-[#222222]',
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
            className={`h-8 px-2.5 rounded-md bg-[#1A1A1A] border hover:bg-[#242424] text-xs flex items-center gap-1.5 transition-colors cursor-pointer ${
              active ? item.activeBorder : 'border-white/[0.08] hover:border-white/[0.16]'
            }`}
          >
            {item.platform === 'google' ? (
              <GoogleIcon colored={item.loggedIn} className="w-3.5 h-3.5" />
            ) : item.platform === 'twitch' ? (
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
