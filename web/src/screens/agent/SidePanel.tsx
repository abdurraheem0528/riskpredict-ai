// The panel beside the conversation: a document, or a live page of the app. Wide screens show it beside the
// conversation, which stays usable; narrower ones lay it over the conversation with a way back.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { heard, SIDE_FRAME, tell } from '../../lib/embed';
import { pagePath, sideTitle, type Side } from './side';
import { AgentIcon } from './icons';
import { Btn, Spin } from './views/kit';
import { DocumentPane } from './views/DocumentPane';
import './side.css';

export const BESIDE = '(min-width: 1181px)';
const MIN = 380;
const SHARE = 0.7;
const STEP = 32;
const WIDTH_KEY = 'rp.agent.side';
const PAGE_WAIT_MS = 20_000;

const remembered = () => {
  try {
    return Number(localStorage.getItem(WIDTH_KEY)) || 0;
  } catch {
    return 0;
  }
};

export function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => !!window.matchMedia?.(query).matches);
  useEffect(() => {
    const media = window.matchMedia?.(query);
    if (!media) return;
    const change = () => setOn(media.matches);
    change();
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, [query]);
  return on;
}

/** A page of the app in its own frame. It stays one frame while the person moves about in it. */
function PageFrame({ path, onAt, onLeave, onClose }: { path: string; onAt: (path: string) => void; onLeave: (href: string) => void; onClose: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const at = useRef(path); // where the page says it is
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [load, setLoad] = useState(() => ({ n: 0, path }));
  const ready = useRef(false);
  ready.current = state === 'ready';

  useEffect(() => {
    const message = (e: MessageEvent) => {
      const m = heard(e, frame.current?.contentWindow);
      if (m?.rp === 'side-ready') setState('ready');
      else if (m?.rp === 'side-at') {
        const now = pagePath(m.href);
        if (now && now !== at.current) { at.current = now; onAt(now); }
      } else if (m?.rp === 'agent-go') onLeave(m.href);
      else if (m?.rp === 'side-close') onClose();
    };
    window.addEventListener('message', message);
    return () => window.removeEventListener('message', message);
  }, [onAt, onLeave, onClose]);

  // Asked for another page: the frame goes there itself, or is made anew when it cannot hear yet.
  useEffect(() => {
    if (path === at.current) return;
    at.current = path;
    if (ready.current) tell(frame.current?.contentWindow, { rp: 'side-go', href: path });
    else setLoad((l) => ({ n: l.n + 1, path }));
  }, [path]);

  useEffect(() => {
    if (state !== 'loading') return;
    const t = setTimeout(() => setState('failed'), PAGE_WAIT_MS);
    return () => clearTimeout(t);
  }, [state, load.n]);

  const again = () => { setState('loading'); setLoad((l) => ({ n: l.n + 1, path: at.current })); };
  const src = `${load.path}${load.path.includes('?') ? '&' : '?'}in=agent`;
  return (
    <div className="ag-side-page">
      {state !== 'failed' && <iframe key={load.n} ref={frame} name={SIDE_FRAME} src={src} title={sideTitle({ kind: 'page', path })} />}
      {state === 'loading' && <div className="ag-side-wait" role="status"><Spin size={18} /> Opening the page</div>}
      {state === 'failed' && <div className="ag-side-wait" role="alert"><p>This page did not load.</p><Btn pri onClick={again}>Try again</Btn></div>}
    </div>
  );
}

export function SidePanel({ side, focusNow, onClose, onFull, onAt, onLeave, extra }: {
  side: Side;
  /** A person opened it: focus goes to it. One that opened by itself leaves focus where it is. */
  focusNow: boolean;
  onClose: () => void;
  onFull: () => void;
  onAt: (path: string) => void;
  onLeave: (href: string) => void;
  extra?: ReactNode;
}) {
  const beside = useMedia(BESIDE);
  const panel = useRef<HTMLElement>(null);
  const head = useRef<HTMLHeadingElement>(null);
  const [space, setSpace] = useState(0);
  const [width, setWidth] = useState(remembered);
  const [dragging, setDragging] = useState(false);

  useLayoutEffect(() => {
    const parent = panel.current?.parentElement;
    if (!parent) return;
    const measure = () => setSpace(parent.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    watch.observe(parent);
    return () => watch.disconnect();
  }, []);
  useEffect(() => { if (focusNow) head.current?.focus({ preventScroll: true }); }, [focusNow, side.kind]);

  const max = Math.max(MIN, Math.round((space || 1100) * SHARE));
  const now = Math.min(max, Math.max(MIN, width || Math.round((space || 1100) * 0.5)));
  const keep = (w: number) => {
    const next = Math.min(max, Math.max(MIN, Math.round(w)));
    setWidth(next);
    try { localStorage.setItem(WIDTH_KEY, String(next)); } catch { /* this visit only */ }
  };
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging || !panel.current) return;
    keep(panel.current.getBoundingClientRect().right - e.clientX);
  };
  const keys = (e: KeyboardEvent) => {
    const to = e.key === 'ArrowLeft' ? now + STEP : e.key === 'ArrowRight' ? now - STEP : e.key === 'Home' ? max : e.key === 'End' ? MIN : null;
    if (to === null) return;
    e.preventDefault();
    keep(to);
  };

  return (
    <aside ref={panel} className={`ag-side${dragging ? ' dragging' : ''}`} aria-label={`${sideTitle(side)}, beside the conversation`}
      style={beside ? ({ '--side': `${now}px` } as CSSProperties) : undefined}>
      {beside && <div className="ag-side-edge" role="separator" aria-orientation="vertical" aria-label="Width of the panel" tabIndex={0}
        aria-valuemin={MIN} aria-valuemax={max} aria-valuenow={now} onKeyDown={keys}
        onPointerDown={(e) => { e.preventDefault(); e.currentTarget.setPointerCapture?.(e.pointerId); setDragging(true); }}
        onPointerMove={drag} onPointerUp={() => setDragging(false)} onPointerCancel={() => setDragging(false)} />}
      <header className="ag-side-head">
        {!beside && <button type="button" className="ag-side-back" onClick={onClose}><AgentIcon name="arrowleft" size={18} />Back</button>}
        <h2 ref={head} tabIndex={-1}>{sideTitle(side)}</h2>
        {extra}
        <button type="button" className="ag-side-full" onClick={onFull}>Open full page</button>
        {beside && <button type="button" className="hib" aria-label="Close" title="Close (Esc)" onClick={onClose}><AgentIcon name="close" size={18} /></button>}
      </header>
      {side.kind === 'doc' ? <div className="hxp agv docs ag-side-doc" key={side.id}><div className="ak-side"><DocumentPane id={side.id} /></div></div>
        : <PageFrame path={side.path} onAt={onAt} onLeave={onLeave} onClose={onClose} />}
    </aside>
  );
}
