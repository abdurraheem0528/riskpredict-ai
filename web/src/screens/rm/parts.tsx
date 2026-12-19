// Small pieces the Risk manager's Compliance and Admin pages share: a portalled layer for
// dialogs and drawers (so the scrim covers the whole window, as on the boards), and a
// menu button that closes on Escape or a click elsewhere.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import './rm-pages.css';

/** A dialog, alert dialog or drawer over a scrim. Escape and the scrim close it. */
export function Layer({
  kind = 'dialog',
  wide,
  label,
  labelledBy,
  describedBy,
  onClose,
  children,
}: {
  kind?: 'dialog' | 'alertdialog' | 'drawer';
  wide?: boolean;
  label?: string;
  labelledBy?: string;
  describedBy?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const first = box.current?.querySelector<HTMLElement>('input:not([type=hidden]),select,textarea,button:not(.p-ib)');
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      before?.focus?.();
    };
  }, []);
  const cls = kind === 'drawer' ? 'p-drawer' : `p-dialog${wide ? ' wd' : ''}`;
  return createPortal(
    <div className="rmp-layer">
      <div className="p-scrim" aria-hidden="true" onClick={onClose} />
      <div
        ref={box}
        className={cls}
        role={kind === 'alertdialog' ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-label={label}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** Open state for a menu that closes on Escape or a click outside its wrapper. */
export function useMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return { open, setOpen, ref };
}

/** The three-dots row menu of the boards' tables ("Actions for …"). */
export function RowMenu({ label, items }: { label: string; items: { label: string; run: () => void; disabled?: boolean }[] }) {
  const m = useMenu();
  return (
    <span className="p-mw" ref={m.ref}>
      <button type="button" className="p-ib" aria-haspopup="menu" aria-expanded={m.open} aria-label={label} onClick={() => m.setOpen(!m.open)}>
        <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="4.5" cy="10" r="1.5" fill="currentColor" />
          <circle cx="10" cy="10" r="1.5" fill="currentColor" />
          <circle cx="15.5" cy="10" r="1.5" fill="currentColor" />
        </svg>
      </button>
      {m.open && (
        <div className="p-menu" role="menu" aria-label={label}>
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              className="p-mi"
              disabled={it.disabled}
              onClick={() => {
                m.setOpen(false);
                it.run();
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

export function Chevron({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 8l5 5 5-5" />
    </svg>
  );
}

export function initials(name: string): string {
  const parts = name.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase();
}
