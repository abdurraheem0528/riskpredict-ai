// The box a channel is written in. It grows, Enter sends, Shift+Enter starts a line, "@" offers RiskPredict
// and then the people in the channel, and "+" shares a document. What is typed stays until it is sent.
import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import type { Person } from '../api';
import { draftOf, keepDraft } from './channelData';
import { AgentFace, Face, IconBtn, Sym, useGrow } from './kit';

export type ComposerHandle = { write: (text: string) => void; text: () => string; clear: () => void };
type Offer = { id: string; name: string; note?: string };
const AGENT: Offer = { id: 'agent', name: 'RiskPredict', note: 'Answers here, for everyone in the channel' };
/** "@" and what follows it, just before the caret. */
const AT = /(^|\s)@([^\s@]{0,30})$/;

export function ChannelComposer({ draft, label, placeholder, people, onSend, onShare, ref }: {
  /** Where the unsent text is kept. */
  draft: string; label: string; placeholder: string; people: Person[];
  onSend: (body: string) => void; onShare: () => void; ref?: Ref<ComposerHandle>;
}) {
  const id = useId();
  const area = useRef<HTMLTextAreaElement>(null);
  const [value, setValue] = useState(() => draftOf(draft));
  const [caret, setCaret] = useState(value.length);
  const [on, setOn] = useState(0);
  const [shut, setShut] = useState<number | null>(null); // the "@" the menu was closed on
  const next = useRef<number | null>(null);
  useGrow(area, value, 8);

  const change = (text: string, at = text.length) => {
    setValue(text);
    setCaret(at);
    setOn(0);
    keepDraft(draft, text);
  };
  useImperativeHandle(ref, () => ({
    write(text) {
      next.current = text.length;
      change(text);
      area.current?.focus();
    },
    text: () => value,
    clear: () => change(''),
  }));
  useEffect(() => {
    if (next.current === null) return;
    area.current?.setSelectionRange(next.current, next.current);
    next.current = null;
  }, [value]);

  const found = AT.exec(value.slice(0, caret));
  const at = found ? found.index + found[1].length : -1;
  const q = found?.[2].toLowerCase() ?? '';
  const offers = found && shut !== at
    ? [AGENT, ...(people as Offer[])].filter((p) => p.name.toLowerCase().startsWith(q) || p.name.toLowerCase().split(' ').some((w) => w.startsWith(q)))
    : [];
  const active = Math.min(on, offers.length - 1);
  const pick = (o: Offer) => {
    const head = `${value.slice(0, at)}@${o.name} `;
    next.current = head.length;
    change(head + value.slice(caret).replace(/^ /, ''), head.length);
    area.current?.focus();
  };
  const ready = value.trim().length > 0;
  const send = () => {
    if (!ready) return;
    onSend(value.trim());
    change('');
    area.current?.focus();
  };

  // The box lies over the end of the posts, so they keep as much room below them as it is tall (--cc-foot).
  const foot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = foot.current;
    const column = el?.parentElement;
    if (!el || !column) return;
    const fit = () => column.style.setProperty('--cc-foot', `${el.offsetHeight}px`);
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  return (
    <div className="cc" ref={foot}>
      {offers.length > 0 && (
        <div className="cc-at" id={`${id}-at`} role="listbox" aria-label="Mention">
          {offers.map((o, i) => (
            <div key={o.id} id={`${id}-${i}`} role="option" aria-selected={i === active} className="ak-mi" data-on={i === active}
              onMouseDown={(e) => e.preventDefault()} onMouseMove={() => i !== active && setOn(i)} onClick={() => pick(o)}>
              {o.id === AGENT.id ? <AgentFace small /> : <Face name={o.name} small />}
              <span className="mi-tx"><b>{o.name}</b>{o.note && <small>{o.note}</small>}</span>
            </div>
          ))}
        </div>
      )}
      <div className="cc-box" onClick={(e) => { if (e.target === e.currentTarget) area.current?.focus(); }}>
        <IconBtn name="plus" size={20} className="cc-plus" label="Share a document" onClick={onShare} />
        <textarea ref={area} rows={1} maxLength={4000} value={value} placeholder={placeholder} aria-label={label}
          aria-autocomplete="list" aria-controls={offers.length ? `${id}-at` : undefined} aria-activedescendant={offers.length ? `${id}-${active}` : undefined}
          onChange={(e) => { setShut(null); change(e.target.value, e.target.selectionStart); }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onBlur={() => setShut(at)} onFocus={() => setShut(null)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (offers.length) {
              if (e.key === 'ArrowDown') { e.preventDefault(); return setOn((active + 1) % offers.length); }
              if (e.key === 'ArrowUp') { e.preventDefault(); return setOn((active - 1 + offers.length) % offers.length); }
              if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey)) { e.preventDefault(); return pick(offers[active]); }
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); return setShut(at); }
            }
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
          }} />
        <button type="button" className={ready ? 'cc-send on' : 'cc-send'} aria-label="Send" title="Send" aria-disabled={!ready} onClick={send}><Sym name="up" size={18} pen={2.4} /></button>
      </div>
    </div>
  );
}
