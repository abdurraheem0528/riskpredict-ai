// A channel: the team's posts by day, the Agent's answers under the questions that asked for them, documents
// shared for approval, threads beside them (a page of their own on a narrow window), and the box to write in.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSession } from '../../../app/Session';
import { useToast } from '../../../app/Toast';
import { ApiError, errorText } from '../../../api/errors';
import { plural } from '../../../lib/format';
import { navigate, useLocation } from '../../../lib/router';
import { agentKeys, useChannel, useChannelActions, useChannels, usePosts, type ChannelDetail, type Post } from '../api';
import { channelTo, viewTo } from '../place';
import { ChannelComposer, type ComposerHandle } from './ChannelComposer';
import { asksAgent, fetchEarlier, keepDraft, savedAs, useAnswers, useOutbox, type Outbox, type Outgoing } from './channelData';
import { Answering, OutgoingRow, PostRow, type PostActions } from './ChannelPost';
import { CatchUp } from './CatchUp';
import { PeopleSheet, RenameSheet, SharePostSheet } from './ChannelSheets';
import { Btn, Confirm, Face, IconBtn, MenuButton, Nothing, Popover, Sym, Trouble, usePhone, useWide } from './kit';
import { dayName, shortWhen } from './words';
import '../chat.css';
import './channel.css';

export { NewChannelDialog } from './ChannelSheets';

/** Posts by one person this close together share their name. */
const JOIN = 5 * 60_000;
/** What an empty channel offers to ask. */
const TRY = '@RiskPredict what are our biggest risks today?';

const missing = (e: unknown) => e instanceof ApiError && e.status === 404;
const dayOf = (iso: string) => new Date(iso).toDateString();
/** Whether `p` carries on what `prev` was saying: the same voice, a moment later, the same day. */
const sameVoice = (prev: Post, p: Post) => prev.from_agent === p.from_agent && prev.author.id === p.author.id && !p.pinned
  && dayOf(prev.created_at) === dayOf(p.created_at) && Date.parse(p.created_at) - Date.parse(prev.created_at) < JOIN;

/**
 * Keeps a list of posts where the person has it: at the end while they are there, so what comes in is seen,
 * and on the post they are reading while they are further up, whatever is added above or below it.
 */
function useFollow() {
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const held = useRef<{ id: string; top: number } | null>(null);
  const height = useRef(0);
  const [away, setAway] = useState(false);
  const find = (id: string) => [...(box.current?.querySelectorAll<HTMLElement>('[data-post]') ?? [])].find((x) => x.dataset.post === id);
  const note = useCallback(() => {
    const el = box.current;
    if (!el) return;
    atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    setAway(!atEnd.current);
    const top = el.getBoundingClientRect().top;
    const first = [...el.querySelectorAll<HTMLElement>('[data-post]')].find((x) => x.getBoundingClientRect().bottom > top);
    held.current = first ? { id: first.dataset.post!, top: first.getBoundingClientRect().top - top } : null;
  }, []);
  const keep = useCallback(() => {
    const el = box.current;
    if (!el) return;
    if (atEnd.current) el.scrollTop = el.scrollHeight;
    else if (el.scrollHeight !== height.current && held.current) {
      const same = find(held.current.id);
      if (same) el.scrollTop += same.getBoundingClientRect().top - el.getBoundingClientRect().top - held.current.top;
    }
    height.current = el.scrollHeight;
  }, []);
  useLayoutEffect(keep);
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const seen = new ResizeObserver(keep);
    if (box.current) seen.observe(box.current);
    if (inner.current) seen.observe(inner.current);
    return () => seen.disconnect();
  }, [keep]);
  const toEnd = useCallback(() => {
    atEnd.current = true;
    setAway(false);
    keep();
  }, [keep]);
  const to = useCallback((id: string) => {
    const el = find(id);
    if (!el) return false;
    atEnd.current = false;
    el.scrollIntoView?.({ block: 'center' });
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
    note();
    return true;
  }, [note]);
  return { box, inner, away, note, toEnd, to };
}

function Scroll({ follow, label, children }: { follow: ReturnType<typeof useFollow>; label: string; children: ReactNode }) {
  return (
    <div className="ch-body">
      <div className="ch-scroll" ref={follow.box} onScroll={follow.note} tabIndex={0} role="region" aria-label={label}>
        <div className="ch-list" ref={follow.inner} role="log" aria-relevant="additions">{children}</div>
      </div>
      {follow.away && <button type="button" className="ch-end" aria-label="Go to the newest" title="Go to the newest" onClick={follow.toEnd}><Sym name="down" size={18} pen={2.2} /></button>}
    </div>
  );
}

const Bones = () => (
  <div className="ch-bones" role="status" aria-label="Loading posts">
    {[72, 48, 61].map((w) => <div key={w}><i /><span><i style={{ width: 110 }} /><i style={{ width: `${w}%` }} /></span></div>)}
  </div>
);

export function ChannelView({ id }: { id: string }) {
  const { workspace, user } = useSession();
  const ws = workspace.id;
  const wide = useWide();
  const phone = usePhone();
  const toast = useToast();
  const { query } = useLocation();
  const open = query.get('thread');
  const channels = useChannels(ws);
  const detail = useChannel(ws, id);
  const posts = usePosts(ws, id);
  const act = useChannelActions(ws);
  const outbox = useOutbox(ws, user.id, id);
  const follow = useFollow();
  const composer = useRef<ComposerHandle>(null);
  const [removing, setRemoving] = useState<Post | null>(null);
  const [sheet, setSheet] = useState<'share' | 'rename' | 'people' | 'delete' | null>(null);
  // Their own deleting of it: the posts go before the page does, which is not "closed to you".
  const [leaving, setLeaving] = useState(false);

  // Older than the latest hundred: fetched when asked for, and kept joined to them.
  const [pages, setPages] = useState(0);
  const edge = posts.data?.items[0]?.id;
  const earlier = useQuery({
    queryKey: [...agentKeys.posts(ws, id), 'earlier', edge, pages], enabled: pages > 0 && !!edge && !!posts.data?.more,
    queryFn: () => fetchEarlier(ws, id, edge!, pages), placeholderData: keepPreviousData,
  });
  const latest = posts.data?.items ?? [];
  const before = pages ? (earlier.data?.items ?? []).filter((p) => !latest.some((x) => x.id === p.id)) : [];
  const items = [...before, ...latest];
  const more = pages && earlier.data ? earlier.data.more : !!posts.data?.more;
  const answers = useAnswers(ws, id, items);

  const listed = channels.data?.items.find((c) => c.id === id);
  const info = detail.data && listed ? { ...detail.data, name: listed.name, visibility: listed.visibility, people: listed.people } : detail.data;
  const name = info?.name ?? listed?.name;
  const people = info?.members.filter((p) => p.id !== user.id) ?? [];

  // What others change (the name, the people, what is pinned) comes in with the channel list's own refresh.
  const stamp = listed ? `${listed.name}:${listed.visibility}:${listed.people}` : '';
  const pinnedHere = items.filter((p) => p.pinned).map((p) => p.id).join();
  const { refetch: refetchDetail } = detail;
  useEffect(() => { void refetchDetail(); }, [stamp, pinnedHere, refetchDetail]);

  // Seen is read: on opening, and when something new comes in while the window is being looked at.
  const newest = posts.data ? `${latest.at(-1)?.id ?? 'none'}:${latest.reduce((n, p) => n + p.replies, 0)}` : '';
  const unread = listed?.unread ?? 0;
  const marked = useRef('');
  const { mutate: markRead } = act.read;
  // How much they had missed when they came: looking marks it read, and the offer to catch up should stay.
  const [missed, setMissed] = useState(0);
  if (unread > missed) setMissed(unread);
  const [catching, setCatching] = useState<{ thread?: string } | null>(null);
  useEffect(() => {
    if (!newest) return;
    const read = () => {
      if (document.visibilityState !== 'visible' || (marked.current === newest && !unread)) return;
      marked.current = newest;
      markRead(id);
    };
    read();
    document.addEventListener('visibilitychange', read);
    return () => document.removeEventListener('visibilitychange', read);
  }, [id, newest, unread, markRead]);

  const toThread = (post: string) => navigate(`${channelTo(id)}&thread=${post}`, { replace: !!open });
  const closeThread = () => navigate(channelTo(id), { replace: true });
  const copy = async (p: Post) => {
    try {
      await navigator.clipboard.writeText(p.body);
      toast({ text: 'Copied' });
    } catch {
      toast({ text: 'Select the text to copy it' });
    }
  };
  const can: PostActions = {
    pin: (p) => act.pin.mutate({ id, postId: p.id, pinned: !p.pinned }, { onError: (e) => toast({ text: errorText(e) }) }),
    remove: setRemoving,
    copy: (p) => void copy(p),
    ask: (p) => { const root = p.reply_to ?? p.id; keepDraft(`${user.id}:${id}:${root}`, '@RiskPredict '); toThread(root); },
    task: (p) => {
      const root = p.reply_to ?? p.id;
      const about = p.body.length > 200 ? `${p.body.slice(0, 200)}…` : p.body;
      outbox.send({ body: `@RiskPredict make a task of this: “${about}”`, replyTo: root, doc: null, approver: null, known: known() });
      toThread(root);
    },
    link: (p) => {
      const to = `${window.location.origin}${channelTo(id)}&thread=${p.reply_to ?? p.id}`;
      void navigator.clipboard.writeText(to).then(() => toast({ text: 'Link copied' }), () => toast({ text: 'The link could not be copied' }));
    },
    summary: (p) => setCatching({ thread: p.reply_to ?? p.id }),
  };
  const known = () => new Set(items.map((p) => p.id));

  const gone = missing(detail.error) || missing(posts.error) || (channels.isSuccess && !listed && detail.isError);
  if (gone && !leaving) {
    return (
      <div className="hxp agv chan">
        <div className="ch-col"><Nothing icon="channel" title="This channel is not here" text="It may have been deleted, or you are no longer in it.">
          <div className="ak-acts"><Btn pri onClick={() => navigate(viewTo('channels'), { replace: true })}>Show all channels</Btn></div>
        </Nothing></div>
      </div>
    );
  }

  const waiting = outbox.list.filter((o) => !o.replyTo);
  const unsaved = waiting.filter((o) => !savedAs(o, items));
  // Saved already and the Agent still at it: it shows under the post itself.
  const answering = new Set(waiting.filter((o) => !o.error && asksAgent(o.body)).map((o) => savedAs(o, items)?.id));
  const thread = !!open;

  const main = (
    <div className="ch-col">
      <header className="ch-head">
        {phone && <IconBtn name="back" size={22} label="All channels" className="ch-back" onClick={() => navigate(viewTo('channels'))} />}
        <div className="ch-title">
          <h1>{info?.visibility === 'private' && <Sym name="lock" size={16} pen={2} />}<span>{name ?? 'Channel'}</span>{info?.visibility === 'private' && <span className="vh">, private</span>}</h1>
          {info ? <div className="ch-sub"><People channel={info} onChange={() => setSheet('people')} />{info.purpose && <p className="ch-purpose" title={info.purpose}>{info.purpose}</p>}</div>
            : <i className="ak-bone" style={{ width: 90 }} />}
        </div>
        {info && info.pinned.length > 0 && <Pinned pinned={info.pinned} onPick={(p) => {
          if (p.reply_to) toThread(p.reply_to);
          else if (!follow.to(p.id)) toThread(p.id);
          else if (!wide) closeThread();
        }} />}
        {info && missed > 5 && <Btn onClick={() => setCatching({})}>Catch me up</Btn>}
        {info?.manage && <MenuButton label="Options for this channel" items={[
          { label: 'Name and purpose', icon: 'pencil', run: () => setSheet('rename') },
          { label: 'Change people', icon: 'people', run: () => setSheet('people') },
          { label: 'Delete channel', icon: 'trash', line: true, run: () => setSheet('delete') },
        ]} />}
      </header>
      <Scroll follow={follow} label={`Posts in ${name ?? 'this channel'}`}>
        {posts.isPending ? <Bones />
          : posts.isError && !posts.data ? <Trouble error={posts.error} retry={() => void posts.refetch()} title="The posts did not load" />
            : !items.length && !unsaved.length ? (
              <Nothing icon="channel" title="Nothing here yet" text="Talk about risks, share a document for approval, or ask RiskPredict where everyone can see.">
                <div className="ak-acts">
                  <Btn pri icon="at" onClick={() => composer.current?.write(TRY)}>Ask about today’s risks</Btn>
                  <Btn icon="documents" onClick={() => setSheet('share')}>Share a document</Btn>
                </div>
              </Nothing>
            ) : <>
              {more && (
                <div className="ch-more">
                  <Btn busy={earlier.isFetching} onClick={() => (earlier.isError ? void earlier.refetch() : setPages(pages + 1))}>Earlier posts</Btn>
                  {earlier.isError && <p role="alert">{errorText(earlier.error)}</p>}
                </div>
              )}
              {items.map((p, i) => {
                const prev = items[i - 1];
                const day = !prev || dayOf(prev.created_at) !== dayOf(p.created_at);
                const answer = answers.get(p.id);
                const others = p.replies - (answer ? 1 : 0);
                const joined = !day && sameVoice(prev, p) && !prev.replies;
                return (
                  <div key={p.id} className="ch-item">
                    {day && <h2 className="ag-day">{dayName(p.created_at)}</h2>}
                    <PostRow p={p} joined={joined} people={info?.members ?? []} channel={id} can={{ ...can, reply: (x) => toThread(x.id) }}>
                      {answer && <div className="cm-answer"><PostRow p={answer} people={info?.members ?? []} channel={id} can={can} /></div>}
                      {!answer && answering.has(p.id) && <Answering />}
                      {others > 0 && (
                        <button type="button" className="cm-replies" aria-expanded={open === p.id} onClick={() => toThread(p.id)}>
                          <Sym name="reply" size={15} pen={2} />{answer ? plural(others, 'more reply', 'more replies') : plural(others, 'reply', 'replies')}
                        </button>
                      )}
                    </PostRow>
                  </div>
                );
              })}
              {unsaved.map((o) => <OutgoingRow key={o.key} o={o} me={user.display_name || user.email} people={info?.members ?? []} onRetry={() => outbox.retry(o)} onDiscard={() => outbox.discard(o)} />)}
            </>}
      </Scroll>
      <ChannelComposer key={id} ref={composer} draft={`${user.id}:${id}`} label={`Message ${name ?? 'the channel'}`} placeholder={name ? `Message #${name}` : 'Message'}
        people={people} onShare={() => setSheet('share')}
        onSend={(body) => { follow.toEnd(); outbox.send({ body, replyTo: null, doc: null, approver: null, known: known() }); }} />
    </div>
  );

  return (
    <div className={`hxp agv chan${thread && wide ? ' threaded' : ''}`}>
      {(wide || !thread) && main}
      {thread && <Thread key={open} ws={ws} id={id} root={open} channel={info} listed={items} outbox={outbox} can={can} wide={wide} onClose={closeThread} />}
      {catching && info && <CatchUp ws={ws} channel={id} name={info.name} thread={catching.thread} onOpen={toThread} onClose={() => setCatching(null)} />}
      {sheet === 'share' && info && (
        <SharePostSheet ws={ws} channel={info.name} people={people} thread={false} start={composer.current?.text() ?? ''} onClose={() => setSheet(null)}
          onShare={(doc, text, approver) => { composer.current?.clear(); follow.toEnd(); outbox.send({ body: text, replyTo: null, doc, approver, known: known() }); }} />
      )}
      {sheet === 'rename' && info && <RenameSheet channel={info} onClose={() => setSheet(null)} />}
      {sheet === 'people' && info && <PeopleSheet channel={info} onClose={() => setSheet(null)} />}
      {sheet === 'delete' && info && (
        <Confirm title={`Delete #${info.name}?`} action="Delete" onClose={() => setSheet(null)}
          text="Every post in it is deleted, for everyone. Documents stay with the people who made them. This cannot be undone."
          run={async () => {
            setLeaving(true);
            try {
              await act.remove.mutateAsync(id);
            } catch (e) {
              setLeaving(false);
              throw e;
            }
            navigate(viewTo('channels'), { replace: true });
          }} />
      )}
      {removing && (
        <Confirm title="Delete this post?" action="Delete" onClose={() => setRemoving(null)}
          text={`${removing.document ? 'The shared copy and its approval are deleted with it. Your own document stays. ' : ''}${removing.replies ? 'Its replies are deleted too. ' : ''}This cannot be undone.`}
          run={async () => {
            await act.unsend.mutateAsync({ id, postId: removing.id });
            if (removing.id === open) closeThread();
          }} />
      )}
    </div>
  );
}

// --- the header --------------------------------------------------------------------------------------------

function People({ channel, onChange }: { channel: ChannelDetail; onChange: () => void }) {
  const [at, setAt] = useState<HTMLButtonElement | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = () => { setAt(null); button.current?.focus(); };
  const text = channel.visibility === 'private' ? plural(channel.people, 'person', 'people') : `Everyone, ${plural(channel.people, 'person', 'people')}`;
  return <>
    <button ref={button} type="button" className="ch-people" aria-haspopup="dialog" aria-expanded={!!at} onClick={(e) => setAt(e.currentTarget)}>
      <span className="ch-faces" aria-hidden="true">{channel.members.slice(0, 3).map((p) => <Face key={p.id} name={p.name} small />)}</span>{text}
    </button>
    {at && (
      <Popover anchor={at} onClose={close} width={240} onPlaced={() => document.querySelector<HTMLElement>('.ch-who')?.focus({ preventScroll: true })}>
        <div className="ch-who" role="dialog" aria-label={`People in ${channel.name}`} tabIndex={-1}>
          <ul>{channel.members.map((p) => <li key={p.id}><Face name={p.name} small />{p.name}</li>)}</ul>
          {channel.manage && <Btn onClick={() => { setAt(null); onChange(); }}>Change people</Btn>}
        </div>
      </Popover>
    )}
  </>;
}

function Pinned({ pinned, onPick }: { pinned: Post[]; onPick: (p: Post) => void }) {
  const [at, setAt] = useState<HTMLButtonElement | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = () => { setAt(null); button.current?.focus(); };
  return <>
    <button ref={button} type="button" className="ch-pins" aria-haspopup="dialog" aria-expanded={!!at} aria-label={plural(pinned.length, 'pinned post')} title="Pinned posts" onClick={(e) => setAt(e.currentTarget)}>
      <Sym name="pin" size={16} />{pinned.length}
    </button>
    {at && (
      <Popover anchor={at} onClose={close} align="end" width={340} onPlaced={() => document.querySelector<HTMLElement>('.ch-pinlist button')?.focus({ preventScroll: true })}>
        <div className="ch-pinlist" role="dialog" aria-label="Pinned posts">
          {pinned.map((p) => (
            <button key={p.id} type="button" className="ak-mi" onClick={() => { setAt(null); onPick(p); }}>
              <span className="mi-tx">
                <small>{p.from_agent ? 'RiskPredict' : p.author.name}, {shortWhen(p.created_at)}</small>
                <b>{p.body || (p.document ? p.document.title : '')}</b>
              </span>
            </button>
          ))}
        </div>
      </Popover>
    )}
  </>;
}

// --- a thread ----------------------------------------------------------------------------------------------

function Thread({ ws, id, root, channel, listed, outbox, can, wide, onClose }: {
  ws: string; id: string; root: string; channel: ChannelDetail | undefined; listed: Post[]; outbox: Outbox; can: PostActions; wide: boolean; onClose: () => void;
}) {
  const { user } = useSession();
  const thread = usePosts(ws, id, root);
  const follow = useFollow();
  const composer = useRef<ComposerHandle>(null);
  const [sharing, setSharing] = useState(false);
  const box = useRef<HTMLElement>(null);
  const all = thread.data?.items ?? [];
  const first = all.find((p) => p.id === root) ?? listed.find((p) => p.id === root);
  const replies = all.filter((p) => p.reply_to === root);
  const mine = outbox.list.filter((o) => o.replyTo === root || (!o.replyTo && savedAs(o, listed)?.id === root));
  const unsaved = mine.filter((o) => o.replyTo === root && !savedAs(o, all));
  // Asked and saved, and no answer to it yet.
  const answering = mine.some((o: Outgoing) => {
    if (o.error || !asksAgent(o.body)) return false;
    const saved = savedAs(o, [...all, ...listed]);
    if (!saved) return false;
    return !all.some((p) => p.from_agent && p.author.id === user.id && Date.parse(p.created_at) >= Date.parse(saved.created_at));
  });
  const members = channel?.members ?? [];
  const people = members.filter((p) => p.id !== user.id);
  const known = () => new Set([...all, ...listed].map((p) => p.id));
  const send = (body: string) => { follow.toEnd(); outbox.send({ body, replyTo: root, doc: null, approver: null, known: known() }); };

  useEffect(() => { if (!wide) box.current?.focus({ preventScroll: true }); }, [wide]);
  const back = !wide && <IconBtn name="back" size={22} label={`Back to ${channel?.name ?? 'the channel'}`} className="ch-back" onClick={onClose} />;
  const gone = missing(thread.error);

  return (
    <section className="ch-col ch-thread" aria-label="Thread" ref={box} tabIndex={-1}
      onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) onClose(); }}>
      <header className="ch-head">
        {back}
        <div className="ch-title"><h2>Thread</h2>{channel && <p>{channel.name}</p>}</div>
        {wide && <IconBtn name="close" label="Close thread" onClick={onClose} />}
      </header>
      <Scroll follow={follow} label="Replies">
        {gone ? (
          <Nothing icon="channel" title="This post is not here any more" text="It may have been deleted."><div className="ak-acts"><Btn onClick={onClose}>Back to the channel</Btn></div></Nothing>
        ) : thread.isError && !thread.data ? <Trouble error={thread.error} retry={() => void thread.refetch()} title="The thread did not load" />
          : !first || thread.isPending ? <Bones /> : <>
            <PostRow p={first} people={members} channel={id} can={can} />
            {replies.length > 0 && <div className="ch-count">{plural(replies.length, 'reply', 'replies')}</div>}
            {replies.map((p, i) => {
              const prev = replies[i - 1];
              const joined = !!prev && sameVoice(prev, p);
              return <div key={p.id} className="ch-item">
                {prev && dayOf(prev.created_at) !== dayOf(p.created_at) && <h3 className="ag-day">{dayName(p.created_at)}</h3>}
                <PostRow p={p} joined={joined} people={members} channel={id} can={can} />
              </div>;
            })}
            {unsaved.map((o) => <OutgoingRow key={o.key} o={o} me={user.display_name || user.email} people={members} onRetry={() => outbox.retry(o)} onDiscard={() => outbox.discard(o)} />)}
            {answering && <Answering />}
          </>}
      </Scroll>
      {!gone && (
        <ChannelComposer ref={composer} draft={`${user.id}:${id}:${root}`} label="Reply in this thread" placeholder={first ? `Reply to ${first.from_agent ? 'RiskPredict' : first.author.name}` : 'Reply'}
          people={people} onShare={() => setSharing(true)} onSend={send} />
      )}
      {sharing && channel && (
        <SharePostSheet ws={ws} channel={channel.name} people={people} thread start={composer.current?.text() ?? ''} onClose={() => setSharing(false)}
          onShare={(doc, text, approver) => { composer.current?.clear(); follow.toEnd(); outbox.send({ body: text, replyTo: root, doc, approver, known: known() }); }} />
      )}
    </section>
  );
}

