// Small parts the executive pages share: severity glyphs (a shape per level, so colour is
// never the only cue), arrows, and the ⓘ disclosure that explains a figure.
import { useEffect, useRef, type ReactNode } from 'react';
import type { Level } from '../../lib/format';

export const SEV: Record<Level, { color: string; word: string }> = {
  crit: { color: '#FF4245', word: 'Critical' },
  high: { color: '#FF9230', word: 'High' },
  med: { color: '#FFD600', word: 'Medium' },
  low: { color: '#8E8E93', word: 'Low' },
};

export function SevGlyph({ level, size = 20 }: { level: Level; size?: number }) {
  const c = SEV[level].color;
  return <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" className="sev">
    {level === 'crit' && <><path d="M7 2.5h6l4.5 4.5v6L13 17.5H7L2.5 13V7z" fill={c} /><path d="M10 6.2v4.6M10 13.4h.01" stroke="#fff" strokeWidth="2" strokeLinecap="round" /></>}
    {level === 'high' && <><path d="M10 2.6l8 14H2z" fill={c} stroke={c} strokeWidth="1.5" strokeLinejoin="round" /><path d="M10 7.6v3.8M10 14h.01" stroke="#1c1c1e" strokeWidth="2" strokeLinecap="round" /></>}
    {level === 'med' && <><circle cx="10" cy="10" r="7.5" fill={c} /><path d="M6.6 10h6.8" stroke="#1c1c1e" strokeWidth="2" strokeLinecap="round" /></>}
    {level === 'low' && <circle cx="10" cy="10" r="6.75" fill="none" stroke={c} strokeWidth="1.8" />}
  </svg>;
}

const sym = (d: ReactNode, size: number, sw = 2) =>
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>;
export const Chev = ({ size = 14 }: { size?: number }) => sym(<path d="M8 5l5 5-5 5" />, size);
export const Up = () => sym(<path d="M10 15V5M5.5 9.5L10 5l4.5 4.5" />, 13);
export const Down = () => sym(<path d="M10 5v10M5.5 10.5L10 15l4.5-4.5" />, 13);
export const Info = () => sym(<><circle cx="10" cy="10" r="7.5" /><path d="M10 9v4.5M10 6.5h.01" /></>, 14, 1.7);
export const Clock = () => sym(<><circle cx="10" cy="10" r="7.5" /><path d="M10 6v4.3l2.8 1.7" /></>, 14, 1.7);
export const Late = () => sym(<><path d="M10 3.5a6.5 6.5 0 1 1-6.1 4.3" /><path d="M3.4 3.6v4.4h4.4" /><path d="M10 7v3.4l2.4 1.4" /></>, 14, 1.7);
export const Check = () => sym(<><circle cx="10" cy="10" r="7.5" /><path d="M6.6 10.2l2.3 2.3 4.5-4.5" /></>, 16, 1.7);
export const Cross = () => sym(<><circle cx="10" cy="10" r="7.5" /><path d="M7.3 7.3l5.4 5.4M12.7 7.3l-5.4 5.4" /></>, 16, 1.7);
export const Note = () => sym(<><circle cx="10" cy="10" r="7.5" /><path d="M10 6.2v4.6M10 13.6h.01" /></>, 16, 1.8);

export function Delta({ d, unit = '', better = 'down', text }: { d: number; unit?: string; better?: 'up' | 'down'; text?: string }) {
  if (d === 0) return <span className="md">No change</span>;
  const good = better === 'up' ? d > 0 : d < 0;
  return <span className="md">{d > 0 ? <Up /> : <Down />}{text ?? `${d > 0 ? 'Up' : 'Down'} ${Math.abs(d)}${unit}`}, {good ? 'better' : 'worse'}</span>;
}

/**
 * A term with its definition behind ⓘ. Only one is open at a time; Esc or a click
 * elsewhere closes it and puts focus back on the term.
 */
export function Define({ label, children }: { label: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onToggle = () => {
      if (!el.open) return;
      document.querySelectorAll<HTMLDetailsElement>('details.def[open]').forEach((d) => { if (d !== el) d.open = false; });
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && el.open) {
        el.open = false;
        el.querySelector('summary')?.focus();
      }
    };
    const onClick = (e: MouseEvent) => { if (el.open && !el.contains(e.target as Node)) el.open = false; };
    el.addEventListener('toggle', onToggle);
    document.addEventListener('keydown', onKey);
    document.addEventListener('click', onClick);
    return () => {
      el.removeEventListener('toggle', onToggle);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('click', onClick);
    };
  }, []);
  return <details className="def" ref={ref}>
    <summary>{label} <span className="vh">What this means</span><Info /></summary>
    <p>{children}</p>
  </details>;
}
