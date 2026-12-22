// Every channel as a list: the phone's Channels tab and the rail's icon open it (?view=channels).
import { useSession } from '../../app/Session';
import { ago, plural } from '../../lib/format';
import { Link } from '../../lib/router';
import { useChannels } from './api';
import { AgentIcon } from './icons';
import { channelTo } from './place';
import { Btn, Nothing, SkeletonRows, Trouble } from './views/kit';

export function Channels({ onNew }: { onNew: () => void }) {
  const { workspace } = useSession();
  const channels = useChannels(workspace.id);
  const items = channels.data?.items ?? [];
  if (channels.isError && !channels.data) return <div className="hxp ag-page"><Trouble error={channels.error} retry={() => void channels.refetch()} title="Your channels did not load" /></div>;
  return (
    <div className="hxp ag-page">
      <div className="ag-page-head">
        <h1>Channels</h1>
        {items.length > 0 && <Btn pri icon="plus" onClick={onNew}>New channel</Btn>}
      </div>
      {channels.isPending ? <SkeletonRows rows={3} label="Loading your channels" /> : !items.length ? (
        <Nothing icon="channel" title="No channels yet" text="A channel is where your team shares documents, asks for approval and asks @RiskPredict together.">
          <Btn pri icon="plus" onClick={onNew}>New channel</Btn>
        </Nothing>
      ) : (
        <ul className="grp list" aria-label="Channels">
          {items.map((c) => (
            <li key={c.id}>
              <Link className="row" to={channelTo(c.id)}>
                <span className="ag-lead"><AgentIcon name={c.visibility === 'private' ? 'lock' : 'channel'} /></span>
                <span className="rt"><b>{c.name}</b>{c.purpose && <small className="ag-purpose">{c.purpose}</small>}<small>{[c.visibility === 'private' ? `Private, ${plural(c.people, 'person', 'people')}` : 'Everyone', c.last_post_at ? `last post ${ago(c.last_post_at)}` : 'no posts yet', ...(c.mentions ? ['mentioned you'] : [])].join(' · ')}</small></span>
                {c.unread > 0 && <span className="ag-n" title={`${c.unread} unread`}>{c.unread > 99 ? '99+' : c.unread}<span className="vh"> unread</span></span>}
                <AgentIcon name="right" size={16} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
