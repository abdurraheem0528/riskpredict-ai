// Catch me up: what was missed in a channel, for the person who asks. Each point goes to the post it comes from.
import { useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api, unwrap } from '../../../api/client';
import type { S } from '../../../api/queries';
import { wsh } from '../../../api/workspace';
import { plural } from '../../../lib/format';
import { Btn, FormError, Seg, Sheet, SkeletonRows } from './kit';

export type CatchScope = 'unread' | 'day' | 'week' | 'thread';
const SCOPES = [{ value: 'unread', label: 'Unread' }, { value: 'day', label: 'Last day' }, { value: 'week', label: 'Last week' }] as const;
const GROUPS = [['about', 'What it was about'], ['decided', 'Decided'], ['open', 'Still open'], ['todo', 'To do']] as const;

export function CatchUp({ ws, channel, name, thread, onOpen, onClose }: {
  ws: string; channel: string; name: string; thread?: string; onOpen: (thread: string) => void; onClose: () => void;
}) {
  const [scope, setScope] = useState<CatchScope>(thread ? 'thread' : 'unread');
  const read = useMutation({
    mutationFn: (v: CatchScope): Promise<S['AgentCatchUp']> => unwrap(api.POST('/v1/agent/channels/{channel_id}/catchup', {
      params: { header: wsh(ws), path: { channel_id: channel } }, body: { scope: v, ...(v === 'thread' ? { post_id: thread } : {}) },
    })),
  });
  const { mutate } = read;
  useEffect(() => mutate(scope), [mutate, scope]);
  const got = read.data;
  return (
    <Sheet title={thread ? 'This thread so far' : `Catch up on #${name}`} sub="Made from the posts, and only you see it." onClose={onClose}
      foot={<Btn pri onClick={onClose}>Done</Btn>}>
      {!thread && <Seg label="Which posts" value={scope as 'unread' | 'day' | 'week'} options={SCOPES} onChange={setScope} />}
      {read.isError ? <FormError error={read.error} />
        : read.isPending || !got ? <SkeletonRows rows={3} label="Reading the posts" />
          : !got.count ? <p className="ch-none">{scope === 'unread' ? 'Nothing is unread.' : 'Nobody posted in that time.'}</p>
            : <>
              <p className="ch-none">{got.source === 'model' ? `From ${plural(got.count, 'post', 'posts')}.` : `The main posts, out of ${got.count}.`}</p>
              {GROUPS.map(([group, label]) => {
                const points = got.points.filter((p) => p.group === group);
                return points.length > 0 && (
                  <section key={group} className="ch-caught" aria-label={label}>
                    {got.source === 'model' && <h3>{label}</h3>}
                    <ul>{points.map((p, i) => <li key={i}><span>{p.text}</span><Btn onClick={() => { onClose(); onOpen(p.thread_id); }}>See post</Btn></li>)}</ul>
                  </section>
                );
              })}
            </>}
    </Sheet>
  );
}
