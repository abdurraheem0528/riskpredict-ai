// A new chat, before anything is asked: who and when, where the company stands, what happened since the last visit,
// and four things to ask that show what this can do. Everything here is read from the API; nothing is made up.
import { useState } from 'react';
import { canEdit, isReadOnlyRole, useSession } from '../../app/Session';
import { useWorkspaceState } from '../../app/TopBar';
import { useBriefing } from '../../assistant/api';
import { CardView } from '../../assistant/cards';
import { errorText } from '../../api/errors';
import { ago, plural } from '../../lib/format';
import { Link, navigate } from '../../lib/router';
import { useAgentHome, useTaskActions, type Home, type Result } from './api';
import { AgentIcon, type AgentIconName } from './icons';
import { viewTo } from './place';
import { Btn } from './views/kit';

const SUGGESTIONS: [string, AgentIconName][] = [
  ['Make a board deck', 'board_deck'],
  ['Brief me every Monday at 9', 'calendar'],
  ['What changed this week?', 'change'],
  ['What if the Suez Canal closes?', 'scenario_report'],
];
const SHOWN = 3;

function greeting(name: string | null, hour = new Date().getHours()) {
  const part = hour >= 5 && hour < 12 ? 'Good morning' : hour >= 12 && hour < 18 ? 'Good afternoon' : 'Good evening';
  const first = name?.trim().split(/\s+/)[0];
  return first ? `${part}, ${first}` : part;
}

function Row({ icon, title, sub, time, go }: { icon: AgentIconName; title: string; sub?: string | null; time?: string; go: () => void }) {
  return (
    <li>
      <button type="button" className="row" onClick={go}>
        <span className="ag-lead"><AgentIcon name={icon} /></span>
        <span className="rt"><b>{title}</b>{sub && <small>{sub}</small>}</span>
        {time && <time className="ag-time">{time}</time>}
        <AgentIcon name="right" size={16} />
      </button>
    </li>
  );
}

/** What waits for this person: what moved, what was made for them, and what they were asked to approve. */
function Since({ home }: { home: Home }) {
  const { workspace } = useSession();
  const { read } = useTaskActions(workspace.id);
  const [open, setOpen] = useState(false);
  const moved = home.changes?.total ? home.changes : null;
  if (!moved && !home.results.length && !home.approvals) return null;
  const see = (r: Result) => {
    if (r.document_id) {
      read.mutate([r.id]);
      navigate(`${viewTo('documents')}&id=${r.document_id}`);
    } else navigate(`${viewTo('tasks')}&id=${r.task_id}`);
  };
  const more = home.unread - Math.min(home.results.length, SHOWN);
  return (
    <section aria-label="Since you were last here" className="ag-since">
      <h2>{home.last_seen_at ? 'Since you were last here' : 'New for you'}</h2>
      <ul className="grp list">
        {moved && (
          <li>
            <button type="button" className="row" aria-expanded={open} onClick={() => setOpen(!open)}>
              <span className="ag-lead"><AgentIcon name="change" /></span>
              <span className="rt"><b>{moved.text}</b></span>
              <span className={`ag-turn${open ? ' on' : ''}`}><AgentIcon name="down" size={16} /></span>
            </button>
            {open && <div className="ag-inline"><CardView card={{ kind: 'changes', changes: moved }} /></div>}
          </li>
        )}
        {home.results.slice(0, SHOWN).map((r) => (
          <Row key={r.id} icon={r.document_id ? 'documents' : r.status === 'failed' ? 'close' : 'watch'} title={r.headline} sub={r.detail ?? r.task_title} time={ago(r.created_at)} go={() => see(r)} />
        ))}
        {more > 0 && <Row icon="tasks" title={`${more} more in Tasks`} go={() => navigate(viewTo('tasks'))} />}
        {home.approvals > 0 && <Row icon="approve" title={`${plural(home.approvals, 'document')} ${home.approvals === 1 ? 'waits' : 'wait'} for your approval`} sub="In your channels" go={() => navigate(viewTo('channels'))} />}
      </ul>
    </section>
  );
}

/** The one step that makes everything else work. */
function FirstStep({ pending }: { pending: string | null }) {
  const { role, portalRole } = useSession();
  const editor = canEdit(role) && !isReadOnlyRole(role, portalRole);
  return (
    <section className="ag-first" aria-label="First step">
      <span className="ag-first-i"><AgentIcon name="supplier_report" size={24} /></span>
      <h2>{!editor ? 'No suppliers here yet' : pending ? 'Check your supplier list' : 'Start with your suppliers'}</h2>
      <p>{!editor ? 'Ask your risk manager to add the supplier list. Then I can tell you which risks touch your company.'
        : pending ? 'Your list is in. Check how its columns were read, and I can start on your own suppliers and routes.'
          : 'Connect the sheet you already use, or upload a list. Then I can tell you which risks touch your own suppliers and routes.'}</p>
      {editor && <Btn pri onClick={() => navigate(pending ? `/sources/${pending}/confirm` : '/connect')}>{pending ? 'Check the list' : 'Add your suppliers'}</Btn>}
    </section>
  );
}

export function Welcome({ onSay }: { onSay: (text: string, from: HTMLElement) => void }) {
  const { user, workspace } = useSession();
  const { ready, sources } = useWorkspaceState();
  const briefing = useBriefing(workspace.id);
  const home = useAgentHome(workspace.id);
  const b = briefing.data;
  const risks = b?.cards.find((c) => c.kind === 'risks');
  const empty = sources.isSuccess && !ready;
  const pending = sources.data?.items.find((s) => s.status === 'new' || s.status === 'mapping_suggested')?.id ?? null;
  return (
    <div className="hxp ag-welcome">
      <header>
        <h2 className="ag-hello">{greeting(user.display_name)}</h2>
        {!empty && (b ? <p>{b.headline}</p> : briefing.isPending && <p className="ag-bone" role="status" aria-label="Loading today’s risks" />)}
      </header>
      {home.data && <Since home={home.data} />}
      {empty ? <FirstStep pending={pending} /> : (
        <>
          {briefing.isPending ? <section className="ag-risks" aria-hidden="true"><h2>Top risks</h2><div className="grp ag-hold">{[0, 1, 2].map((i) => <i key={i} />)}</div></section>
            : briefing.isError && !b ? <p className="ag-note">Today’s risks did not load. {errorText(briefing.error)} <button type="button" onClick={() => void briefing.refetch()}>Try again</button></p>
              : risks?.kind === 'risks' && risks.items.length > 0 && (
                <section className="ag-risks" aria-label="Top risks">
                  <h2>Top risks {risks.total > SHOWN && <Link to="/register">All {risks.total}<AgentIcon name="right" size={14} /></Link>}</h2>
                  <CardView card={risks} limit={SHOWN} />
                </section>
              )}
          <ul className="ag-ideas" aria-label="Try one of these">
            {SUGGESTIONS.map(([text, icon]) => (
              <li key={text}><button type="button" onClick={(e) => onSay(text, e.currentTarget)}><AgentIcon name={icon} /><span>{text}</span></button></li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
