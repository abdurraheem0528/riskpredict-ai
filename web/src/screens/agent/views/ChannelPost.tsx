// What a channel is made of: a post with the person's name, the Agent's answer marked as RiskPredict with its
// cards, a shared document with its approval, and a post that is still on its way.
import { useRef, useState, type ReactNode } from 'react';
import { useSession } from '../../../app/Session';
import { useQueryClient } from '@tanstack/react-query';
import { DownloadButton, ProposalCard } from '../../../assistant/agent-cards';
import { CardView } from '../../../assistant/cards';
import { Said } from '../../../assistant/say';
import { agentKeys, postDocumentPath, useChannelActions, type Doc, type Person, type Post } from '../api';
import { asksAgent, type Outgoing } from './channelData';
import { AgentFace, Btn, Choose, Face, Field, FormError, MenuButton, Sheet, Spin, Sym, useGrow, type MenuItem } from './kit';
import { Preview } from './Preview';
import { clock, inSentence, theKind, when } from './words';

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A person's words, with "@RiskPredict" and the names of the people here set apart. */
function Words({ text, people }: { text: string; people: Person[] }) {
  const names = ['RiskPredict', ...people.map((p) => p.name)].sort((a, b) => b.length - a.length).map(escape);
  const parts = text.split(new RegExp(`(@(?:${names.join('|')})(?!\\w))`, 'i'));
  return <p className="cm-text">{parts.map((part, i) => (i % 2 ? <b key={i} className="cm-at">{part}</b> : part))}</p>;
}

const Time = ({ iso }: { iso: string }) => <time dateTime={iso} title={when(iso)}>{clock(iso)}</time>;

export type PostActions = {
  reply?: (p: Post) => void; pin: (p: Post) => void; remove: (p: Post) => void; copy: (p: Post) => void;
  ask: (p: Post) => void; task: (p: Post) => void; link: (p: Post) => void; summary: (p: Post) => void;
};

function Tools({ p, can, who }: { p: Post; can: PostActions; who: string }) {
  const { user } = useSession();
  const items: MenuItem[] = [
    ...(can.reply ? [{ label: 'Reply in thread', icon: 'reply' as const, run: () => can.reply!(p) }] : []),
    { label: p.pinned ? 'Unpin from channel' : 'Pin to channel', icon: 'pin', run: () => can.pin(p) },
    ...(p.body ? [{ label: 'Make a task of this', icon: 'tasks' as const, line: true, run: () => can.task(p) }] : []),
    { label: 'Ask RiskPredict about this', icon: 'at', run: () => can.ask(p) },
    ...(p.replies > 1 ? [{ label: 'Catch me up on this thread', icon: 'history' as const, run: () => can.summary(p) }] : []),
    ...(p.body ? [{ label: 'Copy text', icon: 'copy' as const, line: true, run: () => can.copy(p) }] : []),
    { label: 'Copy link', icon: 'copy', run: () => can.link(p) },
    // Their own post, or the Agent's answer to it (the server's rule).
    ...(p.author.id === user.id ? [{ label: 'Delete', icon: 'trash' as const, line: true, run: () => can.remove(p) }] : []),
  ];
  return (
    <div className="cm-tools">
      {can.reply && <button type="button" className="ak-ib cm-reply" aria-label={`Reply to ${who}`} title="Reply in thread" onClick={() => can.reply!(p)}><Sym name="reply" size={17} /></button>}
      <MenuButton label={`More for ${who}’s post at ${clock(p.created_at)}`} items={items} />
    </div>
  );
}

/**
 * One post: the person's own on the right, everyone else's and RiskPredict's on the left, a name over the first
 * of each run. `children` (the Agent's answer, how many replies) sit under it.
 */
function Row({ id, name, time, mine, joined, pinned, agent, label, body, children, tools }: {
  id?: string; name: string; time: string; mine?: boolean; joined?: boolean; pinned?: boolean; agent?: boolean; label: string; body: ReactNode; children?: ReactNode; tools?: ReactNode;
}) {
  return (
    <article className={`cm${mine ? ' mine' : ''}${joined ? ' joined' : ''}${agent ? ' agent' : ''}`} data-post={id} aria-label={label}>
      {joined || mine ? <span className="vh">{name}</span> : (
        <p className="cm-who">{agent && <AgentFace small />}<b>{name}</b><Time iso={time} /></p>
      )}
      {pinned && <p className="cm-pinned"><Sym name="pin" size={12} />Pinned</p>}
      <div className="cm-line">
        <div className="cm-main">{body}</div>
        {tools}
        {(joined || mine) && <span className="cm-when"><Time iso={time} /></span>}
      </div>
      {children}
    </article>
  );
}

export function PostRow({ p, joined, people, can, channel, children }: {
  p: Post; joined?: boolean; people: Person[]; can: PostActions; channel: string; children?: ReactNode;
}) {
  const name = p.from_agent ? 'RiskPredict' : p.author.name;
  return (
    <Row id={p.id} agent={p.from_agent} mine={p.mine && !p.from_agent} joined={joined} pinned={p.pinned} time={p.created_at} name={name} label={`${name}, ${clock(p.created_at)}`}
      tools={<Tools p={p} can={can} who={name} />}
      body={<>
        {p.from_agent ? (
          p.working ? <Answering /> : (
            <div className="ag-answer says">
              <Said text={p.body} />
              {p.cards.map((c, i) => (c.kind === 'proposal' ? <PostProposal key={i} card={c} channel={channel} post={p.id} index={i} /> : <CardView key={i} card={c} />))}
            </div>
          )
        ) : p.body.trim() ? <Words text={p.body} people={people} /> : null}
        {/* A person's post has cards only when they shared a chat (api/agent/chats.py): the copy is read here. */}
        {!p.from_agent && p.cards.length > 0 && <div className="ag-answer">{p.cards.map((c, i) => <CardView key={i} card={c} />)}</div>}
        {p.document && <DocCard p={p} channel={channel} people={people} />}
      </>}>
      {children}
    </Row>
  );
}

// --- a shared document ---------------------------------------------------------------------------------------

type Shown = Pick<Doc, 'kind' | 'title' | 'summary' | 'note' | 'as_of' | 'formats'>;
function DocHead({ d }: { d: Shown }) {
  return <>
    <div className="cd-head">
      <span className="cd-tile"><Sym name={d.kind} size={20} /></span>
      <span className="cd-tx"><b>{d.title}</b><small>{d.summary}</small></span>
    </div>
    {d.note && <p className="cd-note">{d.note}</p>}
    <p className="cd-when">Data from {inSentence(when(d.as_of))}</p>
  </>;
}

/** A change RiskPredict put forward in the channel: whoever has the right role confirms it, and their name stays on it. */
function PostProposal({ card, channel, post, index }: { card: Extract<Post['cards'][number], { kind: 'proposal' }>; channel: string; post: string; index: number }) {
  const { workspace } = useSession();
  const { decideCard } = useChannelActions(workspace.id);
  return <ProposalCard c={card} decideWith={async (decision, items) => {
    const saved = await decideCard.mutateAsync({ id: channel, postId: post, index, decision, items });
    const now = saved.cards[index];
    return now?.kind === 'proposal' ? now : card;
  }} />;
}

/** The person asked to approve has gone: whoever may, asks someone else. */
function HandOn({ channel, post, approver, may, people }: { channel: string; post: string; approver: string; may: boolean; people: Person[] }) {
  const { workspace } = useSession();
  const { handOn } = useChannelActions(workspace.id);
  const [who, setWho] = useState('');
  if (!may) return <p className="cd-said">{approver} can’t see this channel any more. Whoever shared it, or an admin, can ask someone else.</p>;
  return (
    <div className="cd-decide">
      <p>{approver} can’t see this channel any more. Who should approve it instead?</p>
      <Choose label="Who approves it" value={who} onChange={setWho}
        options={[{ value: '', label: 'Choose a person' }, ...people.map((x) => ({ value: x.id, label: x.name, lead: <Face name={x.name} small /> }))]} />
      <Btn pri disabled={!who} busy={handOn.isPending} onClick={() => handOn.mutate({ id: channel, postId: post, approver_id: who })}>Ask them</Btn>
      {handOn.isError && <FormError error={handOn.error} />}
    </div>
  );
}

function DocCard({ p, channel, people }: { p: Post; channel: string; people: Person[] }) {
  const { workspace } = useSession();
  const ws = workspace.id;
  const d = p.document!;
  const a = p.approval;
  const [open, setOpen] = useState(false);
  const [back, setBack] = useState(false);
  const [note, setNote] = useState('');
  const area = useRef<HTMLTextAreaElement>(null);
  useGrow(area, note);
  const qc = useQueryClient();
  const { decide } = useChannelActions(ws);
  const send = (decision: 'approved' | 'returned') => decide.mutate(
    { id: channel, postId: p.id, decision, ...(decision === 'returned' && note.trim() ? { note: note.trim() } : {}) },
    { onSuccess: () => setBack(false), onError: () => void qc.invalidateQueries({ queryKey: agentKeys.channel(ws, channel) }) },
  );
  const path = d.formats.includes('pdf') ? postDocumentPath(channel, p.id, 'pdf') : null;
  const download = <span className="ak-dl"><DownloadButton formats={d.formats} path={(f) => postDocumentPath(channel, p.id, f)} /></span>;
  const state = !a ? null : a.status === 'approved' ? { icon: 'check' as const, text: `Approved by ${a.approver.name}` }
    : a.status === 'returned' ? { icon: 'reply' as const, text: `Sent back by ${a.approver.name}` }
      : { icon: 'history' as const, text: `Waiting for ${a.approver.name}` };
  return (
    <div className="cm-doc" role="group" aria-label={`Document: ${d.title}`}>
      <DocHead d={d} />
      <div className="cd-acts">
        <Btn onClick={() => setOpen(true)}>Open preview</Btn>
        {download}
      </div>
      {a && state && (
        <div className="cd-state">
          <p className="cd-word" role="status"><Sym name={state.icon} size={16} pen={2} />{state.text}
            {a.decided_at && <small>{when(a.decided_at)}</small>}</p>
          {a.note && <p className="cd-said">“{a.note}”</p>}
          {a.can_decide && (
            <div className="cd-decide">
              <p>{p.from_agent ? 'You are asked to approve it.' : p.mine ? 'You asked for your own approval.' : `${p.author.name} asks you to approve it.`}</p>
              <Btn disabled={decide.isPending} onClick={() => setBack(true)}>Send back</Btn>
              <Btn pri busy={decide.isPending && !back} onClick={() => send('approved')}>Approve</Btn>
            </div>
          )}
          {a.gone && <HandOn channel={channel} post={p.id} approver={a.approver.name} may={!!a.can_reassign} people={people.filter((x) => x.id !== a.approver.id)} />}
          {decide.isError && !back && <FormError error={decide.error} />}
        </div>
      )}
      {open && (
        <Sheet size="xl" bare title={d.title} sub={`Data from ${inSentence(when(d.as_of))}`} onClose={() => setOpen(false)} tools={download}>
          <Preview ws={ws} path={path} title={d.title} wait={`Opening ${theKind(d.kind)}`} off={download} />
        </Sheet>
      )}
      {back && (
        <Sheet size="s" title="Send it back?" sub={`${p.author.name} sees that you sent “${d.title}” back.`} busy={decide.isPending} onClose={() => setBack(false)}
          foot={<><Btn onClick={() => setBack(false)} disabled={decide.isPending}>Cancel</Btn><Btn pri busy={decide.isPending} onClick={() => send('returned')}>Send back</Btn></>}>
          <Field label="Note (optional)">{(f) => <textarea {...f} ref={area} data-first className="ak-input" rows={3} maxLength={500} placeholder="Say what should change" value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
          {decide.isError && !decide.isPending && <FormError error={decide.error} />}
        </Sheet>
      )}
    </div>
  );
}

// --- on its way ----------------------------------------------------------------------------------------------

export const Answering = () => (
  <div className="cm-answering" role="status">
    <AgentFace small /><span>RiskPredict is looking into it</span><i aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" />
  </div>
);

function Failed({ o, onRetry, onDiscard }: { o: Outgoing; onRetry: () => void; onDiscard: () => void }) {
  return (
    <div className="cm-failed">
      <FormError error={o.error} />
      <div className="ak-acts"><Btn onClick={onRetry}>Try again</Btn><Btn className="txt" onClick={onDiscard}>Discard</Btn></div>
    </div>
  );
}

export function OutgoingRow({ o, me, people, onRetry, onDiscard }: { o: Outgoing; me: string; people: Person[]; onRetry: () => void; onDiscard: () => void }) {
  const at = new Date(o.at).toISOString();
  return (
    <Row id={o.key} mine name={me} time={at} label={`${me}, ${o.error ? 'not sent' : 'sending'}`}
      body={<>
        {o.body && <Words text={o.body.trim()} people={people} />}
        {o.doc && (
          <div className="cm-doc">
            <DocHead d={o.doc} />
            {o.approver && <div className="cd-state"><p className="cd-word"><Sym name="history" size={16} pen={2} />Waiting for {o.approver.name}</p></div>}
          </div>
        )}
      </>}>
      {o.error ? <Failed o={o} onRetry={onRetry} onDiscard={onDiscard} />
        : asksAgent(o.body) ? <Answering /> : <p className="cm-sending" role="status"><Spin size={11} />Sending</p>}
    </Row>
  );
}
