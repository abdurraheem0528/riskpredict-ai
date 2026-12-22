// The conversation's movement: a question flies from where it was written to its place, an answer rises in, and the
// page follows while the person is at the end of it, never past the question they asked. With reduced motion
// everything is simply there.
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { bezier, reducedMotion } from '../../lib/motion';
import { useReducedMotion } from './ChatMotion';

const FLY_MS = 460;
/** How long after an answer the page still makes room for what loads late: a document's picture, what to ask next. */
const SETTLE_MS = 5000;
const ease = bezier(0.22, 1, 0.36, 1);
const end = (el: HTMLElement) => Math.max(0, el.scrollHeight - el.clientHeight);
export const nearEnd = (el: HTMLElement) => end(el) - el.scrollTop <= 120;

/** `pending` is one value per question on its way, or null. */
export function useChatMotion(scroll: RefObject<HTMLDivElement | null>, pending: number | null) {
  const outgoing = useRef<HTMLDivElement>(null);
  const origin = useRef<{ left: number; middle: number } | null>(null);
  const sent = useRef<HTMLElement | null>(null);
  const streak = useRef({ at: -Infinity, count: 0 });
  const pinned = useRef(true);
  const came = useRef(-Infinity);
  const frame = useRef(0);
  const reduced = useReducedMotion();
  const [away, setAway] = useState(false);

  /** The end of the page, or less: a long answer is read from the question down. */
  const goal = useCallback((el: HTMLElement) => {
    const asked = [...el.querySelectorAll<HTMLElement>('[data-asked]')].at(-1);
    const top = asked ? asked.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 20 : Infinity;
    return Math.max(0, Math.min(end(el), top));
  }, []);
  const follow = useCallback((smooth = true) => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const el = scroll.current;
      if (!el || !pinned.current) return;
      const top = goal(el);
      if (top <= el.scrollTop) return;
      if (!smooth || reducedMotion() || !el.scrollTo) el.scrollTop = top;
      else el.scrollTo({ top, behavior: 'smooth' });
    });
  }, [scroll, goal]);
  const toEnd = useCallback((smooth = true) => {
    const el = scroll.current;
    if (!el) return;
    pinned.current = true;
    if (!smooth || reducedMotion() || !el.scrollTo) el.scrollTop = end(el);
    else el.scrollTo({ top: end(el), behavior: 'smooth' });
  }, [scroll]);

  /** Parts that have just come in, one after the other. */
  const arrive = useCallback((parts: HTMLElement[]) => {
    if (pinned.current) came.current = performance.now();
    if (!reducedMotion()) {
      const s = streak.current;
      const now = performance.now();
      if (now - s.at >= 400) s.count = 0;
      s.at = now;
      for (const part of parts) {
        part.style.setProperty('--ag-delay', `${s.count++ * 70}ms`);
        part.classList.add('ag-enter');
      }
    }
    follow();
  }, [follow]);

  /** Call before the box is cleared. Resolves when the question has landed: a quick answer waits for it. */
  const prepare = useCallback((from: HTMLElement) => {
    const box = (from.closest('form') ?? from).getBoundingClientRect();
    origin.current = box.width ? { left: from.getBoundingClientRect().left, middle: box.top + box.height / 2 } : null;
    return origin.current && !reducedMotion() ? new Promise<void>((resolve) => { setTimeout(resolve, FLY_MS); }) : undefined;
  }, []);

  useLayoutEffect(() => () => cancelAnimationFrame(frame.current), []);
  // An answer goes on growing after it came. The person's own move ends the following: nothing slides away from a click.
  useLayoutEffect(() => {
    const el = scroll.current;
    const thread = el?.firstElementChild;
    if (!el || !thread || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => {
      if (performance.now() - came.current > SETTLE_MS) return;
      pinned.current = true;
      follow();
    });
    const own = () => { came.current = -Infinity; };
    const moves = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;
    watch.observe(thread);
    for (const m of moves) el.addEventListener(m, own, { passive: true });
    return () => { watch.disconnect(); for (const m of moves) el.removeEventListener(m, own); };
  }, [scroll, follow]);
  useLayoutEffect(() => {
    const el = scroll.current;
    const bubble = outgoing.current;
    if (!el) return;
    if (pending === null || !bubble) {
      sent.current = null;
      return;
    }
    // A change of the motion setting must not send it again or pull the reader down.
    if (sent.current === bubble) return;
    sent.current = bubble;
    cancelAnimationFrame(frame.current);
    pinned.current = true;
    const from = el.scrollTop;
    const to = end(el);
    if (reduced) {
      el.scrollTop = to;
      return;
    }
    const rect = bubble.getBoundingClientRect();
    const top = rect.top - (to - from);
    const row = bubble.parentElement!;
    const start = origin.current;
    origin.current = null;
    const place = {
      left: rect.left, top, width: rect.width, height: rect.height,
      x: start ? start.left - rect.left : 0, y: start ? start.middle - top - rect.height / 2 : 12,
    };
    for (const [k, v] of Object.entries(place)) row.style.setProperty(`--ag-${k}`, `${v}px`);
    row.classList.add('ag-flying');
    const began = performance.now();
    let raf = 0;
    const glide = (time: number) => {
      const t = Math.min(1, (time - began) / FLY_MS);
      el.scrollTop = from + (to - from) * ease(t);
      if (t < 1) raf = requestAnimationFrame(glide);
      else pinned.current = true;
    };
    if (from !== to) raf = requestAnimationFrame(glide);
    const finish = () => {
      cancelAnimationFrame(raf);
      row.classList.remove('ag-flying');
      for (const k of Object.keys(place)) row.style.removeProperty(`--ag-${k}`);
    };
    const landed = (e: AnimationEvent) => {
      if (e.animationName !== 'ag-fly' || !row.classList.contains('ag-flying')) return;
      finish();
      el.scrollTop = end(el);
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

  const onScroll = useCallback(() => {
    const el = scroll.current;
    if (!el) return;
    pinned.current = nearEnd(el);
    setAway(end(el) - el.scrollTop > 240);
  }, [scroll]);
  return { outgoing, prepare, arrive, follow, toEnd, onScroll, away };
}
