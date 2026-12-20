// The assistant beside the globe (on /): the briefing, then the conversation, suggestions and
// the composer; the history of chats in place of the log. The engine decides, the assistant
// explains: every number here comes from the briefing's fields and the cards the server builds,
// never from the reply's text. No streaming, no typing effect, no avatars.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { usePanelEscape } from '../app/usePanelEscape';
import { useSession } from '../app/Session';
import { useDismiss } from '../app/TopBar';
import { ApiError, errorText } from '../api/errors';
import { ago, plural } from '../lib/format';
import { Link, navigate, useLocation } from '../lib/router';
import { Icon } from '../ui/Icon';
import { ErrorState } from '../ui/parts';
import { Grab } from '../ui/Grab';
import { useNow } from '../live/LiveDot';
import { CardView } from './cards';
import { MAX_TEXT, ask, deleteChat, getChat, useBriefing, useChats, type Briefing, type Focus, type Message, type ScenarioCard } from './api';
import { openInterests } from './interests';
import { ReplyText } from './text';
import './rm-assistant-states.css';
import './rm-assistant-conversation.css';

/** What a message asks the globe to show; a scenario card turns on the what-if map state. */
export type Applied = { focus: Focus; scenario: ScenarioCard | null };

type Entry =
  | { k: 'user'; id: string; text: string }
  | { k: 'bot'; id: string; msg: Message }
  | { k: 'note'; id: string; text: string; retryQuestion?: string };

const NETWORK = 'Couldn’t reach RiskPredict. Check your connection and try again.';
// A failed HTTP request alone doesn't prove the whole device is offline.
const subscribeNetwork = (notify: () => void) => {
  window.addEventListener('online', notify);
  window.addEventListener('offline', notify);
  return () => { window.removeEventListener('online', notify); window.removeEventListener('offline', notify); };
};
const networkOnline = () => navigator.onLine;
const SLOW_MS = 10_000;
const UNDO_MS = 5_000;
let seq = 0;
const nextId = () => `local-${++seq}`;

/** "18 risks touch Atlas. All are Low." → ["18 risks touch Atlas.", "All are Low."] */
export function splitHeadline(h: string): [string, string] {
  const m = /^(.+?[.!?])\s+(.+)$/s.exec(h.trim());
  return m ? [m[1], m[2]] : [h.trim(), ''];
}

/** The briefing's sources as tokens: "3 news reports", "Suppliers sheet". */
export function sourceTokens(s: Briefing['sources']): string[] {
  const out: string[] = [];
  if (s.reports > 0) out.push(plural(s.reports, 'news report'));
  if (s.signals > 0) out.push(plural(s.signals, 'market signal'));
  for (const sh of s.sheets) out.push(/\bsheet$/i.test(sh.name) ? sh.name : `${sh.name} sheet`);
  return out;
}

export function messageApplied(m: Pick<Message, 'cards' | 'focus'>): Applied | null {
  const scenario = (m.cards ?? []).find((c): c is ScenarioCard => c.kind === 'scenario' && c.status === 'completed') ?? null;
  const f = m.focus;
  const empty = !f || (!f.countries.length && !f.ports.length && !f.chokepoints.length && !f.entity_ids.length && !f.risk_ids.length);
  if (empty && !scenario) return null;
  return { focus: f ?? { countries: [], ports: [], chokepoints: [], entity_ids: [], risk_ids: [] }, scenario };
}

const dismissKey = (ws: string) => `rp.interests-hint.${ws}`;

/** A suggestion's icon in the opening list, from what it asks. */
export function suggestionIcon(s: string): 'info' | 'scenarios' | 'sources' | 'search' {
  if (/^(why|explain|how)\b/i.test(s)) return 'info';
  if (/what if|closes|stays closed|scenario/i.test(s)) return 'scenarios';
  if (/data|source|feed/i.test(s)) return 'sources';
  return 'search';
}

export function ChatPanel({ onApply, hasEntities }: { onApply: (a: Applied | null) => void; hasEntities: boolean }) {
  const { workspace, stream, user } = useSession();
  const ws = workspace.id;
  const online = useSyncExternalStore(subscribeNetwork, networkOnline);
  const briefing = useBriefing(ws);
  const [view, setView] = useState<'chat' | 'history'>('chat');
  // Only keep drafts in memory. The query client is cleared at sign-out.
  const qc = useQueryClient();
  const key = useMemo(() => ['assistant-view', user.id, ws], [user.id, ws]);
  type Saved = { entries: Entry[]; chatId: string | null; drafts: Map<string | null, string>; closed: boolean; brief: boolean };
  const [saved] = useState(() => qc.getQueryData<Saved>(key));
  // Reload just the saved thread on a dashboard refresh. Keep message text
  // and drafts out of browser history and avoid resuming across accounts.
  const [restore] = useState<string | null>(() => {
    const state = window.history.state?.assistant;
    return !saved && state?.ws === ws && state.user === user.id && typeof state.id === 'string' &&
      !new URLSearchParams(location.search).has('ask') ? state.id : null;
  });
  const [restoring, setRestoring] = useState(!!restore);
  const [entries, setEntries] = useState<Entry[]>(saved?.entries ?? []);
  const [chatId, setChatId] = useState<string | null>(saved?.chatId ?? null);
  const drafts = useRef(new Map(saved?.drafts));
  const [draft, setDraft] = useState(() => saved?.drafts.get(saved.chatId) ?? '');
  const [pending, setPending] = useState<{ ctrl: AbortController; at: number } | null>(null);
  const [slow, setSlow] = useState(false);
  const [until, setUntil] = useState<number | null>(null);
  const [follow, setFollow] = useState<string[] | null>(null);
  const [full, setFull] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const refocus = useRef(false);
  // The briefing is open at rest, as on the boards (RM-Home); a new chat starts from the suggestions.
  const [brief, setBrief] = useState(saved?.brief ?? true);
  const [closed, setClosed] = useState(saved?.closed ?? false);
  const minimize = () => { setFull(false); setClosed(true); };
  usePanelEscape(!closed, minimize);
  useEffect(() => {
    if (draft) drafts.current.set(chatId, draft);
    else drafts.current.delete(chatId);
    if (!pending) qc.setQueryData<Saved>(key, { entries, chatId, drafts: new Map(drafts.current), closed, brief });
  }, [qc, key, entries, chatId, draft, pending, closed, brief]);
  const log = useRef<HTMLDivElement>(null);
  const chatLoad = useRef<AbortController | null>(null);
  const [faded, setFaded] = useState(false);
  const applyRef = useRef(onApply);
  useEffect(() => {
    applyRef.current = onApply;
  });

  // Live: when risks change, a fresh briefing, but only while nothing has been asked yet
  // (an active conversation never contains a stale briefing).
  const onBriefing = !restoring && brief && entries.length === 0 && view === 'chat';
  const onBriefingRef = useRef(onBriefing);
  useEffect(() => {
    onBriefingRef.current = onBriefing;
  });
  useEffect(
    () =>
      qc.getQueryCache().subscribe((e) => {
        if (e.type !== 'updated' || e.action.type !== 'invalidate') return;
        const k = e.query.queryKey;
        if (k[0] === ws && k[1] === 'risks' && onBriefingRef.current) void qc.invalidateQueries({ queryKey: [ws, 'briefing'] });
      }),
    [qc, ws],
  );

  // "Checking your data…", and after 10 s the free plan's note.
  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => setSlow(true), Math.max(0, SLOW_MS - (Date.now() - pending.at)));
    return () => {
      clearTimeout(t);
      setSlow(false);
    };
  }, [pending]);

  // A Retry-After countdown: send is off until it ends.
  const now = useTicker(until);
  const wait = until ? Math.max(0, Math.ceil((until - now) / 1000)) : 0;
  useEffect(() => {
    if (until && wait === 0) setUntil(null);
  }, [until, wait]);

  useEffect(() => {
    if (restoring) return;
    const assistant = chatId ? { ws, user: user.id, id: chatId } : null;
    window.history.replaceState({ ...window.history.state, assistant }, '');
  }, [restoring, ws, user.id, chatId]);

  // The log follows the conversation; the top fades once it scrolls.
  useEffect(() => {
    const el = log.current;
    if (el && entries.length) el.scrollTop = el.scrollHeight;
  }, [entries.length, pending, closed, view]);

  const send = useCallback(
    (raw: string, retry = false) => {
      const text = raw.trim().slice(0, MAX_TEXT);
      if (!text || pending || until) return;
      refocus.current = true; // sending puts the cursor in the box (below), wherever the box lands
      const ctrl = new AbortController();
      // Retrying a failed turn keeps its question in place and removes the old error.
      // A separately edited draft belongs to the user, even while retry is in flight.
      const user: Entry = { k: 'user', id: nextId(), text };
      setEntries((es) => {
        const last = es.at(-1);
        return last?.k === 'note' && last.retryQuestion === text
          ? es.slice(0, -1) : [...es, user];
      });
      setDraft((d) => retry && d.trim() !== text ? d : '');
      setFollow(null);
      setPending({ ctrl, at: Date.now() });
      ask(ws, text, chatId, ctrl.signal).then(
        (turn) => {
          if (ctrl.signal.aborted) return;
          setPending(null);
          if (!chatId) drafts.current.delete(null);
          setChatId(turn.chat_id);
          setEntries((es) => [...es, { k: 'bot', id: turn.assistant_message.id, msg: turn.assistant_message }]);
          setFollow(turn.assistant_message.suggestions.slice(0, 3));
          const a = messageApplied(turn.assistant_message);
          if (a) applyRef.current(a);
        },
        (e: unknown) => {
          if (ctrl.signal.aborted) return;
          setPending(null);
          let line = errorText(e);
          let retryQuestion: string | undefined;
          if (e instanceof ApiError) {
            if (e.code === 'network') line = NETWORK;
            else if ((e.code === 'assistant_unavailable' || e.code === 'rate_limited') && e.detail) line = e.detail;
            if (e.code === 'assistant_unavailable' || e.code === 'rate_limited' || e.code === 'network') {
              retryQuestion = text;
              setDraft((d) => d || text);
            }
            if (e.retryAfter && (e.code === 'rate_limited' || e.code === 'assistant_unavailable')) setUntil(Date.now() + e.retryAfter * 1000);
          }
          setEntries((es) => [...es, { k: 'note', id: nextId(), text: line, retryQuestion }]);
        },
      );
      input.current?.focus();
    },
    [ws, chatId, pending, until],
  );

  // The Ask tab's marker opens the composer without sending a message. A question
  // explicitly passed by another screen is sent once and removed from the address.
  const incoming = useLocation().query.get('ask');
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (!incoming) { asked.current = null; return; }
    if (asked.current === incoming) return;
    asked.current = incoming;
    setClosed(false);
    if (incoming === '1') {
      setView('chat');
      requestAnimationFrame(() => input.current?.focus());
      return;
    }
    const url = new URL(window.location.href);
    url.searchParams.delete('ask');
    navigate(url.pathname + url.search + url.hash, { replace: true });
    send(incoming);
  }, [incoming, send]);

  const reset = useCallback(() => {
    chatLoad.current?.abort();
    setRestoring(false);
    pending?.ctrl.abort();
    setPending(null);
    setEntries([]);
    setChatId(null);
    setDraft(drafts.current.get(null) ?? '');
    setFollow(null);
    setView('chat');
    setBrief(false);
    applyRef.current(null);
  }, [pending]);

  // New chat or switching workspace: a clean slate.
  useEffect(() => () => {
    chatLoad.current?.abort();
    applyRef.current(null);
  }, []);

  const open = useCallback(async (id: string, resume = false) => {
    chatLoad.current?.abort();
    const ctrl = new AbortController();
    chatLoad.current = ctrl;
    pending?.ctrl.abort();
    setPending(null);
    try {
      const chat = await getChat(ws, id, ctrl.signal);
      if (ctrl.signal.aborted) return;
      setChatId(chat.id);
      setDraft(drafts.current.get(chat.id) ?? '');
      setEntries(chat.messages.map((m): Entry => (m.role === 'user' ? { k: 'user', id: m.id, text: m.text } : { k: 'bot', id: m.id, msg: m })));
      const replies = chat.messages.filter((m) => m.role === 'assistant');
      setFollow(null); // the history endpoint does not return follow-up suggestions
      setView('chat');
      const last = [...replies].reverse().find((m) => messageApplied(m));
      applyRef.current(last ? messageApplied(last) : null);
      if (!resume) requestAnimationFrame(() => input.current?.focus());
    } catch (e) {
      if (ctrl.signal.aborted || resume) return;
      setView('chat');
      setEntries([{ k: 'note', id: nextId(), text: e instanceof ApiError && e.code === 'not_found' ? 'That chat is no longer there.' : errorText(e) }]);
    } finally {
      if (!ctrl.signal.aborted) setRestoring(false);
    }
  }, [ws, pending]);

  useEffect(() => {
    if (restore && restoring) void open(restore, true);
  }, [restore, restoring, open]);

  const b = briefing.data;
  const suggestions = (follow ?? (entries.length === 0 ? (b?.suggestions ?? []) : [])).slice(0, 3);
  const disabled = restoring || !!pending || !!until;
  const canSend = !!draft.trim() && !disabled;

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send(draft);
    }
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    send(draft);
  };

  // Before anything is asked the card is small, like a search: its title, the question box, and a
  // short list (today's briefing, then the suggested questions). The briefing or a conversation
  // opens the full panel, with the box at the foot.
  const start = view === 'chat' && entries.length === 0 && !pending && !brief;
  // The first question moves the box from the top to the foot: keep the cursor in it.
  useEffect(() => {
    if (!start && refocus.current) input.current?.focus();
    refocus.current = false;
  }, [start]);
  const sugg = (
    view === 'chat' && (suggestions.length > 0 || start) && !pending && (
        <div className={`csugg${start ? ' rows' : ''}`} role="group" aria-label={entries.length ? 'Follow-up questions' : 'Suggestions'}>
          {start && (
            <button type="button" className="csug" onClick={() => setBrief(true)}><Icon name="signals" size={18} stroke={1.75} />Brief me on today’s risks</button>
          )}
          {suggestions.map((s) => (
            <button key={s} type="button" className="csug" disabled={disabled} onClick={() => send(s)}>{start && <Icon name={suggestionIcon(s)} size={18} stroke={1.75} />}{s}</button>
          ))}
        </div>
      )
  );
  const composer = (
    <form className="ccomp" onSubmit={onSubmit}>
        {!start && <button type="button" className="cib" aria-label="New chat" onClick={reset}><Icon name="add" size={18} stroke={2} /></button>}
        <label className="cinput">
          <span className="vh">Your question</span>
          <textarea
            ref={input}
            rows={1}
            readOnly={restoring}
            value={draft}
            maxLength={MAX_TEXT}
            placeholder="Ask about a risk or what to do"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKey}
            onFocus={() => setFull(true)}
            aria-describedby={wait ? 'cwait' : undefined}
          />
        </label>
        {draft.length > 900 && <span className="ccount tnum" aria-live="polite">{draft.length}/{MAX_TEXT}</span>}
        <button type="submit" className={`csend${wait ? ' countdown' : canSend ? ' on' : ''}`} aria-label={wait ? `Send (wait ${wait} s)` : 'Send'} disabled={!canSend}>
          {wait ? <span className="tnum cw">{wait} s</span> : <Icon name="up" size={18} stroke={2.25} />}
        </button>
      </form>
  );

  // Closed: a small button where the card was, to open it again.
  if (closed) {
    return (
      <button type="button" className="copen mat" onClick={() => { setClosed(false); requestAnimationFrame(() => input.current?.focus()); }}>
        <Icon name="signals" size={18} stroke={1.75} />
        RiskPredict AI
      </button>
    );
  }

  return (
    <aside className={`chat mat${full ? ' full' : ''}${start ? ' start' : ''}${view === 'history' ? ' history-view' : entries.length ? ' conversation-view' : ''}`} aria-label="Assistant"
      onBlur={(e) => {
        // On phones, collapsing on textarea blur moves a tapped action before its click fires.
        if (!e.currentTarget.contains(e.relatedTarget)) setFull(false);
      }}>
      <Grab />
      {start ? (
        <div className="chead mini">
          <h2 className="cbig">RiskPredict AI</h2>
          <button type="button" className="cib" aria-label="Close RiskPredict AI" onClick={() => setClosed(true)}><Icon name="close" size={18} stroke={1.75} /></button>
        </div>
      ) : view === 'history' ? null : (
        <Header
          generatedAt={b?.generated_at ?? null}
          live={stream === 'live'}
          online={online}
          onHistory={() => setView('history')}
          onMinimize={minimize}
        />
      )}
      {start && composer}
      {start && sugg}
      {start ? null : view === 'history' ? (
        <History ws={ws} current={chatId} onOpen={(id) => void open(id)} onBack={() => { reset(); setBrief(true); }}
          onAsk={() => { reset(); requestAnimationFrame(() => input.current?.focus()); }} onMinimize={minimize} onDeleted={(id) => { drafts.current.delete(id); if (id === chatId) reset(); }} />
      ) : (
        <div
          className={`clog${faded ? ' fade' : ''}`}
          ref={log}
          role="log"
          aria-live="polite"
          aria-label="Conversation"
          onScroll={(e) => setFaded(e.currentTarget.scrollTop > 4)}
        >
          {onBriefing && (briefing.isPending ? (
            <div className="cbrief" aria-busy="true">
              <span className="sk" style={{ height: 30, width: '70%' }} />
              <span className="sk" style={{ height: 66 }} />
              <span className="sk" style={{ height: 168 }} />
            </div>
          ) : briefing.isError ? (
            <ErrorState error={briefing.error} retry={() => void briefing.refetch()} />
          ) : b ? (
            <BriefingView b={b} ws={ws} hint={hasEntities && workspace.interests === null} />
          ) : null)}
          {entries.map((e) =>
            e.k === 'user' ? (
              <div key={e.id} className="cuser"><p>{e.text}</p></div>
            ) : e.k === 'bot' ? (
              <div key={e.id} className="cbot">
                {e.msg.text && <ReplyText text={e.msg.text} />}
                {(e.msg.cards ?? []).map((c, i) => <CardView key={i} card={c} />)}
              </div>
            ) : (
              <div key={e.id} className="cerror-note" role="alert">
                <Icon name="warning" size={18} />
                <div><p className="cbody">{e.text}</p>
                  {e.retryQuestion && e === entries.at(-1) && (
                    <button type="button" className="cretry" disabled={disabled} onClick={() => e.retryQuestion && send(e.retryQuestion, true)}>Try again</button>
                  )}
                </div>
              </div>
            ),
          )}
          {pending && (
            <div className="cbot pending" role="status" aria-label="Checking your data">
              <p className="cbody sec">Checking your data<span className="dots" aria-hidden="true"><i /><i /><i /></span></p>
              {slow && <p className="csec">This can take up to a minute on the free plan.</p>}
            </div>
          )}
          {entries.length > 0 && sugg}
        </div>
      )}
      {!start && entries.length === 0 && sugg}
      {!start && view === 'chat' && composer}
      {wait > 0 && <p id="cwait" className="vh">You can send again in {wait} seconds.</p>}
    </aside>
  );
}

function useTicker(until: number | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    setNow(Date.now());
    return () => clearInterval(t);
  }, [until]);
  return now;
}

function Header({ generatedAt, live, online, onHistory, onMinimize }: { generatedAt: string | null; live: boolean; online: boolean; onHistory: () => void; onMinimize: () => void }) {
  const now = useNow(generatedAt);
  const [menu, setMenu] = useState(false);
  const ref = useDismiss(menu, () => setMenu(false));
  const when = generatedAt ? `updated ${ago(generatedAt, now)}` : '';
  return (
    <div className="chead">
      <span className="cglyph" aria-hidden="true"><Icon name="signals" size={18} stroke={1.75} /></span>
      <span className="ctitle">
        <span className="cname">RiskPredict AI</span>
        {(!online || when) && (
          <span className={`rp-live line${online && live ? '' : ' off'}`} role="status" aria-live="off">
            <i aria-hidden="true" />
            <span>{!online ? 'Offline' : live ? `Live · ${when}` : when[0].toUpperCase() + when.slice(1)}</span>
          </span>
        )}
      </span>
      <button type="button" className="cib" aria-label="Chat history" onClick={onHistory}>
        <Icon name="clock" size={18} stroke={1.75} />
      </button>
      <button type="button" className="cib" aria-label="Minimize RiskPredict AI" title="Minimize" onClick={onMinimize}><Icon name="minus" size={18} stroke={1.75} /></button>
      <div ref={ref} style={{ position: 'relative' }}>
        <button type="button" className="cib" aria-label="More" aria-haspopup="true" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
          <Icon name="more" size={18} stroke={1.75} />
        </button>
        {menu && (
          <div className="menu r" role="menu" aria-label="Assistant" style={{ top: 42, width: 200 }}>
            <button type="button" role="menuitem" className="mi" onClick={() => { setMenu(false); openInterests(); }}>What I watch</button>
          </div>
        )}
      </div>
    </div>
  );
}

function BriefingView({ b, ws, hint }: { b: Briefing; ws: string; hint: boolean }) {
  const [first, rest] = splitHeadline(b.headline);
  const tokens = sourceTokens(b.sources);
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(dismissKey(ws)) === '1';
    } catch {
      return false;
    }
  });
  const risks = b.cards.find((c) => c.kind === 'risks');
  return (
    <section className="cbrief" aria-label="Briefing">
      <h1 className="chl">{first}</h1>
      {rest && <p className="chl2">{rest}</p>}
      {hint && !hidden && (
        <p className="chint">
          Showing every kind of risk.{' '}
          <button type="button" className="clink" onClick={openInterests}>Choose what to watch.</button>
          <button
            type="button"
            className="cib sm"
            aria-label="Dismiss"
            onClick={() => {
              setHidden(true);
              try {
                localStorage.setItem(dismissKey(ws), '1');
              } catch {
                /* ignore */
              }
            }}
          >
            <Icon name="close" size={14} stroke={2} />
          </button>
        </p>
      )}
      <ReplyText text={b.text} />
      {risks && <CardView card={risks} limit={3} more />}
      {tokens.length > 0 && (
        <p className="ctok">
          <span className="ctokl">Based on</span>
          {tokens.map((t) => <Link key={t} to="/connect" className="ctokc">{t}</Link>)}
        </p>
      )}
    </section>
  );
}

function History({ ws, current, onOpen, onBack, onAsk, onDeleted, onMinimize }: { onMinimize: () => void; ws: string; current: string | null; onOpen: (id: string) => void; onBack: () => void; onAsk: () => void; onDeleted: (id: string) => void }) {
  const chats = useChats(ws, true);
  const qc = useQueryClient();
  const [gone, setGone] = useState<string[]>([]);
  const [undo, setUndo] = useState<{ id: string; title: string } | null>(null);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [menu, setMenu] = useState<string | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const history = useDismiss(menu !== null, closeMenu);
  const historyHeading = useRef<HTMLHeadingElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => { historyHeading.current?.focus(); }, []);
  useEffect(() => { if (menu) action.current?.focus(); }, [menu]);
  const items = useMemo(() => (chats.data?.pages.flatMap((p) => p.items) ?? []).filter((c) => !gone.includes(c.id)), [chats.data, gone]);

  const commit = useCallback(
    (id: string) => {
      timers.current.delete(id);
      setUndo((u) => (u?.id === id ? null : u));
      deleteChat(ws, id).then(
        () => {
          onDeleted(id);
          void qc.invalidateQueries({ queryKey: [ws, 'chats'] });
        },
        () => setGone((g) => g.filter((x) => x !== id)),
      );
    },
    [ws, qc, onDeleted],
  );
  // Leaving the list sends the deletes still waiting.
  useEffect(() => {
    const ts = timers.current;
    return () => {
      for (const [id, t] of ts) {
        clearTimeout(t);
        void deleteChat(ws, id).then(() => qc.invalidateQueries({ queryKey: [ws, 'chats'] }), () => undefined);
      }
      ts.clear();
    };
  }, [ws, qc]);

  const remove = (id: string, title: string) => {
    setMenu(null);
    setGone((g) => [...g, id]);
    setUndo({ id, title });
    timers.current.set(id, setTimeout(() => commit(id), UNDO_MS));
  };
  const restore = (id: string) => {
    const t = timers.current.get(id);
    if (t) clearTimeout(t);
    timers.current.delete(id);
    setGone((g) => g.filter((x) => x !== id));
    setUndo(null);
  };

  const selected = items.find((c) => c.id === menu);
  let body: ReactNode;
  if (chats.isPending) body = <div className="cbrief"><span className="sk" style={{ height: 52 }} /><span className="sk" style={{ height: 52 }} /></div>;
  else if (chats.isError) body = <ErrorState error={chats.error} retry={() => void chats.refetch()} />;
  else if (!items.length)
    body = (
      <div className="cempty">
        <h3>No chats yet</h3>
        <p>You have no chats yet. Ask RiskPredict AI a question and it will show up here.</p>
        <button type="button" className="b pri" onClick={onAsk}>Ask a question</button>
        <p className="csec">Only you can see your chats.</p>
      </div>
    );
  else
    body = (
      <>
        <div className="agroup" role="list" aria-label="Your chats">
          {items.map((c) => (
            <div role="listitem" key={c.id} className="hrow">
              <button type="button" className="arow" aria-label={c.title} aria-describedby={`history-time-${c.id}`} aria-current={c.id === current ? 'true' : undefined} onClick={() => onOpen(c.id)}>
                <span className="at">
                  <span className="ap">{c.title}</span>
                  <span id={`history-time-${c.id}`} className="ar">{ago(c.updated_at)}</span>
                </span>
              </button>
              {c.id === current && <span className="history-current" aria-hidden="true">Current</span>}
              <button type="button" className="cib" aria-label={`Options for ${c.title}`} aria-haspopup="menu"
                aria-expanded={menu === c.id} aria-controls={menu === c.id ? 'history-chat-actions' : undefined}
                onClick={(event) => { trigger.current = event.currentTarget; setMenu((m) => m === c.id ? null : c.id); }}>
                <Icon name="more" size={18} stroke={1.75} />
              </button>
            </div>
          ))}
        </div>
        {selected && (
          <div className="history-actions" role="menu" id="history-chat-actions" aria-label={`Chat actions for ${selected.title}`}
            onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); closeMenu(); trigger.current?.focus(); } }}>
            <button ref={action} type="button" className="mi" role="menuitem" onClick={() => { remove(selected.id, selected.title); historyHeading.current?.focus(); }}>Delete</button>
          </div>
        )}
        {chats.hasNextPage && (
          <button type="button" className="b sec2" style={{ width: '100%' }} onClick={() => void chats.fetchNextPage()} disabled={chats.isFetchingNextPage}>
            {chats.isFetchingNextPage && <span className="spin" />}Show more
          </button>
        )}
        <p className="csec" style={{ textAlign: 'center' }}>Only you can see your chats.</p>
      </>
    );

  return (
    <>
      <div className="chead history-head">
        <button type="button" className="b plain cback" onClick={onBack}><Icon name="back" size={14} stroke={2} />Back to briefing</button>
        <button type="button" className="cib" aria-label="Minimize RiskPredict AI" title="Minimize" onClick={onMinimize}><Icon name="minus" size={18} stroke={1.75} /></button>
        <button type="button" className="cib" aria-label="New chat" onClick={onAsk}><Icon name="compose" size={18} stroke={1.75} /></button>
      </div>
      <div className="clog hist" ref={history}>
        <h2 ref={historyHeading} tabIndex={-1}>Your chats</h2>
        {body}
        {undo && (
          <div className="cundo" role="status">
            <span>Chat deleted</span>
            <button type="button" className="b plain" onClick={() => restore(undo.id)}>Undo</button>
          </div>
        )}
      </div>
    </>
  );
}
