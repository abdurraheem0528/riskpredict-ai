// The Agent (docs/agent.md): one conversation that gets the work done, in the frame the other two views use
// (exec/Frame.tsx, hig.css). This file is the window around it: the sidebar, the toolbar, the phone's tab bar and
// drawer, and which of its places is open. The conversation is Chat.tsx; the other places are in views/.
import { useCallback, useEffect, useRef, useState } from 'react';
import { MfaDialog } from '../../app/TopBar';
import { useSession } from '../../app/Session';
import { useToast } from '../../app/Toast';
import { errorText } from '../../api/errors';
import type { Chat as ChatInfo } from '../../assistant/api';
import { AppNames } from '../../assistant/cards';
import { navigate, openFromAgent, useLocation } from '../../lib/router';
import { Glyph, ViewSwitch } from '../exec/Frame';
import { useChannels, useTasks } from './api';
import { Channels } from './Channels';
import { Chat } from './Chat';
import { ChatSearch } from './ChatSearch';
import { useChatActions, useChatList, useThread } from './chats';
import { useConversations, useNewKey, useOverview } from './conversations';
import { onLookAgain } from './views/research';
import { AgentIcon, type AgentIconName } from './icons';
import { chatTo, lastPlace, placeOf, rememberPlace, viewTo, type ViewName } from './place';
import { chatMenu, Sidebar, type ChatAsk, type SidebarOpen } from './Sidebar';
import { ChannelView, NewChannelDialog } from './views/Channel';
import { DocumentsView } from './views/Documents';
import { ActivityView } from './views/Activity';
import { MemoryView } from './views/Memory';
import { TasksView } from './views/Tasks';
import { Btn, Confirm, Field, FormError, MenuButton, Sheet } from './views/kit';
import '../exec/workspace.css';
import '../exec/hig.css';
import './agent.css';

const VIEW_TITLE: Record<ViewName, string> = { tasks: 'Tasks', documents: 'Documents', memory: 'Memory', channels: 'Channels', activity: 'Activity' };
const NARROW = '(max-width: 1180px)';
const isNarrow = () => !!window.matchMedia?.(NARROW).matches;
const COMMAND = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K';

function RenameChat({ chat, rename, onClose }: { chat: ChatAsk['chat']; rename: (title: string) => Promise<unknown>; onClose: () => void }) {
  const [title, setTitle] = useState(chat.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const save = async () => {
    if (!title.trim() || busy) return;
    if (title.trim() === chat.title) return onClose();
    setBusy(true);
    try {
      await rename(title.trim());
      onClose();
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };
  return (
    <Sheet size="s" title="Rename chat" onClose={onClose} busy={busy}
      foot={<><Btn onClick={onClose} disabled={busy}>Cancel</Btn><Btn pri busy={busy} disabled={!title.trim()} onClick={() => void save()}>Rename</Btn></>}>
      <Field label="Name">{(p) => <input {...p} data-first className="ak-input" value={title} maxLength={120} onFocus={(e) => e.target.select()}
        onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void save(); } }} />}</Field>
      {error != null && <FormError error={error} />}
    </Sheet>
  );
}

export function Agent() {
  const { user, workspace, portalRole } = useSession();
  const ws = workspace.id;
  // People who only have the Executive view open pages in that one. Set before any link is drawn.
  openFromAgent(portalRole === 'executive');
  const { query, href } = useLocation();
  const place = placeOf(query);
  const toast = useToast();
  const talk = useConversations(ws, user.id);
  const { working, unseen, away } = useOverview(talk);
  const newKey = useNewKey(talk);
  const actions = useChatActions(ws);
  const tasks = useTasks(ws);
  const channels = useChannels(ws);
  const chatId = place.at === 'chat' ? place.id : null;
  const thread = useThread(ws, chatId);
  // A research report's "Look again": in the conversation it is beside, else in a new one.
  useEffect(() => onLookAgain((text) => {
    const key = chatId ?? newKey;
    talk.edit(key, { research: true });
    talk.say(key, text);
    if (place.at !== 'chat') navigate('/agent');
  }), [talk, chatId, newKey, place.at]);
  const pinned = useChatList(ws, { pinned: true });
  const recent = useChatList(ws, { pinned: false });
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [open, setOpen] = useState<SidebarOpen>(null);
  const [sheet, setSheet] = useState<ChatAsk | { ask: 'search' | 'channel' | 'mfa' } | null>(null);
  const rail = useRef<HTMLElement>(null);
  const back = useRef<HTMLElement | null>(null); // what opened the drawer

  useEffect(() => rememberPlace(user.id, ws, href), [user.id, ws, href]);
  // Going somewhere closes what was open over it.
  useEffect(() => {
    setDrawer(false);
    setOpen(null);
  }, [href]);

  const openDrawer = useCallback((lists = false) => {
    back.current = document.activeElement as HTMLElement | null;
    setDrawer(true);
    requestAnimationFrame(() => rail.current?.querySelector<HTMLElement>(lists ? '.ag-lists a, .ag-lists button' : 'nav [aria-current="page"], nav button')?.focus());
  }, []);
  const closeDrawer = useCallback(() => {
    setDrawer(false);
    requestAnimationFrame(() => back.current?.focus()); // the page behind is inert until the drawer has gone
  }, []);
  useEffect(() => {
    if (!drawer) return;
    // A window made wider has its sidebar back; the drawer has no reason to stay.
    const wide = window.matchMedia?.('(min-width: 1181px)');
    const change = () => { if (wide?.matches) setDrawer(false); };
    wide?.addEventListener('change', change);
    return () => wide?.removeEventListener('change', change);
  }, [drawer]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSheet((s) => (s?.ask === 'search' ? null : { ask: 'search' }));
      } else if (e.key === 'Escape' && drawer && !open && !sheet) closeDrawer();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawer, open, sheet, closeDrawer]);

  const newChat = () => {
    talk.newChat();
    if (href === '/agent') setDrawer(false);
    navigate('/agent');
  };
  const pin = (chat: ChatInfo) => void actions.pin(chat.id, !chat.pinned).catch((e) => toast({ text: errorText(e) }));
  const remove = async (id: string) => {
    await actions.remove(id);
    talk.forget(id);
    if (lastPlace(user.id, ws) === chatTo(id)) navigate('/agent', { replace: true });
  };

  const chats = [pinned, recent].flatMap((q) => q.data?.pages.flatMap((p) => p.items) ?? []);
  const chat = chatId ? chats.find((c) => c.id === chatId) ?? thread.data ?? null : null;
  const channel = place.at === 'channel' ? channels.data?.items.find((c) => c.id === place.id) : null;
  const title = place.at === 'view' ? VIEW_TITLE[place.name] : place.at === 'channel' ? (channel ? `#${channel.name}` : 'Channel') : chatId ? chat?.title ?? 'Chat' : 'New chat';
  const search = () => setSheet({ ask: 'search' });
  const unreadPosts = (channels.data?.items ?? []).reduce((sum, c) => sum + c.unread, 0);

  const tab = (label: string, icon: AgentIconName, to: string, on: boolean, n = 0) => (
    <a key={label} href={to} aria-current={on ? 'page' : undefined} onClick={(e) => { e.preventDefault(); navigate(to); }}>
      <i className="ag-tabi"><AgentIcon name={icon} size={22} />{n > 0 && <b className="ag-n">{n > 99 ? '99+' : n}<em className="vh"> new</em></b>}</i>{label}
    </a>
  );
  // The Chat tab comes back to the conversation that was open.
  const lastChat = useRef<string | null>(chatId);
  if (place.at === 'chat') lastChat.current = chatId;

  return <AppNames.Provider value>
    <div className={`ed hx win ag${collapsed ? ' collapsed' : ''}${drawer ? ' drawer' : ''}`}>
      <a className="skip" href="#hx-main">Skip to content</a>
      {drawer && <button type="button" className="shade" aria-label="Close menu" onClick={closeDrawer} />}
      <Sidebar ref={rail} place={place} open={open} onOpen={setOpen} drawer={drawer} unseen={unseen} working={working} away={away}
        onNewChat={newChat} onNewChannel={() => setSheet({ ask: 'channel' })} onSearch={search} onLists={() => openDrawer(true)}
        onComeBack={(key) => { talk.comeBack(key); setDrawer(false); navigate('/agent'); }}
        onMfa={() => { setOpen(null); setSheet({ ask: 'mfa' }); }} onPin={pin} onAsk={setSheet} />
      <div className="hmain" inert={drawer}>
        <header className="htb">
          <div className="tg1">
            <button type="button" className="hib sbt" aria-controls="hx-sections" aria-expanded={isNarrow() ? drawer : !collapsed} title={collapsed ? 'Show sidebar' : 'Hide sidebar'} aria-label="Sidebar"
              onClick={() => (isNarrow() ? openDrawer() : setCollapsed(!collapsed))}><Glyph name="sidebar" /></button>
            {place.at === 'chat' ? <h1 className="tt" title={chatId ? title : undefined}>{title}</h1> : <span className="tt">{title}</span>}
          </div>
          <div className="tg2"><ViewSwitch on="agent" /></div>
          <div className="tg3">
            <button type="button" className="srch" aria-label="Search chats" onClick={search} aria-keyshortcuts="Meta+K Control+K">
              <Glyph name="search" size={15} /><span>Search chats</span><kbd>{COMMAND}</kbd>
            </button>
            <button type="button" className="hib srch-ic" aria-label="Search chats" title="Search chats" onClick={search}><Glyph name="search" /></button>
            {chat && <MenuButton label="Options for this chat" className="hib" items={chatMenu({ ...chat }, { pin: () => pin(chat), ask: setSheet })} />}
            <button type="button" className="hib ag-phone" aria-label="Chats" title="Chats" onClick={() => openDrawer(true)}><AgentIcon name="history" size={20} /></button>
            <button type="button" className="hib ag-phone" aria-label="New chat" title="New chat" onClick={newChat}><AgentIcon name="compose" size={20} /></button>
          </div>
        </header>
        <div id="hx-main" tabIndex={-1} className={`ed-view ag-view${place.at === 'chat' ? ' ag-talk' : ''}`}>
          {place.at === 'chat' ? <Chat key={talk.pageOf(chatId ?? newKey)} talk={talk} chat={chatId ?? newKey} id={chatId} thread={thread} />
            : place.at === 'channel' ? <ChannelView key={place.id} id={place.id} />
              : place.name === 'tasks' ? <TasksView /> : place.name === 'documents' ? <DocumentsView /> : place.name === 'memory' ? <MemoryView /> : place.name === 'activity' ? <ActivityView />
                : <Channels onNew={() => setSheet({ ask: 'channel' })} />}
        </div>
      </div>
      <nav className="tabbar" aria-label="Places" inert={drawer}>
        {tab('Chat', 'chats', chatTo(lastChat.current), place.at === 'chat', unseen.size)}
        {tab('Tasks', 'tasks', viewTo('tasks'), place.at === 'view' && place.name === 'tasks', tasks.data?.unread)}
        {tab('Documents', 'documents', viewTo('documents'), place.at === 'view' && place.name === 'documents')}
        {tab('Channels', 'channel', viewTo('channels'), place.at === 'channel' || (place.at === 'view' && place.name === 'channels'), unreadPosts)}
        <button type="button" aria-controls="hx-sections" aria-expanded={drawer} className={place.at === 'view' && place.name === 'memory' ? 'on' : undefined} onClick={() => openDrawer()}>
          <i className="ag-tabi"><AgentIcon name="more" size={22} /></i>More
        </button>
      </nav>
    </div>
    {sheet?.ask === 'search' && <ChatSearch onClose={() => setSheet(null)} onNewChat={newChat} />}
    {sheet?.ask === 'channel' && <NewChannelDialog onClose={() => setSheet(null)} />}
    {sheet?.ask === 'mfa' && <MfaDialog onClose={() => setSheet(null)} />}
    {sheet?.ask === 'rename' && <RenameChat chat={sheet.chat} rename={(name) => actions.rename(sheet.chat.id, name)} onClose={() => setSheet(null)} />}
    {sheet?.ask === 'delete' && <Confirm title="Delete this chat?" text={`“${sheet.chat.title}” and the files in it are removed for good. Documents and tasks it made stay.`} action="Delete"
      run={() => remove(sheet.chat.id)} onClose={() => setSheet(null)} />}
  </AppNames.Provider>;
}
