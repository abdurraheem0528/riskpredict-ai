// What the Agent did for this person, newest first: what was asked, what changed, who confirmed it and how it ended,
// with a way back to where it happened. It is a record: nothing here changes anything.
import { useSession } from '../../../app/Session';
import { Link } from '../../../lib/router';
import { useActivity } from '../api';
import { AgentIcon } from '../icons';
import { chatTo } from '../place';
import { Btn, Nothing, SkeletonRows, Trouble } from './kit';
import { when } from './words';
import type { S } from '../../../api/queries';
import './activity.css';

const ENDED: Record<S['AgentActivity']['outcome'], string> = { done: 'Done', waiting: 'Waiting for your click', declined: 'Not done', failed: 'Did not work' };
const FROM: Record<S['AgentActivity']['source'], string> = { chat: 'You asked', task: 'A task ran', channel: 'Asked in a channel' };

function Row({ a }: { a: S['AgentActivity'] }) {
  return (
    <li>
      <div className="act-top"><span>{FROM[a.source]} · <time dateTime={a.at}>{when(a.at)}</time></span><span className={`act-how act-${a.outcome}`}>{ENDED[a.outcome]}</span></div>
      <h2>{a.request}</h2>
      {a.changed.length > 0 && <ul className="act-changed" aria-label="What changed">{a.changed.map((c, i) => <li key={i}>{c}</li>)}</ul>}
      {a.approved_by && <p>Confirmed by {a.approved_by}</p>}
      {a.looked_at.length > 0 && <p>Looked at: {a.looked_at.join(', ')}</p>}
      {a.link && <Link to={a.link.to} className="act-go">{a.link.label}<AgentIcon name="right" size={15} /></Link>}
    </li>
  );
}

export function ActivityView() {
  const { workspace } = useSession();
  const list = useActivity(workspace.id);
  const rows = list.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div className="hxp agv act">
      <div className="ak-col">
        <header className="ak-head"><div><h1>Activity</h1><p>What RiskPredict did when you asked</p></div></header>
        {list.isPending && <SkeletonRows rows={5} lines={3} />}
        {list.isError && !list.data && <Trouble error={list.error} retry={() => void list.refetch()} title="Your activity did not load" />}
        {list.isSuccess && !rows.length && (
          <Nothing title="Nothing yet" text="Everything you ask is recorded here, with what changed.">
            <Link to={chatTo(null)} className="act-go">Ask something<AgentIcon name="right" size={15} /></Link>
          </Nothing>
        )}
        {rows.length > 0 && <ul className="act-list" aria-label="Activity">{rows.map((a) => <Row key={a.id} a={a} />)}</ul>}
        {list.isFetchNextPageError && <Trouble compact error={list.error} retry={() => void list.fetchNextPage()} />}
        {list.hasNextPage && !list.isFetchNextPageError && <div className="act-more"><Btn busy={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>Show more</Btn></div>}
      </div>
    </div>
  );
}
