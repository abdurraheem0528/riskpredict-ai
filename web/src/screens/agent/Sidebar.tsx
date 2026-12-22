// The Agent's sidebar: the four places, the channels, and the person's chats (pinned first). The same classes and
// menus as the other two views (exec/Frame.tsx, hig.css). Narrower windows show it as a rail, with the lists in a
// drawer; on a phone it is only the drawer.
import type { ReactNode, Ref } from 'react';
import { AccountMenu, WorkspaceMenu } from '../../app/TopBar';
import { canAdmin, useSession } from '../../app/Session';
import { PORTAL_META } from '../../api/portal';
import type { Chat } from '../../assistant/api';
import { initials } from '../../lib/format';
import { Link, navigate } from '../../lib/router';
import { useViews } from '../exec/Frame';
import { useChannels, useTasks } from './api';
import { useChatList } from './chats';
import type { Overview } from './conversations';
import { AgentIcon, type AgentIconName } from './icons';
import { Folders } from './Organise';
import { channelTo, chatTo, viewTo, type Place, type ViewName } from './place';
import { MenuButton } from './views/kit';

export type ChatAsk = { ask: 'rename' | 'delete' | 'move' | 'export' | 'share'; chat: Pick<Chat, 'id' | 'title'> & { folder_id?: string | null } };
export type FolderAsk = { ask: 'folder'; folder?: { id: string; name: string } } | { ask: 'unfolder'; folder: { id: string; name: string } };
export type SidebarOpen = 'ws' | 'acct' | null;

const PLACES: [ViewName, string, AgentIconName][] = [['tasks', 'Tasks', 'tasks'], ['documents', 'Documents', 'documents'], ['memory', 'Memory', 'memory']];

export const chatMenu = (chat: Chat, act: { pin: () => void; ask: (x: ChatAsk) => void; branch: () => void }) => [
  { label: 'Rename', icon: 'pencil' as const, run: () => act.ask({ ask: 'rename', chat }) },
  { label: chat.pinned ? 'Unpin' : 'Pin', icon: 'pin' as const, run: act.pin },
  { label: 'Move to folder', icon: 'folder' as const, run: () => act.ask({ ask: 'move', chat }) },
  { label: 'Branch', icon: 'branch' as const, line: true, run: act.branch },
  { label: 'Export', icon: 'download' as const, run: () => act.ask({ ask: 'export', chat }) },
  { label: 'Share to a channel', icon: 'share' as const, run: () => act.ask({ ask: 'share', chat }) },
  { label: 'Repeat this', icon: 'refresh' as const, run: () => navigate(`/agent?view=tasks&new=job&chat=${chat.id}`) },
  { label: 'Delete', icon: 'trash' as const, line: true, run: () => act.ask({ ask: 'delete', chat }) },
];

function Count({ n, what }: { n: number; what: string }) {
  return n > 0 ? <span className="bdg" title={`${n} ${what}`}>{n > 99 ? '99+' : n}<span className="vh"> {what}</span></span> : null;
}

function Group({ title, action, children }: { title: string; action: ReactNode; children: ReactNode }) {
  return <section className="ag-group" aria-label={title}><header><h2 className="hsg">{title}</h2>{action}</header>{children}</section>;
}

export function Sidebar({ ref, place, open, onOpen, drawer, onNewChat, onNewChannel, onSearch, onLists, onMfa, onPin, onAsk, onBranch, onComeBack, unseen, working, away }: Overview & {
  ref: Ref<HTMLElement>;
  place: Place;
  open: SidebarOpen;
  onOpen: (open: SidebarOpen) => void;
  drawer: boolean;
  onNewChat: () => void;
  onNewChannel: () => void;
  onSearch: () => void;
  /** The rail's way to the channels and chats. */
  onLists: () => void;
  onMfa: () => void;
  onPin: (chat: Chat) => void;
  onAsk: (x: ChatAsk | FolderAsk) => void;
  onBranch: (chat: Chat) => void;
  /** To a new conversation that is still being answered, and so is not in the list yet. */
  onComeBack: (key: string) => void;
}) {
  const { user, workspace, role, portalRole } = useSession();
  const ws = workspace.id;
  const tasks = useTasks(ws);
  const channels = useChannels(ws);
  const pinned = useChatList(ws, { pinned: true });
  const recent = useChatList(ws, { pinned: false });
  const news = useChatList(ws, { unread: true }); // what the Agent began or added to stands on top until opened
  const others = useViews('agent').filter((v) => v.key !== 'agent');
  const list = channels.data?.items ?? [];
  const top = news.data?.pages.flatMap((p) => p.items) ?? [];
  const chats = [...top, ...[pinned, recent].flatMap((q) => q.data?.pages.flatMap((p) => p.items) ?? []).filter((c) => !top.some((t) => t.id === c.id) && (c.pinned || !c.folder_id))];
  const loading = pinned.isPending || recent.isPending;
  const failed = !loading && (pinned.isError || recent.isError);
  const unread = list.reduce((sum, c) => sum + c.unread, 0);
  const here = (on: boolean) => (on ? ('page' as const) : undefined);
  const row = (c: Chat) => {
    const fresh = unseen.has(c.id) || (c.unread && !(place.at === 'chat' && place.id === c.id));
    return (
      <li key={c.id} className="ag-chat" draggable onDragStart={(e) => { e.dataTransfer.setData('text/rp-chat', c.id); e.dataTransfer.effectAllowed = 'move'; }}>
        <Link className={`si${fresh ? ' ag-unread' : ''}`} to={chatTo(c.id)} title={c.title} aria-current={here(place.at === 'chat' && place.id === c.id)}>
          <span>{c.title}</span>
          {working.has(c.id) ? <span className="gc-spin" role="img" aria-label="Working on an answer" />
            : fresh ? <span className="ag-dot" role="img" aria-label={c.unread ? 'Not opened yet' : 'New answer'} />
              : c.pinned && <><span className="vh">Pinned</span><AgentIcon name="pin" size={14} /></>}
        </Link>
        <MenuButton label={`Options for ${c.title}`} className="hib ag-opt" items={chatMenu(c, { pin: () => onPin(c), ask: onAsk, branch: () => onBranch(c) })} />
      </li>
    );
  };

  return (
    <aside id="hx-sections" ref={ref} className="hside" aria-label={drawer ? 'Menu' : 'Sections'} role={drawer ? 'dialog' : undefined} aria-modal={drawer || undefined}>
      <div className="wsm"><WorkspaceMenu expanded open={open === 'ws'} onToggle={() => onOpen(open === 'ws' ? null : 'ws')} onClose={() => onOpen(null)} /></div>
      <nav aria-label="Agent">
        <button type="button" className="si ag-new" title="New chat" aria-current={here(place.at === 'chat' && !place.id)} onClick={onNewChat}><AgentIcon name="compose" /><span>New chat</span></button>
        {PLACES.map(([name, label, icon]) => (
          <Link key={name} className="si" to={viewTo(name)} title={label} aria-current={here(place.at === 'view' && place.name === name)}>
            <AgentIcon name={icon} /><span>{label}</span>{name === 'tasks' && <Count n={tasks.data?.unread ?? 0} what="new" />}
          </Link>
        ))}
        <Link className="si ag-rail" to={viewTo('channels')} title="Channels" aria-current={here(place.at === 'channel' || (place.at === 'view' && place.name === 'channels'))}>
          <AgentIcon name="channel" /><span>Channels</span><Count n={unread} what="unread" />
        </Link>
        <button type="button" className="si ag-rail" title="Chats" onClick={onLists}><AgentIcon name="history" /><span>Chats</span></button>

        <div className="ag-lists">
          <Group title="Channels" action={<button type="button" className="hib" aria-label="New channel" title="New channel" onClick={onNewChannel}><AgentIcon name="plus" size={16} /></button>}>
            {channels.isError && !channels.data ? <p className="ag-hint">Channels did not load. <button type="button" onClick={() => void channels.refetch()}>Try again</button></p>
              : channels.isSuccess && !list.length && <p className="ag-hint">Share documents and ask your team here.</p>}
            <ul>
              {list.map((c) => (
                <li key={c.id}>
                  <Link className={`si${c.unread ? ' ag-unread' : ''}`} to={channelTo(c.id)} title={c.visibility === 'private' ? `${c.name}, private` : c.name} aria-current={here(place.at === 'channel' && place.id === c.id)}>
                    <AgentIcon name={c.visibility === 'private' ? 'lock' : 'channel'} size={16} /><span>{c.name}{c.visibility === 'private' && <span className="vh"> private</span>}</span>{!!c.mentions && <span className="ag-at" title="Mentioned you">@<span className="vh"> mentioned you</span></span>}<Count n={c.unread} what="unread" />
                  </Link>
                </li>
              ))}
            </ul>
          </Group>
          <Group title="Chats" action={<button type="button" className="hib" aria-label="Search chats" title="Search chats (⌘K)" aria-keyshortcuts="Meta+K Control+K" onClick={onSearch}><AgentIcon name="search" size={16} /></button>}>
            {loading && <div className="ag-bones" role="status" aria-label="Loading your chats">{[74, 58, 82, 66].map((w) => <i key={w} style={{ width: `${w}%` }} />)}</div>}
            {failed && !chats.length && <p className="ag-hint">Your chats did not load. <button type="button" onClick={() => { void pinned.refetch(); void recent.refetch(); }}>Try again</button></p>}
            {!loading && !failed && !chats.length && !away.length && <p className="ag-hint">Your chats will be here. Only you can see them.</p>}
            <ul>
              {away.map((r) => (
                <li key={r.key}>
                  <button type="button" className="si" title={r.text} onClick={() => onComeBack(r.key)}><span>{r.text}</span>
                    {r.state === 'working' || r.state === 'looking' ? <span className="gc-spin" role="img" aria-label="Working on an answer" /> : <span className="bdg">Not answered</span>}
                  </button>
                </li>
              ))}
              {chats.map(row)}
            </ul>
            {recent.hasNextPage && <button type="button" className="si ag-more" disabled={recent.isFetchingNextPage} onClick={() => void recent.fetchNextPage()}><span>{recent.isFetchingNextPage ? 'Loading' : 'Show more'}</span></button>}
          </Group>
          <Folders row={row} onAsk={onAsk} />
        </div>
        <div className="ag-views">
          {others.map((v) => <button key={v.key} type="button" className="si" onClick={v.open}><AgentIcon name={v.key === 'manager' ? 'globe' : 'board_deck'} /><span>Open {v.label === 'Executive' ? 'Executive view' : v.label}</span></button>)}
        </div>
      </nav>
      <footer className="uacct">
        <AccountMenu open={open === 'acct'} onToggle={() => onOpen(open === 'acct' ? null : 'acct')} onClose={() => onOpen(null)}
          onOpenMfa={onMfa} showAdmin={canAdmin(role, portalRole)} label={initials(user.display_name, user.email)} />
        <span className="hat"><b>{user.display_name || user.email}</b><small>{portalRole === 'executive' ? 'Executive, view only' : PORTAL_META[portalRole].label}</small></span>
      </footer>
    </aside>
  );
}
