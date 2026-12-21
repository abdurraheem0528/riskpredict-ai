import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { bezier, reducedMotion } from '../../lib/motion';
import { useReducedMotion } from './ChatMotion';

const FLY_MS = 460;
const ease = bezier(.22, 1, .36, 1);
const bottom = (el: HTMLElement) => Math.max(0, el.scrollHeight - el.clientHeight);
export const nearBottom = (el: HTMLElement) => bottom(el) - el.scrollTop <= 120;

type Origin = { left: number; centerY: number };

export function useChatMotion(scroll: RefObject<HTMLDivElement | null>, pending: string | null,
  historyId: string | null, failure: string | null) {
  const outgoing = useRef<HTMLDivElement>(null);
  const origin = useRef<Origin | null>(null);
  const sent = useRef<HTMLElement | null>(null);
  const arrival = useRef({ at: -Infinity, count: 0 });
  const pinned = useRef(true);
  const reduced = useReducedMotion();
  const frame = useRef(0);

  const follow = useCallback((smooth = true) => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const el = scroll.current;
      if (!el || !pinned.current) return;
      if (!smooth || reducedMotion() || !el.scrollTo) el.scrollTop = bottom(el);
      else el.scrollTo({ top: bottom(el), behavior: 'smooth' });
    });
  }, [scroll]);

  const onArrival = useCallback((bubbles: HTMLElement[]) => {
    if (!reducedMotion()) {
      const streak = arrival.current;
      const now = performance.now();
      if (now - streak.at >= 400) streak.count = 0;
      streak.at = now;
      for (const bubble of bubbles) {
        bubble.style.setProperty('--ag-delay', streak.count++ * 70 + 'ms');
        bubble.classList.add('ag-enter');
      }
    }
    follow();
  }, [follow]);

  useLayoutEffect(() => () => cancelAnimationFrame(frame.current), []);
  useLayoutEffect(() => {
    // A history load is positioned once. Receiving a chat ID for a new turn
    // must not reset the scroll position of someone reading earlier messages.
    if (!historyId || !scroll.current) return;
    pinned.current = true;
    scroll.current.scrollTop = bottom(scroll.current);
  }, [historyId, scroll]);
  useLayoutEffect(() => { if (failure) follow(); }, [failure, follow]);

  function prepareSend(input: HTMLTextAreaElement) {
    const box = input.form?.getBoundingClientRect();
    origin.current = box?.width ? { left: input.getBoundingClientRect().left, centerY: box.top + box.height / 2 } : null;
    // A very fast reply can otherwise unmount the outgoing row halfway through its flight.
    return origin.current && !reducedMotion() ? new Promise<void>(resolve => window.setTimeout(resolve, FLY_MS)) : undefined;
  }

  useLayoutEffect(() => {
    const el = scroll.current;
    const bubble = outgoing.current;
    if (!el) return;
    if (reduced) {
      el.querySelectorAll<HTMLElement>('.ag-enter').forEach(node => {
        node.classList.remove('ag-enter');
        node.style.removeProperty('--ag-delay');
      });
    }
    if (!pending || !bubble) {
      sent.current = null;
      return;
    }
    // A change of motion preference must not replay a send or pull the reader down.
    if (sent.current === bubble) return;
    sent.current = bubble;
    cancelAnimationFrame(frame.current);
    pinned.current = true;
    const from = el.scrollTop;
    const to = bottom(el);
    if (reduced) {
      el.scrollTop = to;
      return;
    }
    const rect = bubble.getBoundingClientRect();
    const top = rect.top - (to - from);
    const row = bubble.parentElement!;
    const start = origin.current;
    const vars = {
      left: rect.left, top, width: rect.width, height: rect.height,
      x: start ? start.left - rect.left : 0,
      y: start ? start.centerY - top - rect.height / 2 : 12,
    };
    for (const [k, v] of Object.entries(vars)) row.style.setProperty('--ag-' + k, v + 'px');
    row.classList.add('ag-flying');
    const startTime = performance.now();
    let raf = 0;
    const glide = (time: number) => {
      const t = Math.min(1, (time - startTime) / FLY_MS);
      el.scrollTop = from + (to - from) * ease(t);
      if (t < 1) raf = requestAnimationFrame(glide);
      else pinned.current = true;
    };
    if (from !== to) raf = requestAnimationFrame(glide);
    function finish() {
      cancelAnimationFrame(raf);
      row.classList.remove('ag-flying');
      for (const k of Object.keys(vars)) row.style.removeProperty('--ag-' + k);
    }
    const landed = (e: AnimationEvent) => {
      if (e.animationName !== 'ag-fly' || !row.classList.contains('ag-flying')) return;
      finish();
      el.scrollTop = bottom(el);
    };
    bubble.addEventListener('animationend', landed);
    el.addEventListener('wheel', finish, { passive: true });
    el.addEventListener('touchstart', finish, { passive: true });
    window.addEventListener('resize', finish);
    return () => {
      finish();
      bubble.removeEventListener('animationend', landed);
      el.removeEventListener('wheel', finish);
      el.removeEventListener('touchstart', finish);
      window.removeEventListener('resize', finish);
    };
  }, [pending, reduced, scroll]);

  return {
    onArrival, prepareSend, outgoing,
    onScroll: () => { if (scroll.current) pinned.current = nearBottom(scroll.current); },
  };
}
