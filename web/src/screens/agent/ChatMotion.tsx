import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { reducedMotion } from '../../lib/motion';
import './chatMotion.css';

const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

function listenMotion(update: () => void) {
  const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  media?.addEventListener('change', update);
  return () => media?.removeEventListener('change', update);
}

export function useReducedMotion() {
  return useSyncExternalStore(listenMotion, reducedMotion);
}

type PillSize = { width: string; height: string; backgroundColor: string };
type PillSnapshot = { size: PillSize; left: string; label: string; content: HTMLElement };

// Only the contents change. Preserve the pill's outline as the two labels crossfade.
export function TypingPill({ label = '' }: { label?: string }) {
  const pill = useRef<HTMLDivElement>(null);
  const before = useRef<PillSnapshot | null>(null);
  const reduced = useReducedMotion();
  useLayoutEffect(() => {
    const el = pill.current!;
    const content = el.firstElementChild as HTMLElement;
    const { width, height } = el.getBoundingClientRect();
    const { paddingLeft, backgroundColor } = getComputedStyle(el);
    const size = { width: width + 'px', height: height + 'px', backgroundColor };
    const previous = before.current;
    before.current = { size, left: paddingLeft, label, content };
    if (!previous || previous.label === label || reduced || !el.animate) return;

    const shift = previous.label && label;
    const ghost = previous.content.cloneNode(true) as HTMLElement;
    ghost.setAttribute('aria-hidden', 'true');
    ghost.classList.add('ag-pill-ghost');
    ghost.style.left = previous.left;
    el.append(ghost);
    const reshape = el.animate([previous.size, size], { duration: 340, easing: EASE });
    const fade = ghost.animate([
      { opacity: 1, transform: 'none' },
      { opacity: 0, transform: shift ? 'translateY(-6px)' : 'none' },
    ], { duration: 200, easing: 'ease-out', fill: 'forwards' });
    fade.onfinish = () => ghost.remove();
    const appear = content.animate([
      { opacity: 0, transform: shift ? 'translateY(6px)' : 'none' },
      { opacity: 1, transform: 'none' },
    ], { duration: 240, delay: 110, easing: EASE, fill: 'backwards' });
    return () => {
      reshape.cancel();
      fade.cancel();
      appear.cancel();
      ghost.remove();
    };
  }, [label, reduced]);

  return <div ref={pill} role="status" aria-label={label || 'Thinking'} className={'ag-pill' + (label ? ' ag-labeled' : '')}>
    <span className="ag-pill-content" key={label} aria-hidden="true">
      {label ? <><i className="ag-status-dot" /><span className="ag-status-label">{label}</span></>
        : <span className="ag-dots"><i /><i /><i /></span>}
    </span>
  </div>;
}

// The assistant API currently returns one complete turn. Only report the actual request.
export function RequestIndicator() {
  const [label, setLabel] = useState('');
  useEffect(() => {
    const open = window.setTimeout(() => setLabel('Asking RiskPredict'), 320);
    const revert = window.setTimeout(() => setLabel(''), 320 + 1400);
    return () => { clearTimeout(open); clearTimeout(revert); };
  }, []);
  return <TypingPill label={label} />;
}

export const bubbleGap = (text: string) => Math.min(1600, 800 + text.trim().length * 14);

export type Arrival = (bubbles: HTMLElement[]) => void;

type Part = { text: string; node: ReactNode };

// Only the incoming group is paced. Interruptions reveal all remaining parts
// immediately, and the full message stays intact in the conversation cache.
export function BubbleGroup({ parts, live, onArrival }: { parts: Part[]; live: boolean; onArrival: Arrival }) {
  const group = useRef<HTMLDivElement>(null);
  const entered = useRef(0);
  const reduced = useReducedMotion();
  const [count, setCount] = useState(live && !reduced ? 1 : Infinity);
  const visible = live && !reduced ? Math.min(count, parts.length) : parts.length;
  const next = parts[visible]?.text;
  useLayoutEffect(() => {
    const bubbles = group.current!.querySelectorAll<HTMLElement>('.ag-bubble');
    if (live && visible > entered.current) onArrival(Array.from(bubbles).slice(entered.current));
    entered.current = visible;
  }, [visible, live, onArrival]);
  useEffect(() => {
    if (!live || reduced) {
      setCount(Infinity);
      return;
    }
    if (next === undefined) return;
    const timer = window.setTimeout(() => setCount(n => n + 1), bubbleGap(next));
    return () => clearTimeout(timer);
  }, [live, reduced, visible, next]);

  return <div className="ag-group" ref={group}>
    {parts.slice(0, visible).map(part => part.node)}
    {next !== undefined && <TypingPill key={visible} />}
  </div>;
}

// For a streaming transport, pass accumulated text. A completed response never
// goes through a simulated typewriter effect.
export function StreamingBubble({ text, complete = false, onUpdate }: { text: string; complete?: boolean; onUpdate: () => void }) {
  const [shown, setShown] = useState(text);
  const latest = useRef(text);
  const frame = useRef<number | null>(null);
  useLayoutEffect(() => {
    latest.current = text;
    if (complete || text === shown || frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      setShown(latest.current);
    });
  }, [text, shown, complete]);
  useLayoutEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);
  const visible = complete ? text : shown;
  useLayoutEffect(() => { if (visible) onUpdate(); }, [visible, onUpdate]);
  if (!visible) return complete ? null : <TypingPill />;
  return <div className={complete ? 'ag-bubble' : 'ag-bubble ag-streaming'}>
    {visible}{!complete && <span className="ag-caret" aria-hidden="true" />}
  </div>;
}
