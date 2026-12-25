import { useEffect, useRef, useState } from 'react';
import { Icon } from '@iconify/react';

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  cols?: number;
  rows?: number;
}

interface SelectProps<T extends string = string> {
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  nativePopup?: boolean;
  visualGrid?: boolean;
  icon?: string;
  className?: string;
  title?: string;
}

export function Select<T extends string = string>({
  value,
  options,
  onChange,
  nativePopup = false,
  visualGrid = false,
  icon,
  className = '',
  title,
}: SelectProps<T>) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const wasOpenOnMouseDownRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const handleToggle = async () => {
    if (nativePopup && wasOpenOnMouseDownRef.current) {
      wasOpenOnMouseDownRef.current = false;
      return;
    }
    if (nativePopup && btnRef.current) {
      const box = btnRef.current.getBoundingClientRect();
      setOpen(true);
      const picked = await window.midgard.popupSelect({
        x: icon ? box.left + box.width / 2 : box.left,
        y: box.bottom,
        minWidth: icon ? 0 : box.width,
        centered: Boolean(icon),
        visualGrid,
        value,
        options,
      });
      setOpen(false);
      if (picked && picked !== value) {
        onChange(picked as T);
      }
      return;
    }
    setOpen(!open);
  };

  const selected = options.find((o) => o.value === value) ?? options[0];

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <button
        ref={btnRef}
        type="button"
        title={title ? `${title}: ${selected?.label ?? ''}` : selected?.label}
        onMouseDown={() => {
          wasOpenOnMouseDownRef.current = open;
        }}
        onClick={() => void handleToggle()}
        className={
          icon
            ? 'mg-btn-icon'
            : 'w-full h-8 px-3 rounded-md bg-[#1A1A1A] border border-white/[0.08] text-xs font-medium text-white/85 hover:text-white hover:bg-[#242424] flex items-center justify-between gap-2 transition-colors cursor-pointer'
        }
      >
        {icon ? (
          <Icon icon={icon} className="w-[18px] h-[18px]" />
        ) : (
          <>
            <span className="truncate">{selected?.label ?? ''}</span>
            <Icon
              icon="solar:alt-arrow-down-bold-duotone"
              className={`w-3.5 h-3.5 shrink-0 text-white/55 transition-transform ${open ? 'rotate-180' : ''}`}
            />
          </>
        )}
      </button>

      {!nativePopup && open && (
        <div className="absolute left-0 mt-1.5 min-w-full w-max max-w-56 z-50 rounded-md bg-[#141414] border border-white/[0.08] shadow-2xl shadow-black/60 p-1 space-y-0.5 mg-pop-enter">
          {options.map((opt) => {
            const active = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={`w-full text-left px-2.5 py-1.5 rounded-md text-xs flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#242424] text-white font-medium'
                    : 'text-white/70 hover:text-white hover:bg-[#1C1C1C]'
                }`}
              >
                <span className="truncate">{opt.label}</span>
                {active && (
                  <svg viewBox="0 0 16 16" className="w-3.5 h-3.5 shrink-0 text-white/55" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
                  </svg>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
