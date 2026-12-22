// A channel's sheets: make one, rename it, change who is on it, and share a document into it.
import { useRef, useState } from 'react';
import { useSession } from '../../../app/Session';
import { ApiError } from '../../../api/errors';
import { navigate } from '../../../lib/router';
import { useChannelActions, useDocuments, usePeople, type Channel, type ChannelDetail, type Doc, type Person } from '../api';
import { channelTo, viewTo } from '../place';
import { Btn, Face, Field, Finder, FormError, Nothing, Seg, Sheet, SkeletonRows, Sym, Trouble, useGrow } from './kit';
import { ChooseApprover, NOBODY } from './Share';
import { ORIGIN, when } from './words';
import './channel.css';

/** A name as it is typed, in the form the server takes: small letters, numbers and dashes. */
export const typedName = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-/, '').slice(0, 40);
export const finalName = (v: string) => typedName(v).replace(/-$/, '');

/** What the server said about the name, to put under the field. */
const nameProblem = (e: unknown) => (e instanceof ApiError ? (e.errors.find((x) => x.field === '/name')?.message ?? (e.status === 409 ? e.detail : undefined)) : undefined) ?? null;

type Who = 'workspace' | 'private';
const WHO = [{ value: 'workspace', label: 'Everyone' }, { value: 'private', label: 'Only some people' }] as const;

/** Everyone, or the people ticked. The person themselves is always on it, so they are not listed. */
function WhoIsIn({ who, onWho, chosen, onChosen }: { who: Who; onWho: (w: Who) => void; chosen: string[]; onChosen: (ids: string[]) => void }) {
  const { user, workspace } = useSession();
  const people = usePeople(workspace.id);
  const others = (people.data ?? []).filter((p) => p.id !== user.id);
  return (
    <div className="ak-field">
      <span className="ak-lbl">Who is in it</span>
      <Seg label="Who is in it" value={who} options={WHO} onChange={onWho} />
      {who === 'workspace' ? <small>Everyone in {workspace.name} can read and post.</small> : <>
        {people.isPending ? <SkeletonRows rows={2} label="Loading people" />
          : people.isError && !people.data ? <Trouble compact error={people.error} retry={() => void people.refetch()} title="The people did not load" />
            : (
              <ul className="ch-pick" aria-label="People">
                {others.map((p) => {
                  const on = chosen.includes(p.id);
                  return (
                    <li key={p.id}>
                      <button type="button" role="checkbox" aria-checked={on} onClick={() => onChosen(on ? chosen.filter((x) => x !== p.id) : [...chosen, p.id])}>
                        <Face name={p.name} small /><span>{p.name}</span><i>{on && <Sym name="check" size={13} pen={2.6} />}</i>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
        <small>{chosen.length ? 'You and the people you tick can read and post.' : 'Only you for now. You can add people later.'}</small>
      </>}
    </div>
  );
}

function NameField({ value, onChange, error, onEnter }: { value: string; onChange: (v: string) => void; error: string | null; onEnter: () => void }) {
  return (
    <Field label="Name" error={error} hint="Small letters, numbers and dashes, like supply-chain.">
      {(p) => (
        <span className="ch-name">
          <Sym name="channel" size={16} />
          <input {...p} data-first className="ak-input" type="text" value={value} autoComplete="off" autoCapitalize="none" spellCheck={false}
            onChange={(e) => onChange(typedName(e.target.value))} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); onEnter(); } }} />
        </span>
      )}
    </Field>
  );
}

export function NewChannelDialog({ onClose, onMade }: { onClose: () => void; onMade?: (c: Channel) => void }) {
  const { workspace } = useSession();
  const { create } = useChannelActions(workspace.id);
  const [name, setName] = useState('');
  const [who, setWho] = useState<Who>('workspace');
  const [chosen, setChosen] = useState<string[]>([]);
  const ready = finalName(name).length >= 2;
  const error = create.isError ? nameProblem(create.error) : null;
  const make = () => {
    if (!ready || create.isPending) return;
    create.mutate({ name: finalName(name), visibility: who, member_ids: who === 'private' ? chosen : [] }, {
      onSuccess: (c) => {
        if (onMade) return onMade(c);
        onClose();
        navigate(channelTo(c.id));
      },
    });
  };
  return (
    <Sheet title="New channel" sub="A place for your team to talk about risks, share documents and approve them." onClose={onClose} busy={create.isPending}
      foot={<><Btn onClick={onClose} disabled={create.isPending}>Cancel</Btn><Btn pri busy={create.isPending} disabled={!ready} onClick={make}>Create</Btn></>}>
      <NameField value={name} error={error} onChange={(v) => { setName(v); create.reset(); }} onEnter={make} />
      <WhoIsIn who={who} onWho={setWho} chosen={chosen} onChosen={setChosen} />
      {create.isError && !error && <FormError error={create.error} />}
    </Sheet>
  );
}

export function RenameSheet({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const { workspace } = useSession();
  const { update } = useChannelActions(workspace.id);
  const [name, setName] = useState(channel.name);
  const error = update.isError ? nameProblem(update.error) : null;
  const ready = finalName(name).length >= 2;
  const save = () => {
    if (!ready || update.isPending) return;
    if (finalName(name) === channel.name) return onClose();
    update.mutate({ id: channel.id, name: finalName(name) }, { onSuccess: onClose });
  };
  return (
    <Sheet size="s" title="Rename channel" onClose={onClose} busy={update.isPending}
      foot={<><Btn onClick={onClose} disabled={update.isPending}>Cancel</Btn><Btn pri busy={update.isPending} disabled={!ready} onClick={save}>Rename</Btn></>}>
      <NameField value={name} error={error} onChange={(v) => { setName(v); update.reset(); }} onEnter={save} />
      {update.isError && !error && <FormError error={update.error} />}
    </Sheet>
  );
}

export function PeopleSheet({ channel, onClose }: { channel: ChannelDetail; onClose: () => void }) {
  const { user, workspace } = useSession();
  const { update } = useChannelActions(workspace.id);
  const [who, setWho] = useState<Who>(channel.visibility);
  const [chosen, setChosen] = useState<string[]>(() => (channel.visibility === 'private' ? channel.members.filter((p) => p.id !== user.id).map((p) => p.id) : []));
  const save = () => update.mutate({ id: channel.id, visibility: who, ...(who === 'private' ? { member_ids: chosen } : {}) }, { onSuccess: onClose });
  return (
    <Sheet title={`People in #${channel.name}`} onClose={onClose} busy={update.isPending}
      foot={<><Btn onClick={onClose} disabled={update.isPending}>Cancel</Btn><Btn pri busy={update.isPending} onClick={save}>Save</Btn></>}>
      <WhoIsIn who={who} onWho={setWho} chosen={chosen} onChosen={setChosen} />
      {update.isError && !update.isPending && <FormError error={update.error} />}
    </Sheet>
  );
}

/** One of the person's own documents, a few words, and who should approve it. It is posted by the caller. */
export function SharePostSheet({ ws, channel, people, start, thread, onShare, onClose }: {
  ws: string; channel: string; people: Person[]; start: string; thread: boolean;
  onShare: (doc: Doc, text: string, approver: Person | null) => void; onClose: () => void;
}) {
  const docs = useDocuments(ws);
  const [chosen, setChosen] = useState<string | null>(null);
  const [text, setText] = useState(start);
  const [approver, setApprover] = useState(NOBODY);
  const area = useRef<HTMLTextAreaElement>(null);
  useGrow(area, text);
  const list = docs.data?.items ?? [];
  const doc = list.find((d) => d.id === chosen) ?? list[0];
  const share = () => {
    onShare(doc, text, people.find((p) => p.id === approver) ?? null);
    onClose();
  };
  return (
    <Sheet title={thread ? 'Share a document in this thread' : `Share a document in #${channel}`} sub="The channel gets a copy as it is now. Changes you make later stay with you." onClose={onClose}
      foot={doc && <><Btn onClick={onClose}>Cancel</Btn><Btn pri onClick={share}>Share</Btn></>}>
      {docs.isPending ? <SkeletonRows rows={2} label="Loading your documents" />
        : docs.isError && !docs.data ? <Trouble compact error={docs.error} retry={() => void docs.refetch()} title="Your documents did not load" />
          : !doc ? (
            <Nothing icon="documents" title="You have no document yet" text="Make one in Documents, or ask for one in a chat. Then share it here.">
              <div className="ak-acts"><Btn pri onClick={() => { onClose(); navigate(viewTo('documents')); }}>Go to Documents</Btn></div>
            </Nothing>
          ) : <>
            <div className="ak-field ch-docpick">
              <span className="ak-lbl">Document</span>
              <Finder label="Document" text={doc.title} picked={doc.id} placeholder="Search your documents" none="No documents." onPick={(r) => setChosen(r.id)}
                groups={[{ rows: list.map((d) => ({ id: d.id, label: d.title, note: `${d.summary} · ${when(d.updated_at)}, ${ORIGIN[d.origin]}`, lead: <Sym name={d.kind} size={18} /> })) }]} />
              <small>{doc.summary}</small>
            </div>
            <Field label="Message">{(p) => <textarea {...p} ref={area} data-first className="ak-input" rows={3} maxLength={4000} placeholder="Say what it is for" value={text} onChange={(e) => setText(e.target.value)} />}</Field>
            <div className="ak-field"><span className="ak-lbl">Approval</span><ChooseApprover people={people} value={approver} onChange={setApprover} /></div>
          </>}
    </Sheet>
  );
}
