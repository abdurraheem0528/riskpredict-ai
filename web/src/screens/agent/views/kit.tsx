// The parts the Agent's screens (Tasks, Documents, Memory, Channels) are built from: buttons,
// menus, pop-up choices, sheets, the limit scale, and the loading, empty and failed states.
// They use the approved classes of screens/exec/hig.css (.btn, .grp, .list, .row, .rt) and add
// what those lack in kit.css, all named "ak-". Nothing here is a raw browser select or picker.
import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type ButtonHTMLAttributes, type CSSProperties, type KeyboardEvent as ReactKey, type ReactNode, type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { errorText } from '../../../api/errors';
import { initials, levelOf, scoreText } from '../../../lib/format';
import { Icon } from '../../../ui/Icon';
import { SEV, SevGlyph } from '../../exec/parts';
import '../../exec/hig.css';
import './kit.css';

// --- symbols: 24 grid, 1.7 pen, as the frame's ----------------------------------------------------
const SYMBOLS = {
  executive_brief: 'M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h5',
  board_deck: 'M3 4h18M4.5 4v11h15V4M12 15v3M8.5 21l3.5-3 3.5 3M8.5 11.5l2.5-3 2 2 2.5-3',
  risk_register: 'M4 4.5h16v15H4zM4 9.5h16M4 14.5h16M9.5 9.5v10',
  supplier_report: 'M3.5 20V9.5L9 13V9.5l5.5 3.5V4.5h6V20zM8 16.5h.01M12 16.5h.01M16 16.5h.01',
  mitigation_plan: 'M4 6.5L5.5 8l3-3M4 12.5L5.5 14l3-3M4 18.5L5.5 20l3-3M12 6.5h8M12 12.5h8M12 18.5h8',
  compliance_report: 'M12 2.5l8 3.5v6c0 5-3.4 8.6-8 10-4.6-1.4-8-5-8-10V6zM8.5 12l2.5 2.5 4.5-5',
  scenario_report: 'M6 3v12M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6M18 9c0 6-12 3-12 6',
  clock: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17M12 7.5V12l3 2',
  calendar: 'M4 6h16v14H4zM4 10.5h16M8 3.5V8M16 3.5V8',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 9.25a2.75 2.75 0 1 0 0 5.5 2.75 2.75 0 0 0 0-5.5',
  play: 'M7.5 5l11 7-11 7z',
  pause: 'M8.5 5.5v13M15.5 5.5v13',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  close: 'M6.5 6.5l11 11M17.5 6.5l-11 11',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  back: 'M14.5 6L8.5 12l6 6',
  chev: 'M9.5 6.5L15 12l-5.5 5.5',
  down: 'M6.5 9.5L12 15l5.5-5.5',
  updown: 'M8 9.5l4-4 4 4M8 14.5l4 4 4-4',
  search: 'M3.5 10.5a7 7 0 1 0 14 0 7 7 0 1 0-14 0m12 5 5 5',
  pencil: 'M4.5 19.5l1-4L16 5a2.1 2.1 0 0 1 3 3L8.5 18.5z',
  trash: 'M4.5 6.5h15M9.5 6.5V4h5v2.5M6.5 6.5l1 13.5h9l1-13.5M10 10.5v6M14 10.5v6',
  download: 'M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14',
  share: 'M12 15V3.5M7.5 8L12 3.5 16.5 8M5 12v8h14v-8',
  refresh: 'M19.5 12a7.5 7.5 0 0 1-13.3 4.8M4.5 12a7.5 7.5 0 0 1 13.3-4.8M18 3.5v3.7h-3.7M6 20.5v-3.7h3.7',
  hash: 'M9.5 4l-2 16M16.5 4l-2 16M4.5 9h16M3.5 15h16',
  lock: 'M6 10.5h12V20H6zM8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5',
  people: 'M9 11.5A3.25 3.25 0 1 0 9 5a3.25 3.25 0 0 0 0 6.5M3 19.5c0-3.2 2.6-5 6-5s6 1.8 6 5M15.5 5.2a3.25 3.25 0 0 1 0 6.1M17.6 14.8c2.1.5 3.4 2.1 3.4 4.7',
  pin: 'M9 3.5h6l-.8 6 3.3 3.5h-11l3.3-3.5zM12 13v7.5',
  reply: 'M5 5h14a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 16h-7.5L7 19.5V16H5a1.5 1.5 0 0 1-1.5-1.5v-8A1.5 1.5 0 0 1 5 5',
  send: 'M12 19V5.5M6 11.5l6-6 6 6',
  note: 'M5 4.5h14v10l-5 5H5zM14 19.5v-5h5M8.5 9h7M8.5 12.5h4',
  warning: 'M10.3 4.7L3.4 16.8a2 2 0 0 0 1.7 3h13.8a2 2 0 0 0 1.7-3L13.7 4.7a2 2 0 0 0-3.4 0zM12 9.5v4M12 16.6h.01',
  info: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17M12 11v5.5M12 7.75h.01',
  route: 'M6 8.5A2.25 2.25 0 1 0 6 4a2.25 2.25 0 0 0 0 4.5M18 20a2.25 2.25 0 1 0 0-4.5 2.25 2.25 0 0 0 0 4.5M8.25 6.25H15a3.25 3.25 0 0 1 0 6.5H9a3.25 3.25 0 0 0 0 6.5h6.75',
  source: 'M12 3c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6',
} as const;
export type SymbolName = keyof typeof SYMBOLS;

export function Sym({ name, size = 18, pen = 1.7 }: { name: SymbolName; size?: number; pen?: number }) {
  return (
    <svg className="ak-sym" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={pen} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={SYMBOLS[name]} />
    </svg>
  );
}
const Dots = () => (
  <svg className="ak-sym" width="18" height="18" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
    <circle cx="4.5" cy="10" r="1.5" fill="currentColor" /><circle cx="10" cy="10" r="1.5" fill="currentColor" /><circle cx="15.5" cy="10" r="1.5" fill="currentColor" />
  </svg>
);

// --- the window: wide enough for a list and its inspector side by side, or one at a time ----------
const WIDE = '(min-width: 981px)';
const PHONE = '(max-width: 760px)';
function useMedia(query: string, fallback: boolean) {
  const media = useMemo(() => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(query) : null), [query]);
  return useSyncExternalStore(
    useCallback((l) => {
      media?.addEventListener('change', l);
      return () => media?.removeEventListener('change', l);
    }, [media]),
    () => media?.matches ?? fallback,
  );
}
export const useWide = () => useMedia(WIDE, true);
export const usePhone = () => useMedia(PHONE, false);
const isPhone = () => typeof window !== 'undefined' && !!window.matchMedia?.(PHONE).matches;

/** The element that scrolls around `el` (the frame's page area, or the window's frame on a phone). */
export function scrollerOf(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) return p;
  }
  return null;
}

// --- buttons --------------------------------------------------------------------------------------
type BtnProps = { pri?: boolean; busy?: boolean; icon?: SymbolName; danger?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>;
/** A capsule. `pri` is the view's one white button; `busy` keeps its width and shows a spinner. */
export function Btn({ pri, busy, icon, danger, children, className = '', disabled, ...rest }: BtnProps) {
  return (
    <button type="button" className={`btn ak-btn${pri ? ' pri' : ''}${danger ? ' dng' : ''} ${className}`.trimEnd()} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}>
      {busy ? <Spin /> : icon && <Sym name={icon} size={16} pen={1.9} />}
      {children}
    </button>
  );
}
export const Spin = ({ size = 14 }: { size?: number }) => <span className="ak-spin" style={{ width: size, height: size }} aria-hidden="true" />;

/** A square button with a symbol only; `label` is its name and its tooltip. */
export function IconBtn({ name, label, size = 18, className = '', ...rest }: { name: SymbolName; label: string; size?: number } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className={`ak-ib ${className}`.trimEnd()} aria-label={label} title={label} {...rest}><Sym name={name} size={size} /></button>;
}

/** On or off. The label is on the switch itself, so it reads "Use memory, on". */
export function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className="ak-switch" onClick={() => onChange(!on)}><i /></button>;
}

/** Two to five equal choices. */
export function Seg<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly { value: T; label: string }[]; onChange: (v: T) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const move = (e: ReactKey, by: number) => {
    e.preventDefault();
    const i = (options.findIndex((o) => o.value === value) + by + options.length) % options.length;
    onChange(options[i].value);
    box.current?.querySelectorAll<HTMLElement>('[role=radio]')[i]?.focus();
  };
  return (
    <div className="seg ak-seg" role="radiogroup" aria-label={label} ref={box}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') move(e, 1);
        if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') move(e, -1);
      }}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} tabIndex={o.value === value ? 0 : -1} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}

// --- layers: the top one takes Escape --------------------------------------------------------------
const layers: symbol[] = [];
function useLayer(close: () => void) {
  const ref = useRef(close);
  useEffect(() => { ref.current = close; }, [close]);
  useEffect(() => {
    const me = Symbol('layer');
    layers.push(me);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || layers[layers.length - 1] !== me) return;
      e.preventDefault();
      e.stopPropagation();
      ref.current();
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      layers.splice(layers.indexOf(me), 1);
    };
  }, []);
}
const portal = (node: ReactNode) => createPortal(
  // A press inside a layer never reaches the row or form that opened it (React bubbles through portals).
  <div className="hxp ak-layer" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>{node}</div>, document.body,
);

/**
 * A panel at a button: under it, or above when there is more room there. On a phone it is a
 * sheet from the bottom instead (kit.css), so its rows are full width and easy to reach.
 */
export function Popover({ anchor, onClose, onPlaced, align = 'start', width, className = '', children }: {
  anchor: HTMLElement | null; onClose: () => void; onPlaced?: () => void; align?: 'start' | 'end'; width?: number; className?: string; children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<CSSProperties | null>(null);
  useLayer(onClose);
  const placed = useRef(onPlaced);
  useEffect(() => { placed.current = onPlaced; }, [onPlaced]);
  // The focus moves in once the panel has its place and height, so the chosen row is in view.
  useLayoutEffect(() => { if (at) placed.current?.(); }, [at === null]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const place = (e?: Event) => {
      const el = box.current;
      if (!el || !anchor || (e?.target instanceof Node && el.contains(e.target))) return;
      if (isPhone()) return setAt({});
      const a = anchor.getBoundingClientRect();
      const below = window.innerHeight - a.bottom - 14;
      const above = a.top - 14;
      const up = el.scrollHeight > below && above > below;
      const left = Math.max(8, Math.min(align === 'end' ? a.right - el.offsetWidth : a.left, window.innerWidth - el.offsetWidth - 8));
      setAt({ left, maxHeight: Math.max(180, up ? above : below), ...(up ? { bottom: window.innerHeight - a.top + 6 } : { top: a.bottom + 6 }) });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [anchor, align]);
  return portal(<>
    <div className="ak-away" aria-hidden="true" onMouseDown={(e) => { e.preventDefault(); onClose(); }} />
    <div ref={box} className={`ak-pop ${className}`.trimEnd()} style={{ ...(at ?? { visibility: 'hidden' }), ...(width ? { '--w': `${width}px` } as CSSProperties : {}) }}>{children}</div>
  </>);
}

const ROWS = '[role=menuitem]:not(:disabled),[role=option]:not(:disabled)';
/** Arrow keys, Home, End and typing a first letter move between a menu's rows. */
function useRows(box: RefObject<HTMLElement | null>, close: () => void) {
  const typed = useRef({ text: '', at: 0 });
  return (e: ReactKey) => {
    const rows = [...(box.current?.querySelectorAll<HTMLElement>(ROWS) ?? [])];
    const i = rows.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => { e.preventDefault(); rows[(n + rows.length) % rows.length]?.focus(); };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i < 0 ? -1 : i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(-1);
    else if (e.key === 'Tab') { e.preventDefault(); close(); }
    else if (e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const t = typed.current;
      t.text = Date.now() - t.at < 700 ? t.text + e.key.toLowerCase() : e.key.toLowerCase();
      t.at = Date.now();
      const hit = rows.findIndex((r) => (r.textContent ?? '').trim().toLowerCase().startsWith(t.text));
      if (hit >= 0) go(hit);
    }
  };
}
/** Open state for a button's panel; closing puts the focus back on the button. */
function useOpen() {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => {
    setOpen(false);
    button.current?.focus();
  }, []);
  return { button, open, setOpen, close };
}
const openKeys = (open: () => void) => (e: ReactKey) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  open();
};

export type MenuItem = { label: string; note?: string; icon?: SymbolName; run: () => void; danger?: boolean; off?: boolean; line?: boolean; checked?: boolean };
function MenuPanel({ label, items, close, anchor, align, wide }: { label: string; items: MenuItem[]; close: () => void; anchor: HTMLElement | null; align: 'start' | 'end'; wide?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const onKey = useRows(box, close);
  return (
    <Popover anchor={anchor} onClose={close} align={align} width={wide ? 372 : 208} onPlaced={() => box.current?.querySelector<HTMLElement>(ROWS)?.focus({ preventScroll: true })}>
      <div ref={box} role="menu" aria-label={label} className={wide ? 'ak-menu wide' : 'ak-menu'} onKeyDown={onKey}>
        {items.map((it) => (
          <button key={it.label} type="button" role="menuitem" tabIndex={-1} disabled={it.off}
            className={`ak-mi${it.danger ? ' dng' : ''}${it.line ? ' line' : ''}`} onClick={() => { close(); it.run(); }}>
            {it.icon && <Sym name={it.icon} size={wide ? 20 : 17} />}
            <span className="tx"><b>{it.label}</b>{it.note && <small>{it.note}</small>}</span>
            {it.checked && <Sym name="check" size={16} pen={2} />}
          </button>
        ))}
      </div>
    </Popover>
  );
}
/** A button with a menu. Without `children` it is the three dots. */
export function MenuButton({ label, items, children, className, align = 'end', wide, disabled }: {
  label: string; items: MenuItem[]; children?: ReactNode; className?: string; align?: 'start' | 'end'; wide?: boolean; disabled?: boolean;
}) {
  const { button, open, setOpen, close } = useOpen();
  return <>
    <button ref={button} type="button" disabled={disabled} className={className ?? 'ak-ib'} aria-haspopup="menu" aria-expanded={open}
      aria-label={children ? undefined : label} title={children ? undefined : label} onClick={() => setOpen(true)} onKeyDown={openKeys(() => setOpen(true))}>
      {children ?? <Dots />}
    </button>
    {open && <MenuPanel label={label} items={items} close={close} anchor={button.current} align={align} wide={wide} />}
  </>;
}

export type Choice<T> = { value: T; label: string; note?: string; lead?: ReactNode; line?: boolean };
/** A pop-up button: shows what is chosen, opens the list. `inline` sits inside a sentence. */
export function Choose<T extends string | number>({ label, value, options, onChange, inline, disabled, text, first }: {
  label: string; value: T; options: readonly Choice<T>[]; onChange: (v: T) => void; inline?: boolean; disabled?: boolean; text?: ReactNode; first?: boolean;
}) {
  const { button, open, setOpen, close } = useOpen();
  const box = useRef<HTMLDivElement>(null);
  const onKey = useRows(box, close);
  const now = options.find((o) => o.value === value);
  const toChosen = () => {
    const el = box.current?.querySelector<HTMLElement>('[aria-selected=true]') ?? box.current?.querySelector<HTMLElement>(ROWS);
    el?.scrollIntoView?.({ block: 'center' });
    el?.focus({ preventScroll: true });
  };
  return <>
    <button ref={button} type="button" disabled={disabled} data-first={first || undefined} className={inline ? 'ak-word' : 'ak-choose'} aria-haspopup="listbox" aria-expanded={open}
      aria-label={`${label}: ${now?.label ?? 'not chosen'}`} onClick={() => setOpen(true)} onKeyDown={openKeys(() => setOpen(true))}>
      <span>{text ?? now?.label ?? 'Choose'}</span><Sym name={inline ? 'down' : 'updown'} size={inline ? 15 : 14} pen={2} />
    </button>
    {open && (
      <Popover anchor={button.current} onClose={close} onPlaced={toChosen} width={inline ? 200 : undefined}>
        <div ref={box} role="listbox" aria-label={label} className="ak-menu" onKeyDown={onKey}>
          {options.map((o) => (
            <button key={String(o.value)} type="button" role="option" tabIndex={-1} aria-selected={o.value === value}
              className={o.line ? 'ak-mi line' : 'ak-mi'} onClick={() => { onChange(o.value); close(); }}>
              {o.lead}
              <span className="tx"><b>{o.label}</b>{o.note && <small>{o.note}</small>}</span>
              {o.value === value && <Sym name="check" size={16} pen={2} />}
            </button>
          ))}
        </div>
      </Popover>
    )}
  </>;
}

export type Found = { id: string; label: string; note?: string; lead?: ReactNode; trail?: ReactNode };
/** A pop-up button with a search field over grouped rows: what to watch, which document. */
export function Finder({ label, text, groups, picked, onPick, placeholder, busy, none, inline, disabled, onOpen, failed }: {
  label: string; text: ReactNode; groups: { name?: string; rows: Found[] }[]; picked?: string | null; onPick: (row: Found) => void; placeholder: string;
  busy?: boolean; none: string; inline?: boolean; disabled?: boolean; onOpen?: () => void; failed?: { error: unknown; retry: () => void } | null;
}) {
  const { button, open, setOpen, close } = useOpen();
  const [q, setQ] = useState('');
  const [on, setOn] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const id = useId();
  const words = q.trim().toLowerCase();
  const shown = groups
    .map((g) => ({ ...g, rows: words ? g.rows.filter((r) => `${r.label} ${r.note ?? ''}`.toLowerCase().includes(words)) : g.rows }))
    .filter((g) => g.rows.length);
  const flat = shown.flatMap((g) => g.rows);
  const active = Math.min(on, flat.length - 1);
  useEffect(() => { list.current?.querySelector('[data-on=true]')?.scrollIntoView?.({ block: 'nearest' }); }, [active, q]);
  const show = () => { setQ(''); setOn(0); setOpen(true); onOpen?.(); };
  const pick = (r: Found) => { onPick(r); close(); };
  let n = -1;
  return <>
    <button ref={button} type="button" disabled={disabled} className={inline ? 'ak-word' : 'ak-choose'} aria-haspopup="dialog" aria-expanded={open} onClick={show} onKeyDown={openKeys(show)}>
      <span className="vh">{label}: </span><span>{text}</span><Sym name={inline ? 'down' : 'updown'} size={inline ? 15 : 14} pen={2} />
    </button>
    {open && (
      <Popover anchor={button.current} onClose={close} onPlaced={() => field.current?.focus({ preventScroll: true })} width={360} className="ak-find">
        <div role="dialog" aria-label={label} className="ak-finder"
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setOn(Math.min(active + 1, flat.length - 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setOn(Math.max(active - 1, 0)); }
            else if (e.key === 'Enter' && flat[active]) { e.preventDefault(); pick(flat[active]); }
            else if (e.key === 'Tab') { e.preventDefault(); close(); }
          }}>
          <label className="ak-search"><Sym name="search" size={15} />
            <input ref={field} type="text" value={q} placeholder={placeholder} aria-label={placeholder} role="combobox" aria-expanded="true" aria-controls={`${id}-list`} aria-autocomplete="list"
              aria-activedescendant={flat[active] ? `${id}-${active}` : undefined} autoComplete="off" spellCheck={false} onChange={(e) => { setQ(e.target.value); setOn(0); }} />
          </label>
          <div ref={list} id={`${id}-list`} role="listbox" aria-label={label} className="ak-found">
            {shown.map((g, gi) => (
              <div key={g.name ?? gi} role="group" aria-label={g.name}>
                {g.name && <p className="ak-gh" aria-hidden="true">{g.name}</p>}
                {g.rows.map((r) => {
                  n += 1;
                  const i = n;
                  return (
                    <div key={r.id} id={`${id}-${i}`} role="option" aria-selected={r.id === picked} data-on={i === active} className="ak-mi"
                      onMouseMove={() => i !== active && setOn(i)} onClick={() => pick(r)}>
                      {r.lead}<span className="tx"><b>{r.label}</b>{r.note && <small>{r.note}</small>}</span>{r.trail}
                      {r.id === picked && <Sym name="check" size={16} pen={2} />}
                    </div>
                  );
                })}
              </div>
            ))}
            {busy && !words && <div className="ak-wait"><Spin /> Loading</div>}
            {failed && <Trouble error={failed.error} retry={failed.retry} compact />}
            {!busy && !failed && !flat.length && <p className="ak-none">{words ? `Nothing matches “${q.trim()}”.` : none}</p>}
          </div>
        </div>
      </Popover>
    )}
  </>;
}

// --- choosing a day ---------------------------------------------------------------------------------
const monthName = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' });
const dayLabel = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
/** A month to choose a day from. Arrow keys move by a day or a week; days before `min` are off. */
export function ChooseDay({ label, value, min, onChange, text, inline }: { label: string; value: Date; min: Date; onChange: (d: Date) => void; text: string; inline?: boolean }) {
  const { button, open, setOpen, close } = useOpen();
  const [at, setAt] = useState(value);
  const grid = useRef<HTMLDivElement>(null);
  const day0 = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const least = day0(min);
  const first = new Date(at.getFullYear(), at.getMonth(), 1);
  const lead = (first.getDay() + 6) % 7;
  const count = new Date(at.getFullYear(), at.getMonth() + 1, 0).getDate();
  const month = (by: number) => {
    const last = new Date(at.getFullYear(), at.getMonth() + by + 1, 0).getDate();
    const next = new Date(at.getFullYear(), at.getMonth() + by, Math.min(at.getDate(), last));
    setAt(next < least ? least : next);
  };
  const follow = useRef(false); // the arrow keys move the focus with the day; the month buttons keep it
  const toDay = () => grid.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true });
  useEffect(() => {
    if (follow.current) toDay();
    follow.current = false;
  }, [at]);
  const show = () => { setAt(value); setOpen(true); };
  return <>
    <button ref={button} type="button" className={inline ? 'ak-word' : 'ak-choose'} aria-haspopup="dialog" aria-expanded={open} aria-label={`${label}: ${text}`} onClick={show} onKeyDown={openKeys(show)}>
      <span>{text}</span><Sym name="calendar" size={15} />
    </button>
    {open && (
      <Popover anchor={button.current} onClose={close} onPlaced={toDay} width={292}>
        <div role="dialog" aria-label={label} className="ak-cal">
          <div className="hd">
            <b aria-live="polite">{monthName.format(at)}</b>
            <IconBtn name="back" label="Month before" disabled={first <= least} onClick={() => month(-1)} />
            <IconBtn name="chev" label="Month after" onClick={() => month(1)} />
          </div>
          <div className="wd" aria-hidden="true">{['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => <span key={i}>{d}</span>)}</div>
          <div className="dg" ref={grid} role="group" aria-label={monthName.format(at)}
            onKeyDown={(e) => {
              const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
              if (e.key === 'Tab') return;
              if (!by) return;
              e.preventDefault();
              const next = new Date(at.getFullYear(), at.getMonth(), at.getDate() + by);
              if (next < least) return;
              follow.current = true;
              setAt(next);
            }}>
            {Array.from({ length: lead }, (_, i) => <span key={`e${i}`} />)}
            {Array.from({ length: count }, (_, i) => {
              const d = new Date(at.getFullYear(), at.getMonth(), i + 1);
              const chosen = d.getTime() === day0(value).getTime();
              return (
                <button key={i} type="button" disabled={d < least} tabIndex={i + 1 === at.getDate() ? 0 : -1} aria-label={dayLabel.format(d)} aria-pressed={chosen}
                  onClick={() => { onChange(d); close(); }}>{i + 1}</button>
              );
            })}
          </div>
        </div>
      </Popover>
    )}
  </>;
}

// --- sheets and questions ----------------------------------------------------------------------------
const FOCUSABLE = 'a[href],button:not(:disabled),input:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex="-1"])';
/** A sheet over the page: takes the focus, keeps it, and gives it back. A phone shows it from the bottom. */
export function Sheet({ title, sub, onClose, children, foot, size = 'm', busy, alert, bare, tools }: {
  title: ReactNode; sub?: ReactNode; onClose: () => void; children?: ReactNode; foot?: ReactNode; size?: 's' | 'm' | 'l' | 'xl'; busy?: boolean; alert?: boolean; bare?: boolean; tools?: ReactNode;
}) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  useLayer(() => { if (!busy) onClose(); });
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const el = box.current;
    (el?.querySelector<HTMLElement>('[data-first]') ?? el)?.focus({ preventScroll: true });
    return () => before?.focus?.({ preventScroll: true });
  }, []);
  return portal(<>
    <div className="ak-scrim" aria-hidden="true" onMouseDown={() => { if (!busy && !alert) onClose(); }} />
    <div ref={box} tabIndex={-1} role={alert ? 'alertdialog' : 'dialog'} aria-modal="true" aria-labelledby={`${id}-t`} aria-describedby={sub ? `${id}-s` : undefined} className={`ak-sheet ${size}`}
      onKeyDown={(e) => {
        const el = box.current;
        if (e.key !== 'Tab' || !el || !el.contains(e.target as Node)) return;
        const all = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.getClientRects().length || !x.offsetParent);
        const [head, last] = [all[0], all[all.length - 1]];
        if (e.shiftKey && (document.activeElement === head || document.activeElement === el)) { e.preventDefault(); last?.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); head?.focus(); }
      }}>
      <header className="ak-sh">
        <div><h2 id={`${id}-t`}>{title}</h2>{sub && <p id={`${id}-s`}>{sub}</p>}</div>
        {tools}
        {!alert && <IconBtn name="close" label="Close" disabled={busy} onClick={onClose} />}
      </header>
      {children && <div className={bare ? 'ak-sb bare' : 'ak-sb'}>{children}</div>}
      {foot && <footer className="ak-sf">{foot}</footer>}
    </div>
  </>);
}

/** "Delete this?" The safe answer has the focus; a failure stays in the question. */
export function Confirm({ title, text, action, run, onClose }: { title: string; text: string; action: string; run: () => Promise<unknown>; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await run();
      onClose();
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };
  return (
    <Sheet alert size="s" title={title} sub={text} busy={busy} onClose={onClose}
      foot={<><Btn data-first onClick={onClose} disabled={busy}>Cancel</Btn><Btn danger busy={busy} onClick={() => void go()}>{action}</Btn></>}>
      {error != null && <FormError error={error} />}
    </Sheet>
  );
}

// --- fields --------------------------------------------------------------------------------------------
export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string | null; children: (props: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: true }) => ReactNode }) {
  const id = useId();
  const note = error ?? hint;
  return (
    <div className="ak-field">
      <label htmlFor={id}>{label}</label>
      {children({ id, ...(note ? { 'aria-describedby': `${id}-n` } : {}), ...(error ? { 'aria-invalid': true as const } : {}) })}
      {note && <small id={`${id}-n`} className={error ? 'bad' : undefined} role={error ? 'alert' : undefined}>{note}</small>}
    </div>
  );
}
/** A text area as tall as its text, up to `max` lines. */
export function useGrow(ref: RefObject<HTMLTextAreaElement | null>, value: string, max = 8) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    const line = parseFloat(getComputedStyle(el).lineHeight) || 20;
    el.style.height = `${Math.min(el.scrollHeight, line * max + 24)}px`;
  }, [ref, value, max]);
}
export function FormError({ error }: { error: unknown }) {
  return <p className="ak-fe" role="alert"><Sym name="warning" size={16} />{typeof error === 'string' ? error : errorText(error)}</p>;
}

// --- people ---------------------------------------------------------------------------------------------
export const Face = ({ name, small }: { name: string; small?: boolean }) => <span className={small ? 'ak-face sm' : 'ak-face'} aria-hidden="true">{initials(name, name)}</span>;
/** The Agent's own mark: the app's white square, so it is never taken for a person. */
export const AgentFace = ({ small }: { small?: boolean }) => <span className={small ? 'ak-face agent sm' : 'ak-face agent'} aria-hidden="true"><Icon name="signals" size={small ? 13 : 18} stroke={1.9} /></span>;

// --- severity and the limit scale ------------------------------------------------------------------------
export function Level({ score, size = 20 }: { score: number; size?: number }) {
  return <SevGlyph level={levelOf(score)} size={size} />;
}
/**
 * Where a watched value is against its limit, in the app's own way: a dashed line in the
 * limit's colour with its word, and the value as a white dot. Hours have no severity.
 */
export function LimitScale({ value, limit, hours, name }: { value: number | null; limit: number; hours?: boolean; name: string }) {
  const max = hours ? Math.max(limit * 1.25, (value ?? 0) * 1.1, 1) : 100;
  const at = (n: number) => `${Math.max(0, Math.min(100, (n / max) * 100))}%`;
  const level = SEV[levelOf(limit)];
  const unit = (n: number) => (hours ? `${Math.round(n)} h` : scoreText(n));
  const over = value != null && value >= limit;
  const says = value == null ? `${name} has no value yet. The limit is ${unit(limit)}.`
    : hours ? `${name} last updated ${Math.round(value)} hours ago. The limit is ${Math.round(limit)} hours.`
      : `${name} is at ${scoreText(value)}, ${SEV[levelOf(value)].word}. The limit is ${scoreText(limit)}, ${level.word}.`;
  const side = (p: number) => (p < 12 ? 'l' : p > 88 ? 'r' : '');
  return (
    <div className="ak-scale" role="img" aria-label={says}>
      {value != null && <span className={`nw ${side((value / max) * 100)}`} style={{ left: at(value) }}><b>{unit(value)}</b> {hours ? 'since it updated' : 'now'}</span>}
      <span className="tr"><i style={{ width: value == null ? 0 : at(value) }} /></span>
      <span className={hours ? 'lm h' : 'lm'} style={{ left: at(limit), ...(hours ? {} : { borderColor: level.color }) }} />
      {value != null && <span className={over ? 'dt over' : 'dt'} style={{ left: at(value) }} />}
      <span className={`ll ${side((limit / max) * 100)}`} style={{ left: at(limit) }}>Limit {unit(limit)}{hours ? '' : `, ${level.word}`}</span>
      {(limit / max) * 100 > 22 && <span className="end" style={{ left: 0 }}>0</span>}
      {(limit / max) * 100 < 78 && <span className="end r">{hours ? unit(max) : 100}</span>}
    </div>
  );
}

// --- loading, nothing yet, and failed ----------------------------------------------------------------------
/** Rows the height of the real ones, so nothing moves when they arrive. */
export function SkeletonRows({ rows = 4, lines = 2, label = 'Loading' }: { rows?: number; lines?: 2 | 3; label?: string }) {
  return (
    <div className="grp ak-skel" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={lines === 3 ? 'r three' : 'r'} style={{ opacity: 1 - i * 0.16 }}><i className="d" /><span><i style={{ width: `${62 - (i % 3) * 11}%` }} /><i style={{ width: `${84 - (i % 2) * 17}%` }} />{lines === 3 && <i style={{ width: '38%' }} />}</span></div>
      ))}
    </div>
  );
}
/** What went wrong, in plain words, and one way to try again. */
export function Trouble({ error, retry, title = 'This did not load', compact }: { error: unknown; retry?: () => void; title?: string; compact?: boolean }) {
  return (
    <div className={compact ? 'ak-trouble sm' : 'ak-trouble'} role="alert">
      <Sym name="warning" size={compact ? 18 : 24} />
      <div><b>{title}</b><p>{errorText(error)}</p></div>
      {retry && <Btn onClick={retry}>Try again</Btn>}
    </div>
  );
}
export function Nothing({ icon, title, text, children }: { icon?: SymbolName; title: string; text?: ReactNode; children?: ReactNode }) {
  return <div className="ak-nothing">{icon && <span className="ic"><Sym name={icon} size={26} pen={1.5} /></span>}<h2>{title}</h2>{text && <p>{text}</p>}{children}</div>;
}
