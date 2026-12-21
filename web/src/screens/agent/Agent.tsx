import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isReadOnlyRole, useSession } from '../../app/Session';
import { useDismiss } from '../../app/TopBar';
import { useToast } from '../../app/Toast';
import { signOut } from '../../api/auth';
import { useFeedHealth } from '../../api/queries';
import { errorText } from '../../api/errors';
import { MAX_TEXT, type Message } from '../../assistant/api';
import { CardView } from '../../assistant/cards';
import { ReplyText } from '../../assistant/text';
import { feedSummary, isLive } from '../../lib/feeds';
import { feedName, initials } from '../../lib/format';
import { DASHBOARD_PATH, navigate } from '../../lib/router';
import { ChannelsPanel } from './ChannelsPanel';
import { PlanPanel } from './PlanPanel';
import { MakePanel } from './MakePanel';
import { PrivatePanel } from './PrivatePanel';
import { TaskPanel } from './TaskPanel';
import { AgentIcon, AgentMark, type AgentGlyph } from './AgentIcon';
import { PreviewDictationControl, PreviewReadAloudButton, PreviewVoiceNotice } from './PreviewVoice';
import { usePreviewVoice } from './usePreviewVoice';
import { useAgentChat } from './useAgentChat';
import './agent.css';
import { BubbleGroup, RequestIndicator } from './ChatMotion';
import { useChatMotion } from './useChatMotion';

const starters = {
  Everything: ['What are our biggest risks today?', 'Which suppliers are most exposed?', 'What changed this week?'],
  Tasks: ['What should I prioritize today?', 'What can I do about our highest-scoring risk?', 'Which suppliers should I contact first?'],
  Make: ['Draft a short executive risk briefing.', 'Summarize our top three risks and their supplier counts.', 'What if the Suez Canal closes?'],
};
type Section = keyof typeof starters;
type Popup = 'views' | 'profile' | 'feeds' | 'prompts' | 'apps';
const sections: [Section, AgentGlyph][] = [['Everything', 'all'], ['Tasks', 'tasks'], ['Make', 'make']];
const privatePreview = import.meta.env.VITE_AGENT_PREVIEW === 'true';
const phoneQuery = '(max-width: 760px)';
const isPhone = () => window.matchMedia?.(phoneQuery).matches ?? false;

function fitComposer(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = el.scrollHeight + 'px';
}

function Tool({ icon, label, onClick, disabled, className = '', size }: {
  icon: AgentGlyph; label: string; onClick?: () => void; disabled?: boolean; className?: string; size?: number;
}) {
  return <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick}
    className={'ag-tool ' + className}><AgentIcon name={icon} size={size} /></button>;
}

function Popover({ open, close, children, trigger, position = '' }: {
  open: boolean; close: () => void; children: ReactNode; trigger: ReactNode; position?: string;
}) {
  const ref = useDismiss(open, close);
  return <div ref={ref} className="ag-anchor">{trigger}
    {open && <div className={'ag-pop ' + position}>{children}</div>}
  </div>;
}

function FeedStatus() {
  const health = useFeedHealth();
  const { live, total } = feedSummary(health.data);
  if (health.isPending) return <span>Checking feeds…</span>;
  if (!health.data) return <button onClick={() => void health.refetch()}>Retry feed check</button>;
  return <><strong>{live} of {total} feeds reporting</strong>
    {health.data.sources.filter(s => !isLive(s)).map(s => <span key={s.source}>{feedName(s.source)} · {s.status}</span>)}</>;
}

function MessageRow({ message, onReply, extra }: { message: Message; onReply: () => void; extra?: ReactNode }) {
  const toast = useToast();
  const [liked, setLiked] = useState(false);
  const mine = message.role === 'user';
  async function copy() {
    try {
      await navigator.clipboard.writeText(message.text);
      toast({ text: 'Message copied' });
    } catch {
      toast({ text: 'Select the message text to copy it.' });
    }
  }
  return <div className={'ag-row ' + (mine ? 'ag-mine' : '')}>
    <div className="ag-bubble" aria-label={mine ? 'You' : 'RiskPredict'}>
      {mine ? message.text : <ReplyText text={message.text} />}
      {liked && <button className="ag-reaction" aria-label="Remove reaction" onClick={() => setLiked(false)}>👍</button>}
    </div>
    <div className="ag-actions">
      <Tool size={15} icon="smile" label={liked ? 'Undo like' : 'Like message'} onClick={() => setLiked(!liked)} />
      <Tool size={15} icon="reply" label="Reply to message" onClick={onReply} />
      <Tool size={15} icon="copy" label="Copy message" onClick={() => void copy()} />
      {extra}
    </div>
  </div>;
}

export function Agent() {
  const { user, workspace, role, portalRole } = useSession();
  const qc = useQueryClient();
  const chat = useAgentChat(workspace.id, user.id);
  const { id, sessions, history, messages, draft, pending, failure, detail } = chat;
  const [attachOpen, setAttachOpen] = useState(false);
  const [research, setResearch] = useState(false);
  const [showPlan, setShowPlan] = useState(false);
  const [section, setSection] = useState<Section>('Everything');
  const [tasksSeen, setTasksSeen] = useState(false);
  const [channel, setChannel] = useState(false);
  const [privateMode, setPrivateMode] = useState<'saved' | 'memory' | null>(null);
  const [popup, setPopup] = useState<Popup | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [searching, setSearching] = useState(false);
  const [all, setAll] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const title = channel ? 'Channels' : section;
  const matches = sessions.filter(s => s.title.toLowerCase().includes(search.trim().toLowerCase()));
  const index = sessions.findIndex(s => s.id === id);
  const close = () => setPopup(null);
  const toggle = (name: Popup) => setPopup(p => p === name ? null : name);
  const sub = useRef<HTMLButtonElement>(null);

  function toggleSidebar() {
    if (isPhone()) setMobileOpen(v => !v);
    else setCollapsed(v => !v);
  }
  function focusChat() {
    setMobileOpen(false);
    close();
    if (!isPhone()) input.current?.focus();
  }
  function choose(next: Section, inChannel = false) {
    chat.open(null);
    setResearch(false);
    setShowPlan(false);
    setAttachOpen(false);
    if (next === 'Tasks') setTasksSeen(true);
    setSection(next);
    setChannel(inChannel);
    setPrivateMode(null);
    setSearching(false);
    setSearch('');
    focusChat();
  }
  function resume(next: string | null) {
    setAttachOpen(false);
    setResearch(false);
    setShowPlan(false);
    setChannel(false);
    setPrivateMode(null);
    setSection('Everything');
    chat.open(next);
    focusChat();
  }
  function openPrivate(mode: 'saved' | 'memory') {
    setChannel(false);
    setSection('Everything');
    setAttachOpen(false);
    setShowPlan(false);
    setPrivateMode(p => p === mode ? null : mode);
    setMobileOpen(false);
    close();
  }
  function insert(value: string) {
    if (pending) return;
    const el = input.current;
    const start = el?.selectionStart ?? draft.length;
    const end = el?.selectionEnd ?? start;
    const prefix = draft.slice(0, start);
    const addition = (prefix && !/\s$/.test(prefix) ? '\n' : '') + value;
    chat.setDraft(prefix + addition + draft.slice(end));
    close();
    el?.focus();
    requestAnimationFrame(() => el?.setSelectionRange(start + addition.length, start + addition.length));
  }
  const voice = usePreviewVoice({
    enabled: privatePreview && !channel && !privateMode && !showPlan,
    workspaceId: workspace.id,
    scopeKey: [user.id, workspace.id, id, section].join(':'),
    onTranscript: insert,
  });
  function openSearch() {
    setCollapsed(false);
    setMobileOpen(isPhone());
    setSearching(true);
  }

  useEffect(() => {
    const media = window.matchMedia?.(phoneQuery);
    if (!media) return;
    const resize = () => setMobileOpen(false);
    media.addEventListener('change', resize);
    return () => media.removeEventListener('change', resize);
  }, []);
  useEffect(() => {
    if (searching) searchBox.current?.focus();
    else if (mobileOpen) sidebar.current?.querySelector('button')?.focus();
  }, [searching, mobileOpen]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openSearch();
        searchBox.current?.focus();
      }
      if (e.key !== 'Escape' || popup) return;
      if (searching) { setSearching(false); setSearch(''); }
      else if (mobileOpen) { setMobileOpen(false); sub.current?.focus(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [popup, searching, mobileOpen]);
  useLayoutEffect(() => fitComposer(input.current), [draft, pending, collapsed]);
  useEffect(() => {
    const resize = () => fitComposer(input.current);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  const motion = useChatMotion(scroll, pending, detail.data && !chat.liveReply ? id : null, failure);
  useEffect(() => { if (!isPhone()) input.current?.focus(); }, [id]);

  const views = <>
    <strong>{workspace.name}</strong>
    {portalRole !== 'executive' && <button onClick={() => navigate(DASHBOARD_PATH)}>Risk manager</button>}
    <button onClick={() => navigate('/executive')}>Executive</button>
    <button onClick={close}>Agent <AgentIcon name="check" size={16} /></button>
  </>;
  const prompts = starters[section].map(s => <button type="button" key={s} onClick={() => insert(s)}>{s}</button>);
  const newSession = () => {
    choose('Everything');
    if (!id && !pending) chat.setDraft('');
  };
  const limit = research ? 800 : MAX_TEXT;
  const valid = draft.trim().length > 0 && draft.length <= limit;
  const loading = !!id && detail.isPending;
  const unavailable = !!id && !detail.data && detail.isError;
  const submit = () => {
    if (!valid || loading || unavailable || pending) return;
    void chat.send(input.current ? motion.prepareSend(input.current) : undefined, research);
    input.current?.focus();
  };

  const greeting = section === 'Everything' ? [
    'Hey! I’m your personal RiskPredict assistant.',
    'I can help you spot risks across ' + workspace.name + ', see which suppliers are affected, and explore what happens if a shipping route closes.',
  ] : [section === 'Tasks' ? 'What would you like to tackle first?' : 'What would you like to make for ' + workspace.name + '?'];
  const welcome = greeting.map(text => ({ text, node: <div key={text} className="ag-bubble">{text}</div> }));
  if (!id && !pending) {
    const question = starters.Everything[0];
    welcome.push(section === 'Everything'
      ? { text: 'Try asking ' + question, node: <div key="suggest" className="ag-bubble">Try asking <button onClick={() => insert(question)}>{question}</button></div> }
      : { text: starters[section].join(' '), node: <div key="suggest" className="ag-bubble ag-choices">{prompts}</div> });
  }
  function renderMessage(msg: Message) {
    const row = (text: string, index: number) => <MessageRow key={msg.id + '-' + index} message={{ ...msg, text }}
      extra={privatePreview && msg.role === 'assistant' && index === 0
        ? <PreviewReadAloudButton voice={voice} chatId={id} messageId={msg.id} text={msg.text} /> : undefined}
      onReply={() => insert('“' + text.slice(0, 180) + (text.length > 180 ? '…' : '') + '”\n')} />;
    if (msg.role === 'user') return row(msg.text, 0);
    // Keep lists together and pace separate paragraphs as one reply.
    const parts = msg.text.trim().split(/\n\s*\n/).map((text, i) => ({ text, node: row(text, i) }));
    for (const [i, card] of (msg.cards ?? []).entries()) {
      parts.push({text: card.kind, node: <div className="ag-evidence-card" key={msg.id + '-card-' + i}><CardView card={card} /></div>});
    }
    return <BubbleGroup key={msg.id} parts={parts} live={!pending && chat.liveReply === msg.id} onArrival={motion.onArrival} />;
  }

  return <div className={'rp-agent' + (collapsed ? ' ag-collapsed' : '') + (mobileOpen ? ' ag-drawer' : '')}>
    {mobileOpen && <button className="ag-scrim" aria-label="Close navigation" onClick={() => setMobileOpen(false)} />}
    <aside ref={sidebar} className="ag-sidebar" aria-label="Agent navigation">
      <div className="ag-toolbar">
        <Tool icon="sidebar" label="Hide sidebar" onClick={toggleSidebar} />
        <Tool icon="search" label="Search sessions" onClick={openSearch} />
        <Tool icon="left" label="Older session" disabled={!sessions[index + 1]} onClick={() => resume(sessions[index + 1].id)} />
        <Tool icon="right" label="Newer session" disabled={index < 0} onClick={() => resume(sessions[index - 1]?.id ?? null)} />
        <Tool icon="new" label="New session" onClick={newSession} className="ag-compose" />
      </div>
      <div className="ag-sidebar-body">
        <nav aria-label="Agent sections">
          {sections.map(([name, icon]) => <button key={name} className="ag-item" aria-pressed={section === name && !channel}
            onClick={() => choose(name)}><AgentIcon name={icon} />{name}
            {name === 'Tasks' && !tasksSeen && <span className="ag-dot" aria-hidden="true" />}
          </button>)}
        </nav>
        <h2>Channels</h2>
        <button className="ag-item ag-channel" aria-pressed={channel} onClick={() => choose('Everything', true)}>
          <AgentIcon name="channel" />Channels
        </button>
        <h2>Sessions</h2>
        <button className="ag-item ag-session" aria-pressed={privateMode === 'saved'} onClick={() => openPrivate('saved')}>
          <AgentIcon name="session" size={17} />Saved sessions
        </button>
        {searching && <div className="ag-search"><AgentIcon name="search" size={15} />
          <input ref={searchBox} type="search" placeholder="Search sessions" aria-label="Search sessions" value={search} onChange={e => setSearch(e.target.value)} />
          <Tool icon="close" size={14} label="Close search" onClick={() => { setSearch(''); setSearching(false); }} />
        </div>}
        {history.isPending && <span className="ag-note">Loading sessions…</span>}
        {history.isError && <button className="ag-muted" onClick={() => void history.refetch()}>Retry loading sessions</button>}
        {matches.slice(0, all || searching ? undefined : 3).map(item =>
          <button className="ag-item ag-session" key={item.id} aria-current={item.id === id ? 'page' : undefined}
            title={item.title} onClick={() => resume(item.id)}>
            <AgentIcon name="session" size={17} /><span>{item.title}</span>
          </button>)}
        {history.isSuccess && !matches.length && <span className="ag-note">{search ? 'No matching sessions' : 'No sessions yet'}</span>}
        {!searching && matches.length > 3 && <button className="ag-muted" onClick={() => setAll(v => !v)}>{all ? 'Show less' : 'Show all'}</button>}
        {(all || searching) && history.hasNextPage && <button className="ag-muted" disabled={history.isFetchingNextPage}
          onClick={() => void history.fetchNextPage()}>Load more</button>}
      </div>
      <footer className="ag-footer">
        <Popover open={popup === 'profile'} close={close} position="ag-up" trigger={
          <button className="ag-user" onClick={() => toggle('profile')} aria-expanded={popup === 'profile'} aria-label="Account">
            <span>{initials(user.display_name, user.email)}</span><b>{user.display_name || user.email}</b>
          </button>}>
          <strong>{user.display_name || user.email}</strong><span>{workspace.name}</span>
          <button onClick={() => openPrivate('memory')}>Personal memory</button>
          <button onClick={() => { void signOut(); qc.clear(); navigate('/sign-in'); }}>Sign out</button>
        </Popover>
        <Popover open={popup === 'apps'} close={close} position="ag-up ag-end" trigger={
          <Tool icon="grid" size={17} label="Switch view" onClick={() => toggle('apps')} />}>{views}</Popover>
        <Popover open={popup === 'feeds'} close={close} position="ag-up ag-end" trigger={
          <Tool icon="announcements" size={17} label="Feed status" onClick={() => toggle('feeds')} />}><FeedStatus /></Popover>
      </footer>
    </aside>
    <main className="ag-main" aria-label="RiskPredict Agent" inert={mobileOpen}>
      <header className="ag-header">
        <button ref={sub} className="ag-tool ag-reveal" aria-label="Show sidebar" onClick={toggleSidebar}><AgentIcon name="sidebar" /></button>
        <Popover open={popup === 'views'} close={close} trigger={
          <button className="ag-heading" onClick={() => toggle('views')} aria-expanded={popup === 'views'}>
            <AgentMark /><strong>{title}</strong><AgentIcon name="down" size={13} />
          </button>}>{views}</Popover>
        <Tool icon="new" label="Start new session" className="ag-reveal ag-compose" onClick={newSession} />
      </header>
      <div className="ag-scroll" ref={scroll} onScroll={motion.onScroll}>
        <div className="ag-thread" role="log" aria-label="Agent conversation" aria-live="polite"
          onAnimationEnd={event => {
            if (event.animationName !== 'ag-grow' || !(event.target instanceof HTMLElement)) return;
            event.target.classList.remove('ag-enter');
            event.target.style.removeProperty('--ag-delay');
          }}>
          {showPlan && <PlanPanel key={user.id + ':' + workspace.id} ws={workspace.id} user={user.id} />}
          {privateMode && <PrivatePanel key={user.id + ':' + workspace.id + ':' + (id || '') + ':' + privateMode}
            ws={workspace.id} user={user.id} mode={privateMode} readOnly={isReadOnlyRole(role, portalRole)} messages={messages} />}
          {channel && <ChannelsPanel key={user.id + ':' + workspace.id} ws={workspace.id} user={user.id} readOnly={isReadOnlyRole(role, portalRole)} />}
          {!channel && !privateMode && (!id || chat.showWelcome) && <BubbleGroup key={section} parts={welcome} live={!id && !pending && section === 'Everything'}
            onArrival={motion.onArrival} />}
          {loading && <div role="status" className="ag-bubble">Opening session…</div>}
          {unavailable && <div role="alert" className="ag-bubble">{errorText(detail.error)} <button onClick={() => void detail.refetch()}>Try again</button></div>}
          {section === 'Tasks' && !id && <TaskPanel key={user.id + ':' + workspace.id} ws={workspace.id} user={user.id} readOnly={isReadOnlyRole(role, portalRole)} />}
          {(section === 'Make' || attachOpen) && <MakePanel key={user.id + ':' + workspace.id + ':' + (id || '')} ws={workspace.id} user={user.id} chat={id} attachOpen={attachOpen} />}
          {!channel && messages.map(renderMessage)}
          {pending && !channel && <>
            <div className="ag-row ag-mine"><div className="ag-bubble" ref={motion.outgoing}>{pending}</div></div>
            <RequestIndicator />
          </>}
          {failure && !channel && <div className="ag-bubble" role="alert">{failure} <button onClick={() => { if (valid) submit(); }}>Try again</button></div>}
        </div>
      </div>
      {!channel && <div className="ag-bottom">
        <form className="ag-input" onSubmit={e => { e.preventDefault(); submit(); }}>
          <Popover open={popup === 'prompts'} close={close} position="ag-up ag-wide" trigger={
            <Tool icon="plus" size={21} label="Suggested questions" disabled={!!pending} onClick={() => toggle('prompts')} />}>
            <button type="button" onClick={() => {setAttachOpen(v=>!v);close();}}>Attach a file</button>
            <button type="button" aria-pressed={showPlan} onClick={() => { setShowPlan(v => !v); setPrivateMode(null); close(); }}>Plan a workspace review</button>
            <button type="button" aria-pressed={research} onClick={() => { setResearch(v => !v); close(); input.current?.focus(); }}>
              Investigate workspace evidence {research && <AgentIcon name="check" size={15} />}
            </button>{prompts}</Popover>
          <textarea rows={1} ref={input} value={pending ? '' : draft} onChange={e => chat.setDraft(e.target.value)} readOnly={!!pending}
            placeholder={research ? 'Ask about your workspace evidence' : 'Message RiskPredict'} aria-label="Message RiskPredict" onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
            }} />
          {!pending && voice.available.dictation && <PreviewDictationControl voice={voice} />}
          {pending ? <Tool icon="stop" label="Stop waiting" className="ag-primary" onClick={chat.stop} />
            : draft.trim() ? <button type="submit" aria-label="Send" disabled={!valid || loading || unavailable} className="ag-tool ag-primary"><AgentIcon name="send" /></button>
            : <>
              {!voice.available.dictation && <Tool icon="mic" label={privatePreview ? 'Dictation unavailable' : 'Dictation · preview only'} size={18} disabled />}
              <Tool icon="wave" label={privatePreview ? "Continuous voice unavailable" : "Voice mode · preview only"} size={18} className="ag-primary" disabled />
            </>}
        </form>
        {privatePreview && voice.notice && <PreviewVoiceNotice voice={voice} />}
        {research && <small>Research mode · stored workspace evidence <button type="button" disabled={!!pending} onClick={() => setResearch(false)}>Exit</button></small>}
        {draft.length > limit && <small role="alert">Shorten your message by {draft.length - limit} characters to send.</small>}
      </div>}
    </main>
  </div>;
}
