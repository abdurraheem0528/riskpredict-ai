// Documents: everything the Agent made for this person, and the chosen one as it will be
// printed or shown. New, download, update, versions, share, name, delete. On a phone the list
// and the document are two pages.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSession } from '../../../app/Session';
import { useToast } from '../../../app/Toast';
import { ApiError, errorText } from '../../../api/errors';
import { documentTo, DownloadButton, KIND_NAME } from '../../../assistant/agent-cards';
import { Link, navigate, useLocation } from '../../../lib/router';
import { documentPath, useDocument, useDocumentActions, useDocuments, type Doc, type DocKind } from '../api';
import { Btn, Choose, Confirm, Field, FormError, MenuButton, Nothing, Sheet, SkeletonRows, Spin, Sym, Trouble, scrollerOf, useGrow, useWide, type MenuItem } from './kit';
import { Preview } from './Preview';
import { SheetPreview } from './SheetPreview';
import { ShareSheet } from './Share';
import { ABOUT, KINDS, ORIGIN, inSentence, theKind, when } from './words';
import './documents.css';

const LIST = '/agent?view=documents';
/** Enough documents to want to search them. */
const MANY = 8;

export function DocumentsView() {
  const { workspace } = useSession();
  const ws = workspace.id;
  const { query } = useLocation();
  const id = query.get('id');
  const version = Number(query.get('v')) || undefined;
  const wide = useWide();
  const docs = useDocuments(ws);
  const act = useDocumentActions(ws);
  const [making, setMaking] = useState<DocKind | null>(null);
  const [asking, setAsking] = useState<Doc | null>(null);
  const [find, setFind] = useState('');

  const make = (kind: DocKind) => {
    setMaking(kind);
    act.create.mutate({ kind }, { onSuccess: (d) => navigate(documentTo(d.id)), onSettled: () => setMaking(null) });
  };
  const items = docs.data?.items ?? [];
  const words = find.trim().toLowerCase();
  const rows = words ? items.filter((d) => `${d.title} ${KIND_NAME[d.kind]} ${d.summary} ${d.note}`.toLowerCase().includes(words)) : items;
  const shown = id ?? (wide ? items[0]?.id : undefined);
  const kinds: MenuItem[] = KINDS.map((k) => ({ label: KIND_NAME[k], note: ABOUT[k], icon: k, run: () => make(k) }));
  const failed = act.create.isError && !making;

  const list = (
    <div className="ak-col doclist">
      <header className="ak-head">
        <h1>Documents</h1>
        {!!items.length && <MenuButton wide align="start" label="New document" className="btn ak-btn" items={kinds} disabled={!!making}><Sym name="plus" size={16} pen={1.9} />New</MenuButton>}
      </header>
      {items.length > MANY && (
        <label className="ak-search inpage"><Sym name="search" size={15} /><input type="search" value={find} placeholder="Search documents" aria-label="Search documents" onChange={(e) => setFind(e.target.value)} /></label>
      )}
      {docs.isPending && <SkeletonRows rows={5} lines={3} />}
      {docs.isError && !docs.data && <Trouble error={docs.error} retry={() => void docs.refetch()} title="Your documents did not load" />}
      {failed && !!items.length && <FormError error={act.create.error} />}
      {docs.isSuccess && !items.length && <First making={making} onMake={make} error={failed ? act.create.error : null} />}
      {!!items.length && (
        <ul className="grp list">
          {making && <li><div className="row static"><span className="lead"><Spin size={16} /></span><span className="rt"><b>{KIND_NAME[making]}</b><small>Making it from today’s data</small></span></div></li>}
          {rows.map((d) => <li key={d.id}><Row d={d} on={!making && d.id === shown} /></li>)}
          {!rows.length && <li><p className="ak-none">Nothing matches “{find.trim()}”.</p></li>}
        </ul>
      )}
    </div>
  );
  const panel = wide && making && items.length ? <div className="ak-side"><section className="ak-panel doc" aria-label="New document"><header className="dhd"><h2>{KIND_NAME[making]}</h2></header><Preview ws={ws} path={null} busy title={KIND_NAME[making]} wait={`Making ${theKind(making)} from today’s data`} /></section></div>
    : shown && <Panel key={shown} ws={ws} id={shown} version={id ? version : undefined} base={items.find((d) => d.id === shown)} wide={wide} listed={docs.isSuccess} onDelete={setAsking} />;
  const split = wide && (!!panel || docs.isPending);
  return (
    <div className={`hxp agv docs${split ? ' split' : ''}`}>
      {(wide || !id) && list}
      {(wide || id) && (panel || (split && <div className="ak-side"><div className="ak-panel" /></div>))}
      {asking && (
        <Confirm title={`Delete “${asking.title}”?`} action="Delete" onClose={() => setAsking(null)}
          text={`${asking.version > 1 ? 'Every version of it is deleted.' : 'It cannot be brought back.'} A copy shared in a channel stays there.`}
          run={async () => { await act.remove.mutateAsync(asking.id); navigate(LIST, { replace: true }); }} />
      )}
    </div>
  );
}

function Row({ d, on }: { d: Doc; on: boolean }) {
  return (
    <Link className="row" to={documentTo(d.id)} aria-current={on || undefined}>
      <span className="lead"><Sym name={d.kind} size={20} /></span>
      <span className="rt"><b>{d.title}</b><small>{d.summary}</small><small className="q">{when(d.updated_at)}, {ORIGIN[d.origin]}</small></span>
    </Link>
  );
}

/** Nothing yet: the seven kinds, each one click. */
function First({ making, onMake, error }: { making: DocKind | null; onMake: (k: DocKind) => void; error: unknown }) {
  return (
    <div className="first">
      <Nothing icon="documents" title="Make your first document" text="Each one is made from today’s data, ready to send or present. You can ask for one in a chat, too." />
      <ul className="grp list">
        {KINDS.map((k) => (
          <li key={k}>
            <button type="button" className="row" disabled={!!making} onClick={() => onMake(k)}>
              <span className="lead">{making === k ? <Spin size={16} /> : <Sym name={k} size={20} />}</span>
              <span className="rt"><b>{KIND_NAME[k]}</b><small>{making === k ? 'Making it from today’s data' : ABOUT[k]}</small></span>
              <Sym name="right" size={16} pen={2} />
            </button>
          </li>
        ))}
      </ul>
      {error != null && <FormError error={error} />}
    </div>
  );
}

// --- the chosen document ---------------------------------------------------------------------------

function Panel({ ws, id, version, base, wide, listed, onDelete }: { ws: string; id: string; version?: number; base?: Doc; wide: boolean; listed: boolean; onDelete: (d: Doc) => void }) {
  const toast = useToast();
  const detail = useDocument(ws, id);
  const act = useDocumentActions(ws);
  const [naming, setNaming] = useState(false);
  const [sharing, setSharing] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const d: Doc | undefined = detail.data && base && base.version > detail.data.version ? base : (detail.data ?? base);
  const versions = detail.data?.versions ?? [];
  useEffect(() => {
    if (!wide) scrollerOf(box.current)?.scrollTo?.(0, 0);
  }, [wide]);

  const back = !wide && <button type="button" className="ak-crumb" onClick={() => navigate(LIST, { replace: true })}><Sym name="back" size={20} pen={2} />Documents</button>;
  const frame = (children: ReactNode) => <div className="ak-side" ref={box}>{back}<section className="ak-panel doc" aria-label="Document">{children}</section></div>;
  if (!d) {
    const gone = listed && detail.error instanceof ApiError && detail.error.status === 404;
    return frame(gone ? <Nothing icon="documents" title="This document is not here any more" text="It may have been deleted."><div className="ak-acts"><Btn onClick={() => navigate(LIST, { replace: true })}>Show all documents</Btn></div></Nothing>
      : detail.isError ? <Trouble error={detail.error} retry={() => void detail.refetch()} title="This document did not load" />
        : <div className="ak-skel" role="status" aria-label="Loading"><div className="sk-row"><span><i style={{ width: '52%' }} /><i style={{ width: '34%' }} /></span></div></div>);
  }
  const old = version && version < d.version ? version : undefined;
  const asOf = old ? versions.find((v) => v.version === old)?.as_of : d.as_of;
  const show = (v: number) => navigate(v === d.version ? documentTo(id) : `${documentTo(id)}&v=${v}`, { replace: true });
  const updating = act.refresh.isPending;
  const update = () => act.refresh.mutate(id, {
    onSuccess: () => navigate(documentTo(id), { replace: true }),
    onError: (e) => toast({ text: errorText(e) }),
  });
  const more: MenuItem[] = [
    ...(wide ? [] : [{ label: 'Update with today’s data', icon: 'refresh' as const, run: update }]),
    { label: 'Name and note', icon: 'pencil', run: () => setNaming(true) },
    { label: 'Delete', icon: 'trash', line: true, run: () => onDelete(d) },
  ];
  return frame(<>
    <header className="dhd">
      <div className="what">
        <h2>{d.title}</h2>
        {/* The summary and the note are the latest version's; an earlier one had its own. */}
        <p>{old ? 'An earlier version' : d.summary}</p>
        {d.note && !old && <p className="dnote">{d.note}</p>}
      </div>
      <div className="ak-acts">
        <span className="dl-pri"><DownloadButton formats={d.formats} path={(f) => documentPath(id, f, old ?? d.version)} /></span>
        <Btn icon="share" onClick={() => setSharing(true)}>Share</Btn>
        {wide && <Btn icon="refresh" busy={updating} title="Update with today’s data" aria-label="Update with today’s data" onClick={update}>Update</Btn>}
        <MenuButton label="More for this document" items={more} />
      </div>
      <p className="dmeta">
        <span>Data from {asOf ? inSentence(when(asOf)) : 'an earlier day'}</span>
        {versions.length > 1 ? (
          <Choose label="Version" value={old ?? d.version} text={`Version ${old ?? d.version}`} onChange={show}
            options={versions.map((v) => ({ value: v.version, label: `Version ${v.version}`, note: when(v.as_of) }))} />
        ) : <span>{ORIGIN[d.origin].replace(/^./, (c) => c.toUpperCase())}</span>}
        {old && <button type="button" className="lnk" onClick={() => show(d.version)}>Show the latest</button>}
      </p>
    </header>
    <Preview ws={ws} path={d.formats.includes('pdf') ? documentPath(id, 'pdf', old ?? d.version) : null} title={d.title} busy={updating}
      instead={d.formats.includes('xlsx') ? <SheetPreview ws={ws} id={id} version={old ?? d.version} /> : undefined}
      wait={updating ? `Updating ${theKind(d.kind)} with today’s data` : 'Opening the document'} />
    {naming && <NameSheet ws={ws} d={d} onClose={() => setNaming(false)} />}
    {sharing && <ShareSheet ws={ws} doc={d} onClose={() => setSharing(false)} />}
  </>);
}

function NameSheet({ ws, d, onClose }: { ws: string; d: Doc; onClose: () => void }) {
  const { update } = useDocumentActions(ws);
  const [title, setTitle] = useState(d.title);
  const [note, setNote] = useState(d.note);
  const area = useRef<HTMLTextAreaElement>(null);
  useGrow(area, note);
  const name = title.trim();
  const save = () => {
    if (name === d.title && note.trim() === d.note) return onClose();
    update.mutate({ id: d.id, ...(name !== d.title ? { title: name } : {}), ...(note.trim() !== d.note ? { note: note.trim() } : {}) }, { onSuccess: onClose });
  };
  return (
    <Sheet title="Name and note" onClose={onClose} busy={update.isPending} foot={<><Btn onClick={onClose} disabled={update.isPending}>Cancel</Btn><Btn pri busy={update.isPending} disabled={!name} onClick={save}>Save</Btn></>}>
      <Field label="Name">{(p) => <input {...p} data-first className="ak-input" type="text" value={title} maxLength={120} autoComplete="off" onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && name) save(); }} />}</Field>
      <Field label="Note" hint="It is printed in the document, under the title.">{(p) => <textarea {...p} ref={area} className="ak-input" rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
      {update.isError && !update.isPending && <FormError error={update.error} />}
    </Sheet>
  );
}
