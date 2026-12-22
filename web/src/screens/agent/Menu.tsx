// A button that opens a short menu (RM-Menus): arrow keys, Home and End move, Esc closes and gives the button
// its focus back. It opens upwards when there is no room below. Used by the cards, the chats and the composer.
import { Fragment, useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useDismiss } from '../../app/TopBar';
import { AgentIcon, type AgentIconName } from './icons';
import './menu.css';

export type MenuItem = {
  label: string;
  hint?: string;
  icon?: AgentIconName;
  /** A choice that is on or off; it shows a tick. */
  checked?: boolean;
  /** A line above it: the start of a new group. */
  line?: boolean;
  /** Keeps the menu open: the item changes what the menu shows. */
  stay?: boolean;
  disabled?: boolean;
  run: () => void;
};

export function Menu({ label, button, items, className, align = 'end', width, onOpenChange, disabled }: {
  /** Names the button and the menu it opens. */
  label: string;
  button: ReactNode;
  items: MenuItem[];
  className?: string;
  align?: 'start' | 'end';
  width?: number;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const show = useCallback((next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  }, [onOpenChange]);
  const close = useCallback(() => show(false), [show]);
  const ref = useDismiss(open, close);

  useLayoutEffect(() => {
    if (!open || !trigger.current || !list.current) return;
    const button = trigger.current.getBoundingClientRect();
    const height = list.current.offsetHeight + 12;
    // Room is what the scrolling area shows: below it sits the composer.
    const area = trigger.current.closest('[data-scroll]')?.getBoundingClientRect();
    const bottom = Math.min(window.innerHeight, area?.bottom ?? Infinity);
    setUp(button.bottom + height > bottom && button.top - height > (area?.top ?? 0));
  }, [open, items.length]);
  // A new set of items (a menu that goes one level in) starts at its first item again.
  const first = items[0]?.label;
  useLayoutEffect(() => {
    if (open) list.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus({ preventScroll: true });
  }, [open, first]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const all = [...(list.current?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? [])];
    const at = all.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1 + all.length, Home: 0, End: all.length - 1 }[e.key];
    if (to !== undefined) {
      e.preventDefault();
      all[to % all.length]?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      trigger.current?.focus();
    } else if (e.key === 'Tab') close();
  };

  return (
    <div className="agm" ref={ref}>
      <button ref={trigger} type="button" className={className} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open}
        disabled={disabled} onClick={() => show(!open)}>{button}</button>
      {open && (
        <div ref={list} className={`agm-list agm-${align}${up ? ' agm-up' : ''}`} role="menu" aria-label={label} style={width ? { width } : undefined} onKeyDown={onKey}>
          {items.map((item) => (
            <Fragment key={item.label}>
              {item.line && <span role="separator" className="agm-line" />}
              <button type="button" role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={item.checked}
                disabled={item.disabled} tabIndex={-1}
                onClick={() => {
                  if (!item.stay) {
                    close();
                    trigger.current?.focus();
                  }
                  item.run();
                }}>
                {item.icon && <AgentIcon name={item.icon} size={17} />}
                <span><span>{item.label}</span>{item.hint && <small>{item.hint}</small>}</span>
                {item.checked && <AgentIcon name="check" size={15} stroke={2} />}
              </button>
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}
