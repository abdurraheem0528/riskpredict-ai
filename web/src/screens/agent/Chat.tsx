// The conversation (docs/agent.md): the person's messages on the right, the Agent's short messages and cards on the
// left, what it is doing while it works, and the box to write in. A new chat begins with Welcome.tsx. The questions
// themselves are kept in conversations.ts, so leaving this screen stops nothing.
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { ApiError, errorText } from '../../api/errors';
import type { ChatDetail } from '../../assistant/api';
import { useSession } from '../../app/Session';
import { Link, navigate, useLocation } from '../../lib/router';
import { useAgentHome } from './api';
import { Working } from './ChatMotion';
import { Composer, type ComposerHandle } from './Composer';
import { useFollowUps, useRun, type Conversations, type Run } from './conversations';
import { AgentIcon } from './icons';
import { Answer, Question } from './Message';
import { chatTo } from './place';
import { useChatMotion } from './useChatMotion';
import { Btn } from './views/kit';
import { stamp } from './views/words';
import { stopSpeaking } from './voice';
import { Welcome } from './Welcome';
import './chat.css';

const EARLIER = 3;
const PAUSE_MS = 15 * 60_000; // after this long, the next message says when it is

/** The steps so far, the present one last and alive. They are the assistant's real tool calls. */
function Progress({ run }: { run: Run }) {
  const now = run.state === 'looking' ? 'The connection dropped. Looking for the answer' : run.steps.at(-1)?.label;
  const done = run.state === 'looking' ? run.steps : run.steps.slice(0, -1);
  const hidden = done.length - EARLIER;
  return (
    <div className="ag-progress">
      {done.length > 0 && (
        <ul aria-label="Done">
          {hidden > 0 && <li className="ag-earlier">{hidden} earlier {hidden === 1 ? 'step' : 'steps'}</li>}
          {done.slice(-EARLIER).map((s, i) => <li key={`${done.length - EARLIER + i}:${s.label}`}><AgentIcon name="check" size={15} stroke={2} />{s.label}</li>)}
        </ul>
      )}
      <Working label={now} />
    </div>
  );
}

function Seconds({ until, children }: { until: number; children: (left: number) => React.ReactNode }) {
  const [now, setNow] = useState(() => Date.now());
  const left = Math.max(0, Math.ceil((until - now) / 1000));
  useEffect(() => {
    if (!left) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [left]);
  return children(left);
}

/** A question that got no answer. It is also back in the box. */
function Unanswered({ run, retry }: { run: Run; retry: () => void }) {
  const stopped = run.state === 'stopped';
  return (
    <div className="ag-unanswered" role={stopped ? 'status' : 'alert'}>
      {!stopped && <span className="ag-warn"><AgentIcon name="warning" /></span>}
      <p><b>{stopped ? 'You stopped this' : 'No answer yet'}</b><span>{stopped ? 'If it was already finished, it will still show here.' : run.problem}</span></p>
      <Seconds until={run.until ?? 0}>{(left) => <Btn disabled={left > 0} onClick={retry}>{left > 90 ? 'Try again later' : left ? `Try again in ${left} s` : stopped ? 'Ask again' : 'Try again'}</Btn>}</Seconds>
    </div>
  );
}

/** When the column narrows or widens (the panel beside it), the same words stay where the eyes are. */
function useKeepPlace(scroll: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const el = scroll.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let width = el.clientWidth;
    let mark: { node: Element; off: number } | 'end' | null = null;
    const note = () => {
      if (el.clientWidth !== width) return; // mid-change: keep what was noted before it
      if (el.scrollHeight - el.clientHeight - el.scrollTop <= 8) { mark = 'end'; return; }
      const top = el.getBoundingClientRect().top;
      const node = [...(el.firstElementChild?.children ?? [])].find((n) => n.getBoundingClientRect().bottom > top + 8);
      mark = node ? { node, off: node.getBoundingClientRect().top - top } : null;
    };
    const keep = () => {
      if (el.clientWidth !== width) {
        width = el.clientWidth;
        if (mark === 'end') el.scrollTop = el.scrollHeight;
        else if (mark?.node.isConnected) el.scrollTop += mark.node.getBoundingClientRect().top - el.getBoundingClientRect().top - mark.off;
      }
      note();
    };
    const watch = new ResizeObserver(keep);
    watch.observe(el);
    el.addEventListener('scroll', note, { passive: true });
    return () => { watch.disconnect(); el.removeEventListener('scroll', note); };
  }, [scroll]);
}

export function Chat({ talk, chat, id, thread, onAnswer }: {
  talk: Conversations; chat: string; id: string | null; thread: UseQueryResult<ChatDetail>;
  /** An answer has just arrived. */
  onAnswer?: (m: ChatDetail['messages'][number]) => void;
}) {
  const { workspace } = useSession();
  const run = useRun(talk, chat);
  const follow = useFollowUps(talk, chat);
  const scroll = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const box = useRef<ComposerHandle>(null);
  const going = run?.state === 'working' || run?.state === 'looking';
  const motion = useChatMotion(scroll, run?.state === 'working' ? run.at : null);
  const { follow: keepUp, toEnd } = motion;
  const messages = id ? thread.data?.messages ?? [] : [];
  const loading = !!id && !thread.data && thread.isPending;
  const lost = !!id && !thread.data && thread.isError;
  const blank = !id && !run;
  useKeepPlace(scroll);
  // A search result leads to the message that holds the words: it is scrolled to and marked for a moment.
  const found = useLocation().query.get('m');
  const loaded = !!thread.data;
  useEffect(() => {
    if (!found || !id || !loaded) return;
    const frame = requestAnimationFrame(() => {
      const el = scroll.current?.querySelector<HTMLElement>(`[data-m="${CSS.escape(found)}"]`);
      if (el) {
        el.scrollIntoView({ block: 'center' });
        el.classList.add('ag-found');
        setTimeout(() => el.classList.remove('ag-found'), 2400);
      }
      navigate(chatTo(id), { replace: true, keepState: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [found, id, loaded]);
  const last = messages.at(-1);
  useEffect(() => { if (last?.role === 'assistant' && talk.arrived === last.id) onAnswer?.(last); }, [last, talk, onAnswer]);

  // The Agent speaks first in a new chat, and the chat then begins with what it said.
  const opening = useAgentHome(workspace.id).data?.opening;
  useEffect(() => { talk.opening = opening?.messages.length ? { text: opening.messages.join('\n---\n'), links: opening.links } : null; }, [talk, opening]);

  useEffect(() => talk.show(chat), [talk, chat]);
  useEffect(() => () => stopSpeaking(), []);
  // The box lies over the end of the conversation. The thread keeps that much room, also while the box grows.
  useLayoutEffect(() => {
    const el = scroll.current;
    const f = foot.current;
    if (!el || !f) return;
    const fit = () => {
      const atEnd = el.scrollHeight - el.clientHeight - el.scrollTop < 8;
      el.parentElement!.style.setProperty('--ag-foot', `${f.offsetHeight}px`);
      if (atEnd) el.scrollTop = el.scrollHeight;
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(fit);
    watch.observe(f);
    return () => watch.disconnect();
  }, []);
  // A conversation opens at its end, once. One that began here is already in place.
  const placed = useRef(!id);
  useLayoutEffect(() => {
    if (placed.current || !thread.data) return;
    placed.current = true;
    toEnd(false);
  }, [thread.data, toEnd]);
  const shape = `${run?.state}:${run?.steps.length}`;
  useEffect(() => { if (run) keepUp(); }, [shape, run, keepUp]);

  const say = useCallback((text: string, from: HTMLElement) => {
    talk.say(chat, text, motion.prepare(from));
    box.current?.focus();
  }, [talk, chat, motion.prepare]); // eslint-disable-line react-hooks/exhaustive-deps

  // Files can be dropped anywhere on the conversation.
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const files = (e: DragEvent) => e.dataTransfer.types.includes('Files');
  const drop = {
    onDragEnter: (e: DragEvent) => { if (files(e)) { e.preventDefault(); depth.current++; setOver(true); } },
    onDragOver: (e: DragEvent) => { if (files(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } },
    onDragLeave: (e: DragEvent) => { if (files(e) && --depth.current <= 0) { depth.current = 0; setOver(false); } },
    onDrop: (e: DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      depth.current = 0;
      setOver(false);
      box.current?.attach([...e.dataTransfer.files]);
      box.current?.focus();
    },
  };

  const [came] = useState(() => new Date());
  let before = 0;
  const late = (at: string | number | Date) => {
    const t = new Date(at).getTime();
    const gap = t - before;
    before = t;
    return gap >= PAUSE_MS;
  };
  const newest = messages.at(-1);
  const lastAsked = messages.findLastIndex((m) => m.role === 'user');
  return (
    <div className="ag-chatpage" {...drop}>
      <div className="ag-scroll" data-scroll ref={scroll} onScroll={motion.onScroll}>
        <div className={`ag-thread${id ? '' : ' ag-fresh'}`} role="log" aria-label="Conversation" aria-live="polite" aria-busy={going}>
          {!id && (!run || run.opening) && <><p className="ag-day">{stamp(came)}</p><Welcome began={run?.opening} onSay={say} /></>}
          {loading && <div className="ag-loading" role="status" aria-label="Opening the chat"><i /><i /><i /><i /></div>}
          {lost && (
            <div className="ag-lost">
              <h2>{thread.error instanceof ApiError && thread.error.status === 404 ? 'That chat is no longer there' : 'This chat did not open'}</h2>
              {thread.error instanceof ApiError && thread.error.status === 404 ? <Btn pri onClick={() => navigate('/agent', { replace: true })}>New chat</Btn>
                : <><p>{errorText(thread.error)}</p><Btn pri onClick={() => void thread.refetch()}>Try again</Btn></>}
            </div>
          )}
          {!!id && thread.data?.branched_from && <p className="ag-day ag-branched">Branched from <Link to={chatTo(thread.data.branched_from.id)}>{thread.data.branched_from.title}</Link></p>}
          {messages.map((m, i) => {
            return (
              <Fragment key={m.id}>
                {late(m.created_at) && <p className="ag-day">{stamp(m.created_at)}</p>}
                {m.role === 'user' ? <Question id={m.id} text={m.text} files={m.files} asked={i === lastAsked && !run} />
                  : <Answer m={m} ws={workspace.id} chat={chat} arriving={talk.arrived === m.id} onArrive={motion.arrive} />}
              </Fragment>
            );
          })}
          {run && (
            <>
              {id && late(run.at) && <p className="ag-day">{stamp(new Date(run.at))}</p>}
              <Question ref={motion.outgoing} text={run.text} files={run.files.map((f) => ({ id: f.key, name: f.name }))} asked />
              {going ? <Progress run={run} /> : <Unanswered run={run} retry={() => talk.retry(chat)} />}
            </>
          )}
          {!run && !!follow?.length && messages.at(-1)?.role === 'assistant' && (
            <ul className="ag-follow" aria-label="Ask next">
              {follow.map((s) => <li key={s}><button type="button" className="gc-btn" onClick={(e) => say(s, e.currentTarget)}>{s}</button></li>)}
            </ul>
          )}
        </div>
      </div>
      <div className="ag-foot" ref={foot}>
        {motion.away && !blank && <button type="button" className="ag-end" aria-label="To the latest message" title="To the latest message" onClick={() => toEnd()}><AgentIcon name="arrowdown" size={18} stroke={2} /></button>}
        <Composer ref={box} talk={talk} chat={chat} blocked={loading || lost} prepare={motion.prepare}
          answer={newest?.role === 'assistant' ? newest : null} />
      </div>
      {over && <div className="ag-drop" aria-hidden="true"><span><AgentIcon name="attach" size={22} />Drop files to attach them</span></div>}
    </div>
  );
}
