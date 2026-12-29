import { Icon } from '@iconify/react';
import { useEffect, useRef, useState } from 'react';

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
}

interface SelectProps<T extends string = string> {
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  icon?: string;
  align?: 'left' | 'right';
  className?: string;
}

export function Select<T extends string = string>({
  value,
  options,
  onChange,
  icon,
  align = 'left',
  className = '',
}: SelectProps<T>) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open]);

  const selected = options.find((o) => o.value === value) ?? options[0];

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={
          icon
            ? 'mg-btn-icon'
            : 'w-full h-8 px-3 rounded-lg bg-[#1A1A1A] border border-white/[0.09] text-xs font-medium text-white/85 hover:text-white hover:bg-[#222222] hover:border-white/[0.15] flex items-center justify-between gap-2 transition-colors cursor-pointer'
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

      {open && (
        <div
          className={`absolute ${align === 'right' ? 'right-0' : 'left-0'} mt-1.5 min-w-full w-max max-w-56 max-h-48 overflow-y-auto z-50 rounded-xl bg-[#121212] border border-white/[0.09] shadow-2xl shadow-black/60 p-1 space-y-0.5 mg-pop-enter`}
        >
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
                className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-center gap-2 transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#1A1A1A] text-white font-medium'
                    : 'text-white/70 hover:text-white hover:bg-[#1E1E1E]'
                }`}
              >
                <span className="truncate">{opt.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
