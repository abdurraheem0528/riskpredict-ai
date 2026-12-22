// Organising chats: folders in the sidebar, and the sheets that move, export and share one.
import { useState, type ReactNode } from 'react';
import { useSession } from '../../app/Session';
import { useToast } from '../../app/Toast';
import { errorText } from '../../api/errors';
import type { Chat } from '../../assistant/api';
import { navigate } from '../../lib/router';
import { useChannels } from './api';
import { exportChat, useChatActions, useChatList, useFolders } from './chats';
import { AgentIcon } from './icons';
import { channelTo } from './place';
import type { ChatAsk, FolderAsk } from './Sidebar';
import { Btn, Confirm, Field, FormError, MenuButton, Sheet } from './views/kit';

type Folder = { id: string; name: string; chats: number };

function FolderRow({ folder, row, onAsk }: { folder: Folder; row: (c: Chat) => ReactNode; onAsk: (x: FolderAsk) => void }) {
  const { workspace } = useSession();
  const toast = useToast();
  const actions = useChatActions(workspace.id);
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  const inside = useChatList(workspace.id, { folder_id: folder.id }, open);
  const chats = inside.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <li className={over ? 'ag-drop' : undefined}
      onDragOver={(e) => { if (!e.dataTransfer.types.includes('text/rp-chat')) return; e.preventDefault(); setOver(true); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const id = e.dataTransfer.getData('text/rp-chat');
        if (id) void actions.move(id, folder.id).then(() => toast({ text: `Moved to ${folder.name}` }), (x) => toast({ text: errorText(x) }));
      }}>
      <div className="ag-chat">
        <button type="button" className="si" aria-expanded={open} title={folder.name} onClick={() => setOpen(!open)}>
          <AgentIcon name={open ? 'down' : 'right'} size={14} /><AgentIcon name="folder" size={16} /><span>{folder.name}</span>
        </button>
        <MenuButton label={`Options for the folder ${folder.name}`} className="hib ag-opt" items={[
          { label: 'Rename', icon: 'pencil', run: () => onAsk({ ask: 'folder', folder }) },
          { label: 'Delete folder', icon: 'trash', line: true, run: () => onAsk({ ask: 'unfolder', folder }) },
        ]} />
      </div>
      {open && (
        <ul className="ag-inside" aria-label={`Chats in ${folder.name}`}>
          {chats.map(row)}
          {inside.isSuccess && !chats.length && <li><p className="ag-hint">Empty. Drag a chat here, or use its menu.</p></li>}
          {inside.isError && <li><p className="ag-hint">Did not load. <button type="button" onClick={() => void inside.refetch()}>Try again</button></p></li>}
        </ul>
      )}
    </li>
  );
}

export function Folders({ row, onAsk }: { row: (c: Chat) => ReactNode; onAsk: (x: FolderAsk) => void }) {
  const { workspace } = useSession();
  const folders = useFolders(workspace.id);
  const list = folders.data?.items ?? [];
  return (
    <section className="ag-group" aria-label="Folders">
      <header><h2 className="hsg">Folders</h2><button type="button" className="hib" aria-label="New folder" title="New folder" onClick={() => onAsk({ ask: 'folder' })}><AgentIcon name="plus" size={16} /></button></header>
      {folders.isError && !folders.data && <p className="ag-hint">Folders did not load. <button type="button" onClick={() => void folders.refetch()}>Try again</button></p>}
      <ul>{list.map((f) => <FolderRow key={f.id} folder={f} row={row} onAsk={onAsk} />)}</ul>
    </section>
  );
}

function NameSheet({ title, action, name, save, onClose }: { title: string; action: string; name: string; save: (name: string) => Promise<unknown>; onClose: () => void }) {
  const [text, setText] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const go = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await save(text.trim());
      onClose();
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };
  return (
    <Sheet size="s" title={title} onClose={onClose} busy={busy}
      foot={<><Btn onClick={onClose} disabled={busy}>Cancel</Btn><Btn pri busy={busy} disabled={!text.trim()} onClick={() => void go()}>{action}</Btn></>}>
      <Field label="Name">{(p) => <input {...p} data-first className="ak-input" value={text} maxLength={60}
        onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void go(); } }} />}</Field>
      {error != null && <FormError error={error} />}
    </Sheet>
  );
}

export function FolderSheet({ sheet, onClose }: { sheet: FolderAsk; onClose: () => void }) {
  const { workspace } = useSession();
  const actions = useChatActions(workspace.id);
  if (sheet.ask === 'unfolder') {
    return <Confirm title="Delete this folder?" text={`The chats in “${sheet.folder.name}” stay in your list.`} action="Delete folder" run={() => actions.removeFolder(sheet.folder.id)} onClose={onClose} />;
  }
  const folder = sheet.folder;
  return <NameSheet title={folder ? 'Rename folder' : 'New folder'} action={folder ? 'Rename' : 'Make folder'} name={folder?.name ?? ''}
    save={(name) => (folder ? actions.renameFolder(folder.id, name) : actions.addFolder(name))} onClose={onClose} />;
}

function MoveChat({ chat, onClose }: { chat: ChatAsk['chat']; onClose: () => void }) {
  const { workspace } = useSession();
  const toast = useToast();
  const actions = useChatActions(workspace.id);
  const folders = useFolders(workspace.id);
  const [making, setMaking] = useState(false);
  const move = async (id: string | null, name?: string) => {
    try {
      await actions.move(chat.id, id);
      toast({ text: id ? `Moved to ${name}` : 'Taken out of its folder' });
      onClose();
    } catch (e) {
      toast({ text: errorText(e) });
    }
  };
  if (making) {
    return <NameSheet title="New folder" action="Move here" name="" onClose={onClose}
      save={async (name) => { const f = await actions.addFolder(name); await actions.move(chat.id, f.id); }} />;
  }
  return (
    <Sheet size="s" title="Move to folder" sub={chat.title} onClose={onClose}>
      <ul className="ag-picks">
        {(folders.data?.items ?? []).map((f) => (
          <li key={f.id}><button type="button" aria-current={chat.folder_id === f.id || undefined} onClick={() => void move(f.id, f.name)}><AgentIcon name="folder" size={16} /><span>{f.name}</span>{chat.folder_id === f.id && <AgentIcon name="check" size={16} />}</button></li>
        ))}
        <li><button type="button" data-first onClick={() => setMaking(true)}><AgentIcon name="plus" size={16} /><span>New folder</span></button></li>
        {chat.folder_id && <li><button type="button" onClick={() => void move(null)}><AgentIcon name="close" size={16} /><span>Take out of the folder</span></button></li>}
      </ul>
    </Sheet>
  );
}

function ExportChat({ chat, onClose }: { chat: ChatAsk['chat']; onClose: () => void }) {
  const { workspace } = useSession();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const save = async (format: 'pdf' | 'docx' | 'txt') => {
    setBusy(format);
    try {
      await exportChat(workspace.id, chat.id, format);
      onClose();
    } catch (e) {
      setError(e);
      setBusy(null);
    }
  };
  return (
    <Sheet size="s" title="Export this chat" sub={chat.title} onClose={onClose}>
      <ul className="ag-picks">
        {([['pdf', 'PDF'], ['docx', 'Word'], ['txt', 'Plain text']] as const).map(([format, label], i) => (
          <li key={format}><button type="button" data-first={i === 0 || undefined} disabled={!!busy} onClick={() => void save(format)}><AgentIcon name="download" size={16} /><span>{label}</span>{busy === format && <span className="gc-spin" role="img" aria-label="Preparing" />}</button></li>
        ))}
      </ul>
      {error != null && <FormError error={error} />}
    </Sheet>
  );
}

/** A frozen copy of the chat, or with `message` of that answer, to a channel. Names who will see it first. */
export function ShareChat({ chat, message, onClose }: { chat: string; message?: string; onClose: () => void }) {
  const { workspace, user } = useSession();
  const toast = useToast();
  const actions = useChatActions(workspace.id);
  const channels = useChannels(workspace.id);
  const [picked, setPicked] = useState<{ id: string; name: string; people: number; visibility: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const list = channels.data?.items ?? [];
  const who = picked && (picked.visibility === 'private' ? `the ${picked.people === 1 ? 'one person' : `${picked.people} people`} on #${picked.name}` : `everyone in ${workspace.name}, ${picked.people} ${picked.people === 1 ? 'person' : 'people'}`);
  const share = async () => {
    if (!picked || busy) return;
    setBusy(true);
    try {
      await actions.share(chat, picked.id, message);
      toast({ text: `Shared to #${picked.name}` });
      onClose();
      navigate(channelTo(picked.id));
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };
  return (
    <Sheet size="s" title={message ? 'Share this answer' : 'Share this chat'} onClose={onClose} busy={busy}
      sub={picked ? `A copy as it is now will be seen by ${who}. Your chat stays private.` : 'Choose a channel. Your chat stays private; the channel gets a copy.'}
      foot={picked ? <><Btn onClick={() => setPicked(null)} disabled={busy}>Back</Btn><Btn pri data-first busy={busy} onClick={() => void share()}>Share to #{picked.name}</Btn></> : undefined}>
      {!picked && (
        <ul className="ag-picks" key={user.id}>
          {list.map((c) => <li key={c.id}><button type="button" onClick={() => setPicked(c)}><AgentIcon name={c.visibility === 'private' ? 'lock' : 'channel'} size={16} /><span>{c.name}</span></button></li>)}
          {channels.isSuccess && !list.length && <li><p className="ag-hint">There is no channel yet. Start one under Channels.</p></li>}
        </ul>
      )}
      {error != null && <FormError error={error} />}
    </Sheet>
  );
}

export function ChatSheet({ sheet, onClose }: { sheet: ChatAsk; onClose: () => void }) {
  if (sheet.ask === 'move') return <MoveChat chat={sheet.chat} onClose={onClose} />;
  if (sheet.ask === 'export') return <ExportChat chat={sheet.chat} onClose={onClose} />;
  return sheet.ask === 'share' ? <ShareChat chat={sheet.chat.id} onClose={onClose} /> : null;
}
