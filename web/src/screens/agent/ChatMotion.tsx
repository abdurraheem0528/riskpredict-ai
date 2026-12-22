// How the Agent shows that it is working: one quiet line whose words change as the real steps come in
// (docs/contracts/openapi.yaml, AssistantStreamLine). Only the words cross-fade; the line keeps its place.
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { reducedMotion } from '../../lib/motion';
import './chatMotion.css';

const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

function listenMotion(update: () => void) {
  const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  media?.addEventListener('change', update);
  return () => media?.removeEventListener('change', update);
}
export const useReducedMotion = () => useSyncExternalStore(listenMotion, reducedMotion, () => false);

type Before = { width: string; label: string; content: HTMLElement };

/** Three dots until there is something to say, then the step. */
export function Working({ label = '' }: { label?: string }) {
  const pill = useRef<HTMLDivElement>(null);
  const before = useRef<Before | null>(null);
  const reduced = useReducedMotion();
  useLayoutEffect(() => {
    const el = pill.current!;
    const content = el.firstElementChild as HTMLElement;
    const width = `${el.getBoundingClientRect().width}px`;
    const last = before.current;
    before.current = { width, label, content };
    if (!last || last.label === label || reduced || !el.animate) return;
    const ghost = last.content.cloneNode(true) as HTMLElement;
    ghost.classList.add('ag-ghost');
    el.append(ghost);
    const reshape = el.animate([{ width: last.width }, { width }], { duration: 340, easing: EASE });
    const fade = ghost.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-6px)' }], { duration: 200, easing: 'ease-out', fill: 'forwards' });
    fade.onfinish = () => ghost.remove();
    const appear = content.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 240, delay: 110, easing: EASE, fill: 'backwards' });
    return () => {
      reshape.cancel();
      fade.cancel();
      appear.cancel();
      ghost.remove();
    };
  }, [label, reduced]);
  return (
    <div ref={pill} role="status" aria-label={label || 'Thinking'} className="ag-working">
      <span key={label} aria-hidden="true">
        {label ? <><i className="ag-pulse" /><span className="ag-step">{label}</span></> : <span className="ag-dots"><i /><i /><i /></span>}
      </span>
    </div>
  );
}
