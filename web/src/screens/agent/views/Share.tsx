// Share a document in a channel: which channel, a few words, and who should approve it.
import { useRef, useState } from 'react';
import { useSession } from '../../../app/Session';
import { useToast } from '../../../app/Toast';
import { navigate } from '../../../lib/router';
import { useChannel, useChannelActions, useChannels, usePeople, type Channel, type Doc, type Person } from '../api';
import { Btn, Choose, Face, Field, FormError, Nothing, Sheet, SkeletonRows, Sym, Trouble, useGrow } from './kit';
import { NewChannelDialog } from './Channel';

export const channelTo = (id: string) => `/agent?channel=${id}`;
export const NOBODY = 'nobody';

/** The people who can see a channel, without the person themselves: who can be asked to approve. */
export function useApprovers(ws: string, channel: Pick<Channel, 'id' | 'visibility'> | undefined): Person[] {
  const { user } = useSession();
  const everyone = usePeople(ws);
  const detail = useChannel(ws, channel?.id ?? '');
  const people = channel?.visibility === 'private' ? detail.data?.members : (everyone.data ?? detail.data?.members);
  return (people ?? []).filter((p) => p.id !== user.id);
}
export function ChooseApprover({ people, value, onChange }: { people: Person[]; value: string; onChange: (id: string) => void }) {
  return (
    <Choose label="Who approves it" value={value} onChange={onChange}
      options={[{ value: NOBODY, label: 'No approval needed' }, ...people.map((p, i) => ({ value: p.id, label: p.name, lead: <Face name={p.name} small />, line: i === 0 }))]} />
  );
}

export function ShareSheet({ ws, doc, onClose }: { ws: string; doc: Pick<Doc, 'id' | 'title'>; onClose: () => void }) {
  const toast = useToast();
  const channels = useChannels(ws);
  const [chosen, setChosen] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [approver, setApprover] = useState(NOBODY);
  const [making, setMaking] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useGrow(area, text);
  const list = channels.data?.items ?? [];
  const channel = list.find((c) => c.id === chosen) ?? list[0];
  const people = useApprovers(ws, channel);
  const { send } = useChannelActions(ws);
  const who = people.some((p) => p.id === approver) ? approver : NOBODY;
  const share = () => send.mutate({ id: channel.id, body: text.trim(), document_id: doc.id, ...(who === NOBODY ? {} : { approver_id: who }) }, {
    onSuccess: () => {
      onClose();
      toast({ text: `Shared in #${channel.name}`, action: { label: 'Open', run: () => navigate(channelTo(channel.id)) } });
    },
  });
  if (making) return <NewChannelDialog onClose={() => setMaking(false)} onMade={(c) => { setChosen(c.id); setMaking(false); }} />;
  return (
    <Sheet title={`Share “${doc.title}”`} sub="The channel gets a copy as it is now. Changes you make later stay with you." onClose={onClose} busy={send.isPending}
      foot={channel && <><Btn onClick={onClose} disabled={send.isPending}>Cancel</Btn><Btn pri busy={send.isPending} onClick={share}>Share</Btn></>}>
      {channels.isPending ? <SkeletonRows rows={2} />
        : channels.isError && !channels.data ? <Trouble compact error={channels.error} retry={() => void channels.refetch()} title="The channels did not load" />
          : !channel ? <Nothing icon="channel" title="There is no channel yet" text="A channel is where the team sees a document, talks about it and approves it."><div className="ak-acts"><Btn pri icon="plus" onClick={() => setMaking(true)}>New channel</Btn></div></Nothing>
            : <>
              <div className="ak-field"><span className="ak-lbl">Channel</span>
                <Choose first label="Channel" value={channel.id} onChange={setChosen} options={list.map((c) => ({ value: c.id, label: c.name, note: c.visibility === 'private' ? `${c.people} people` : 'Everyone', lead: <Sym name={c.visibility === 'private' ? 'lock' : 'channel'} size={16} /> }))} />
              </div>
              <Field label="Message">{(p) => <textarea {...p} ref={area} className="ak-input" rows={3} maxLength={4000} placeholder="Say what it is for" value={text} onChange={(e) => setText(e.target.value)} />}</Field>
              <div className="ak-field"><span className="ak-lbl">Approval</span><ChooseApprover people={people} value={who} onChange={setApprover} /></div>
              {send.isError && !send.isPending && <FormError error={send.error} />}
            </>}
    </Sheet>
  );
}
