// A new conversation: the Agent speaks first, from what is really in the workspace (AgentHome.opening, written by
// api/agent/opening.py): what changed since the person was last here, what waits for them, and one thing it can do next.
import { canEdit, isReadOnlyRole, useSession } from '../../app/Session';
import { useWorkspaceState } from '../../app/TopBar';
import { useBriefing } from '../../assistant/api';
import { CardView } from '../../assistant/cards';
import { messagesOf, Said } from '../../assistant/say';
import { navigate } from '../../lib/router';
import { useAgentHome, type Changes } from './api';
import type { Opening } from './conversations';
import { Btn } from './views/kit';

const SHOWN = 3;

/** What to look at first: what got worse, then what is new. The card counts the rest. */
function foremost(c: Changes): Changes {
  let room = SHOWN;
  const few = (list: Changes['up']) => {
    const some = list.slice(0, room);
    room -= some.length;
    return some;
  };
  return { ...c, up: few(c.up), new: few(c.new), down: few(c.down), closed: few(c.closed) };
}

/** Three dots in a bubble: it is about to say something. */
export const Typing = ({ label }: { label: string }) => (
  <div className="say say-wait" role="status" aria-label={label}><span className="ag-dots"><i /><i /><i /></span></div>
);

export function Welcome({ began, onSay }: {
  /** The person has answered: what was said stays as it was, without the answers to choose from. */
  began?: Opening;
  onSay: (text: string, from: HTMLElement) => void;
}) {
  const { workspace, role, portalRole } = useSession();
  const { ready, sources } = useWorkspaceState();
  const home = useAgentHome(workspace.id);
  const briefing = useBriefing(workspace.id);
  if (began) return <div className="ag-answer says"><Said text={began.text} links={began.links} /></div>;
  if (home.isPending) return <div className="ag-answer says"><Typing label="Loading what is new" /></div>;
  if (!home.data) {
    return (
      <div className="ag-answer says">
        <Said text="I couldn’t load what’s new just now. You can still ask me anything." />
        <ul className="ag-follow"><li><button type="button" className="gc-btn" onClick={() => void home.refetch()}>Try again</button></li></ul>
      </div>
    );
  }
  const { opening, changes } = home.data;
  const [first, ...rest] = opening.messages;
  if (sources.isSuccess && !ready) {
    const editor = canEdit(role) && !isReadOnlyRole(role, portalRole);
    const list = sources.data?.items.find((s) => s.status === 'new' || s.status === 'mapping_suggested')?.id;
    return (
      <div className="ag-answer says">
        <Said text={[first, !editor ? 'Your risk manager can add the supplier list. Once it is in, I’ll tell you what touches your company.'
          : list ? 'Your supplier list is in. Have a look at how I read its columns, and I’ll start on it.' : rest.join('\n---\n')].join('\n---\n')} />
        {editor && <div className="ag-first"><Btn pri onClick={() => navigate(list ? `/sources/${list}/confirm` : '/connect')}>{list ? 'Look at the list' : 'Add your suppliers'}</Btn></div>}
      </div>
    );
  }
  const risks = briefing.data?.cards.find((c) => c.kind === 'risks');
  const card = changes?.total ? { kind: 'changes' as const, changes: foremost(changes) } : risks?.kind === 'risks' && risks.items.length ? risks : null;
  return (
    <div className="ag-answer says">
      <Said text={first} links={opening.links} />
      {card && <CardView card={card} limit={SHOWN} more />}
      {!!rest.length && <Said text={rest.join('\n---\n')} links={opening.links.filter((l) => !messagesOf(first).join('\n').includes(l.text))} />}
      {!!opening.replies.length && (
        <ul className="ag-follow" aria-label="Answer with one of these">
          {opening.replies.map((s) => <li key={s}><button type="button" className="gc-btn" onClick={(e) => onSay(s, e.currentTarget)}>{s}</button></li>)}
        </ul>
      )}
    </div>
  );
}
