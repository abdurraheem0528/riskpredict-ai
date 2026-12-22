// Documents: everything the Agent made for this person, and the chosen one as it will be
// printed or shown. New, download, update, versions, share, name, delete. On a phone the list
// and the document are two pages.
import { useEffect, useRef, useState } from 'react';
import { useSession } from '../../../app/Session';
import { useToast } from '../../../app/Toast';
import { errorText } from '../../../api/errors';
import { documentTo, KIND_NAME } from '../../../assistant/agent-cards';
import { Link, navigate, useLocation } from '../../../lib/router';
import { useDocumentActions, useDocuments, useTemplateActions, useTemplates, type Doc, type DocKind } from '../api';
import { LookSheet, TemplatesSheet } from './DocSheets';
import { DocView } from './DocView';
import { Btn, Confirm, FormError, MenuButton, Nothing, SkeletonRows, Spin, Sym, Trouble, scrollerOf, useWide, type MenuItem } from './kit';
import { Preview } from './Preview';
import { ABOUT, KINDS, ORIGIN, theKind, when } from './words';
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
  const toast = useToast();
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
  const templates = useTemplates(ws);
  const fromTemplate = useTemplateActions(ws).make;
  const [managing, setManaging] = useState(false);
  const looking = query.get('look') === '1';
  const setLooking = (on: boolean) => navigate(on ? `${LIST}&look=1` : LIST, { replace: true });
  const saved = templates.data?.items ?? [];
  const kinds: MenuItem[] = [
    ...KINDS.map((k) => ({ label: KIND_NAME[k], note: ABOUT[k], icon: k, run: () => make(k) })),
    ...saved.map((t, i) => ({
      label: t.name, note: `Template: ${t.parts.join(', ')}`, icon: t.kind, line: i === 0,
      run: () => fromTemplate.mutate(t.id, { onSuccess: (d) => navigate(documentTo(d.id)), onError: (e) => toast({ text: errorText(e) }) }),
    })),
  ];
  const failed = act.create.isError && !making;

  const list = (
    <div className="ak-col doclist">
      <header className="ak-head">
        <h1>Documents</h1>
        <MenuButton label="Company look and templates" items={[
          { label: 'Company look', note: 'Logo, colour and name on every document', run: () => setLooking(true) },
          ...(saved.some((t) => t.mine) ? [{ label: 'Manage templates', run: () => setManaging(true) }] : []),
        ]} />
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
      {looking && <LookSheet ws={ws} onClose={() => setLooking(false)} />}
      {managing && <TemplatesSheet ws={ws} onClose={() => setManaging(false)} />}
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
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!wide) scrollerOf(box.current)?.scrollTo?.(0, 0);
  }, [wide]);
  return (
    <div className="ak-side" ref={box}>
      {!wide && <button type="button" className="ak-crumb" onClick={() => navigate(LIST, { replace: true })}><Sym name="back" size={20} pen={2} />Documents</button>}
      <DocView ws={ws} id={id} version={version} base={base} onDelete={onDelete}
        onVersion={(v) => navigate(v ? `${documentTo(id)}&v=${v}` : documentTo(id), { replace: true })}
        gone={listed ? <Nothing icon="documents" title="This document is not here any more" text="It may have been deleted."><div className="ak-acts"><Btn onClick={() => navigate(LIST, { replace: true })}>Show all documents</Btn></div></Nothing> : undefined} />
    </div>
  );
}
