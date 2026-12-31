import { Icon } from '@iconify/react';
import type { ReactNode } from 'react';

interface WebViewToolbarProps {
  title: string;
  icon: ReactNode;
  connected: boolean;
  connectedTitle: string;
  disconnectedTitle: string;
  onBack: () => void;
  onReload: () => void;
  onHome: () => void;
  onConnectionClick?: () => void;
  onClose: () => void;
  extraRight?: ReactNode;
}

const TOOL_BTN_CLASS =
  'h-6 w-6 rounded bg-[#1A1A1A] border border-white/[0.09] hover:bg-[#222222] hover:border-white/[0.15] flex items-center justify-center transition-all duration-150 ease-out cursor-pointer active:scale-[0.96]';

export function WebViewToolbar({
  title,
  icon,
  connected,
  connectedTitle,
  disconnectedTitle,
  onBack,
  onReload,
  onHome,
  onConnectionClick,
  onClose,
  extraRight,
}: WebViewToolbarProps) {
  return (
    <div className="h-9 px-2.5 flex items-center justify-between gap-2 shrink-0">
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          title="Voltar"
          aria-label="Voltar"
          onClick={onBack}
          className={`${TOOL_BTN_CLASS} text-white/75 hover:text-white`}
        >
          <Icon icon="solar:alt-arrow-left-bold-duotone" className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title="Recarregar"
          aria-label="Recarregar"
          onClick={onReload}
          className={TOOL_BTN_CLASS}
        >
          <Icon icon="solar:restart-bold-duotone" className="w-3.5 h-3.5 text-sky-400" />
        </button>
        <button
          type="button"
          title="Início"
          aria-label="Início"
          onClick={onHome}
          className={`${TOOL_BTN_CLASS} text-white/75 hover:text-white`}
        >
          <Icon icon="solar:home-2-bold-duotone" className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="flex-1 min-w-0 h-6 rounded bg-[#070707] border border-white/[0.08] px-2.5 flex items-center gap-2 text-xs">
        {icon}
        <span className="text-white/80 font-medium truncate">{title}</span>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {extraRight}
        <button
          type="button"
          title={connected ? connectedTitle : disconnectedTitle}
          aria-label={connected ? connectedTitle : disconnectedTitle}
          onClick={onConnectionClick}
          className={TOOL_BTN_CLASS}
        >
          <Icon
            icon={connected ? 'solar:link-bold-duotone' : 'solar:unlink-bold-duotone'}
            className={`w-3.5 h-3.5 ${connected ? 'text-emerald-400' : 'text-white/40'}`}
          />
        </button>
        <button
          type="button"
          title="Fechar"
          aria-label="Fechar"
          onClick={onClose}
          className={`${TOOL_BTN_CLASS} text-rose-400`}
        >
          <Icon icon="solar:close-bold-duotone" className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
