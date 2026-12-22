// The Agent (docs/agent.md): one conversation that gets the work done, in the frame the other two views use
// (exec/Frame.tsx, hig.css). This file is the window around it: the sidebar, the toolbar, the phone's tab bar and
// drawer, and which of its places is open. The conversation is Chat.tsx; the other places are in views/.
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { MfaDialog } from '../../app/TopBar';
import { useSession } from '../../app/Session';
import { useToast } from '../../app/Toast';
import { errorText } from '../../api/errors';
import type { Chat as ChatInfo, ChatDetail } from '../../assistant/api';
import { AppNames } from '../../assistant/cards';
import { destination, navigate, openFromAgent, useLocation } from '../../lib/router';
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
import { ChatSheet, FolderSheet } from './Organise';
import { chatMenu, Sidebar, type ChatAsk, type FolderAsk, type SidebarOpen } from './Sidebar';
import { ShownContext, sideKey, sideOf, sideOfLink, withSide, type Side } from './side';
import { BESIDE, SidePanel, useMedia } from './SidePanel';
import { ChannelView, NewChannelDialog } from './views/Channel';
import { DocumentsView } from './views/Documents';
import { ActivityView } from './views/Activity';
import { MemoryView } from './views/Memory';
import { TasksView } from './views/Tasks';
import { Btn, Confirm, Field, FormError, MenuButton, Sheet } from './views/kit';
import '../exec/workspace.css';
import '../exec/hig.css';
import './agent.css';
import './side.css';

const VIEW_TITLE: Record<ViewName, string> = { tasks: 'Tasks', documents: 'Documents', memory: 'Memory', channels: 'Channels', activity: 'Activity' };
const NARROW = '(max-width: 1180px)';
const isNarrow = () => !!window.matchMedia?.(NARROW).matches;
const ROOMY = '(min-width: 1560px)'; // room for the sidebar, the conversation and the panel

/** What a reply opened or made that can be shown beside the conversation. */
export function sideOfCards(cards: ChatDetail['messages'][number]['cards']): Side | null {
  for (const c of cards ?? []) if (c.kind === 'open') { const s = sideOfLink(c.link.to, true); if (s) return s; }
  for (const c of cards ?? []) if (c.kind === 'scenario') return sideOfLink(destination(`/scenarios?id=${c.scenario_id}`), true);
  for (const c of cards ?? []) if (c.kind === 'document') return { kind: 'doc', id: c.document.id };
  return null;
}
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
  const [sheet, setSheet] = useState<ChatAsk | FolderAsk | { ask: 'search' | 'channel' | 'mfa' } | null>(null);
  const rail = useRef<HTMLElement>(null);
  const back = useRef<HTMLElement | null>(null); // what opened the drawer

  // --- the panel beside the conversation ---------------------------------------------------------
  const side = sideOf(query);
  const beside = useMedia(BESIDE);
  const roomy = useMedia(ROOMY);
  const railed = !!side && beside && !roomy;
  const conversation = talk.pageOf(chatId ?? newKey);
  const before = useRef<HTMLElement | null>(null); // where focus was, to go back there
  const [asked, setAsked] = useState<string | null>(null); // a panel the person opened: focus goes to it
  const showSide = useCallback((next: Side, from: HTMLElement | null) => {
    const open = sideOf(new URLSearchParams(window.location.search));
    const to = withSide(window.location.pathname + window.location.search, next);
    if (from) before.current = from;
    setAsked(from ? sideKey(next) : null);
    if (open) return navigate(to, { replace: true, keepState: true });
    navigate(to);
    window.history.replaceState({ agSide: true }, ''); // Close can then step back over it
  }, []);
  const closeSide = useCallback(() => {
    talk.closedSides.add(conversation);
    if ((window.history.state as { agSide?: boolean } | null)?.agSide) window.history.back();
    else navigate(withSide(window.location.pathname + window.location.search, null), { replace: true });
  }, [talk, conversation]);
  const sideShown = !!side;
  const wasShown = useRef(sideShown);
  useEffect(() => {
    if (wasShown.current && !sideShown) {
      const to = before.current;
      if (to?.isConnected) to.focus({ preventScroll: true });
      else if (document.activeElement === document.body) document.getElementById('hx-main')?.focus({ preventScroll: true });
      before.current = null;
    }
    wasShown.current = sideShown;
  }, [sideShown]);
  // A reply that made a document or opened a view shows it, once, on a wide screen.
  const onAnswer = useCallback((m: ChatDetail['messages'][number]) => {
    if (talk.looked.has(m.id)) return;
    talk.looked.add(m.id);
    // "Branch this and assume …": the branch opens and its question is asked there.
    const branch = m.cards?.find((c) => c.kind === 'open' && c.ask);
    if (branch?.kind === 'open' && branch.ask) {
      const id = new URL(branch.link.to, window.location.origin).searchParams.get('chat');
      if (id) {
        navigate(branch.link.to);
        talk.say(id, branch.ask);
        return;
      }
    }
    if (!window.matchMedia?.(BESIDE).matches || talk.closedSides.has(conversation)) return;
    const next = sideOfCards(m.cards);
    if (next) showSide(next, null);
  }, [talk, conversation, showSide]);
  // A link to a page or a document opens beside the conversation; with Ctrl or Cmd it opens a tab as anywhere.
  const peek = (e: MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const link = (e.target as Element).closest?.('a[href]');
    if (!(link instanceof HTMLAnchorElement) || link.target === '_blank' || link.hasAttribute('download')) return;
    const next = sideOfLink(link.href, place.at !== 'view');
    if (!next) return;
    e.preventDefault();
    showSide(next, link);
  };
  const shown = useCallback((to: string) => {
    const s = beside && side ? sideOfLink(to, true) : null;
    return !!s && sideKey(s) === sideKey(side!);
  }, [beside, side]);
  const onAt = useCallback((path: string) => navigate(withSide(window.location.pathname + window.location.search, { kind: 'page', path }), { replace: true, keepState: true }), []);
  const onLeave = useCallback((to: string) => navigate(to), []);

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
      else if (e.key === 'Escape' && side && !open && !sheet && !e.defaultPrevented && !e.isComposing
        && !document.querySelector('[role="dialog"], [role="menu"], [role="listbox"], .scrim')) closeSide();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawer, open, sheet, side, closeDrawer, closeSide]);

  const newChat = () => {
    talk.newChat();
    if (href === '/agent') setDrawer(false);
    navigate('/agent');
  };
  const branch = (from: { id: string }) => void actions.branch(from.id).then((c) => navigate(chatTo(c.id)), (e) => toast({ text: errorText(e) }));
  // The browser tab says how many chats hold something not yet opened.
  const news = useChatList(ws, { unread: true });
  const fresh = news.data?.pages.flatMap((p) => p.items).filter((c) => c.id !== chatId).length ?? 0;
  useEffect(() => {
    if (!fresh) return;
    const before = document.title;
    document.title = `(${fresh}) ${before}`;
    return () => { document.title = before; };
  }, [fresh, href]);
  const pin = (chat: ChatInfo) => void actions.pin(chat.id, !chat.pinned).catch((e) => toast({ text: errorText(e) }));
  const remove = async (id: string) => {
    await actions.remove(id);
    talk.forget(id);
    const at = new URL(lastPlace(user.id, ws), window.location.origin).searchParams;
    if (at.get('chat') === id) navigate('/agent', { replace: true });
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

  return <AppNames.Provider value><ShownContext.Provider value={shown}>
    <div className={`ed hx win ag${collapsed ? ' collapsed' : ''}${drawer ? ' drawer' : ''}${railed ? ' railed' : ''}`}>
      <a className="skip" href="#hx-main">Skip to content</a>
      {drawer && <button type="button" className="shade" aria-label="Close menu" onClick={closeDrawer} />}
      <Sidebar ref={rail} place={place} open={open} onOpen={setOpen} drawer={drawer} unseen={unseen} working={working} away={away}
        onNewChat={newChat} onNewChannel={() => setSheet({ ask: 'channel' })} onSearch={search} onLists={() => openDrawer(true)}
        onComeBack={(key) => { talk.comeBack(key); setDrawer(false); navigate('/agent'); }}
        onMfa={() => { setOpen(null); setSheet({ ask: 'mfa' }); }} onPin={pin} onAsk={setSheet} onBranch={branch} />
      <div className="hmain" inert={drawer}>
        <header className="htb">
          <div className="tg1">
            <button type="button" className="hib sbt" aria-controls="hx-sections" aria-expanded={isNarrow() || railed ? drawer : !collapsed} title={collapsed ? 'Show sidebar' : 'Hide sidebar'} aria-label="Sidebar"
              onClick={() => (isNarrow() || railed ? openDrawer() : setCollapsed(!collapsed))}><Glyph name="sidebar" /></button>
            {place.at === 'chat' ? <h1 className="tt" title={chatId ? title : undefined}>{title}</h1> : <span className="tt">{title}</span>}
          </div>
          <div className="tg2"><ViewSwitch on="agent" /></div>
          <div className="tg3">
            <button type="button" className="srch" aria-label="Search chats" onClick={search} aria-keyshortcuts="Meta+K Control+K">
              <Glyph name="search" size={15} /><span>Search chats</span><kbd>{COMMAND}</kbd>
            </button>
            <button type="button" className="hib srch-ic" aria-label="Search chats" title="Search chats" onClick={search}><Glyph name="search" /></button>
            {chat && <MenuButton label="Options for this chat" className="hib" items={chatMenu({ ...chat }, { pin: () => pin(chat), ask: setSheet, branch: () => branch(chat) })} />}
            <button type="button" className="hib ag-phone" aria-label="Chats" title="Chats" onClick={() => openDrawer(true)}><AgentIcon name="history" size={20} /></button>
            <button type="button" className="hib ag-phone" aria-label="New chat" title="New chat" onClick={newChat}><AgentIcon name="compose" size={20} /></button>
          </div>
        </header>
        <div className={`ag-split${side ? ' two' : ''}`}>
          <div id="hx-main" tabIndex={-1} className={`ed-view ag-view${place.at === 'chat' ? ' ag-talk' : ''}`} onClickCapture={peek}>
            {place.at === 'chat' ? <Chat key={conversation} talk={talk} chat={chatId ?? newKey} id={chatId} thread={thread} onAnswer={onAnswer} />
              : place.at === 'channel' ? <ChannelView key={place.id} id={place.id} />
                : place.name === 'tasks' ? <TasksView /> : place.name === 'documents' ? <DocumentsView /> : place.name === 'memory' ? <MemoryView /> : place.name === 'activity' ? <ActivityView />
                  : <Channels onNew={() => setSheet({ ask: 'channel' })} />}
          </div>
          {side && <SidePanel side={side} focusNow={asked === sideKey(side)} onClose={closeSide} onAt={onAt} onLeave={onLeave}
            onFull={() => navigate(side.kind === 'doc' ? `${viewTo('documents')}&id=${side.id}` : side.path)} />}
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
    {(sheet?.ask === 'move' || sheet?.ask === 'export' || sheet?.ask === 'share') && <ChatSheet sheet={sheet} onClose={() => setSheet(null)} />}
    {(sheet?.ask === 'folder' || sheet?.ask === 'unfolder') && <FolderSheet sheet={sheet} onClose={() => setSheet(null)} />}
    {sheet?.ask === 'delete' && <Confirm title="Delete this chat?" text={`“${sheet.chat.title}” and the files in it are removed for good. Documents and tasks it made stay.`} action="Delete"
      run={() => remove(sheet.chat.id)} onClose={() => setSheet(null)} />}
  </ShownContext.Provider></AppNames.Provider>;
}
