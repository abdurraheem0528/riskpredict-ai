// One document: its header (download, share, update, versions), and under it the pages, alone or
// beside the list of its parts. Used by the Documents view and beside a conversation.
import { useRef, useState, type ReactNode } from 'react';
import { useToast } from '../../../app/Toast';
import { ApiError, errorText } from '../../../api/errors';
import { DownloadButton } from '../../../assistant/agent-cards';
import { navigate } from '../../../lib/router';
import { documentPath, previewPath, saveFile, screenFilePath, useDocument, useDocumentActions, useDocumentEdits, useScreen, type Doc, type DocDetail, type Format } from '../api';
import { Dashboard } from './Dashboard';
import { DocEdit } from './DocEdit';
import { SaveTemplateSheet } from './DocSheets';
import { EmailDraft } from './EmailDraft';
import { HeatMap, usual, type Narrow } from './HeatMap';
import { Btn, Choose, Field, FormError, MenuButton, Seg, Sheet, Spin, Trouble, useGrow, useWide, type MenuItem } from './kit';
import { Preview } from './Preview';
import { lookAgain } from './research';
import { SheetPreview } from './SheetPreview';
import { ShareSheet } from './Share';
import { ORIGIN, inSentence, isLive, onScreen, theKind, when } from './words';
import './docedit.css';

type Props = { ws: string; id: string; version?: number; onVersion: (v: number | undefined) => void; base?: Doc; onDelete?: (d: Doc) => void; gone?: ReactNode };

export function DocView({ ws, id, version, onVersion, base, onDelete, gone }: Props) {
  const toast = useToast();
  const wide = useWide();
  const detail = useDocument(ws, id);
  const act = useDocumentActions(ws);
  const edits = useDocumentEdits(ws, id);
  const [sheet, setSheet] = useState<'name' | 'share' | 'template' | null>(null);
  const [mode, setMode] = useState<'view' | 'edit'>('view');
  const [narrow, setNarrow] = useState<Narrow | null>(null); // how a heat map is narrowed on screen: its file is too
  const latest: DocDetail | undefined = detail.data;
  const d: Doc | undefined = latest && base && base.version > latest.version ? base : (latest ?? base);
  const old = d && version && version < d.version ? version : undefined;
  const frame = (children: ReactNode) => <section className="ak-panel doc" aria-label={d?.title ?? 'Document'}>{children}</section>;
  if (!d) {
    const missing = gone && detail.error instanceof ApiError && detail.error.status === 404;
    return frame(missing ? gone : detail.isError ? <Trouble error={detail.error} retry={() => void detail.refetch()} title="This document did not load" />
      : <div className="ak-skel" role="status" aria-label="Loading"><div className="sk-row"><span><i style={{ width: '52%' }} /><i style={{ width: '34%' }} /></span></div></div>);
  }
  const versions = latest?.versions ?? [];
  const asOf = old ? versions.find((v) => v.version === old)?.as_of : d.as_of;
  const updating = act.refresh.isPending;
  const update = () => act.refresh.mutate(id, { onSuccess: () => onVersion(undefined), onError: (e) => toast({ text: errorText(e) }) });
  const goBack = () => old && edits.restore.mutate(old, { onSuccess: () => onVersion(undefined), onError: (e) => toast({ text: errorText(e) }) });
  // A research report is not refreshed with new data: the same question is asked again.
  const question = d.kind === 'research_report' ? (latest?.question ?? '') : null;
  const again = () => question && lookAgain(`Look again: ${question}`);
  const screen = onScreen(d.kind);
  const live = isLive(d.kind);
  const file = (f: Format, theme?: 'dark') => d.kind === 'risk_heatmap'
    ? screenFilePath(id, f as 'png' | 'pdf', { version: old, theme, category: narrow?.category, country: narrow?.country })
    : live ? screenFilePath(id, 'pdf', { version: old }) : documentPath(id, f, old ?? d.version);
  const dark = () => void saveFile(ws, file('png', 'dark')).catch((e: unknown) => toast({ text: errorText(e) }));
  const more: MenuItem[] = screen ? [
    ...(d.kind === 'risk_heatmap' ? [{ label: 'Download a dark picture', icon: 'download' as const, run: dark }] : []),
    { label: live ? 'Name and note' : 'Name', icon: 'pencil', run: () => setSheet('name') },
    ...(onDelete ? [{ label: 'Delete', icon: 'trash' as const, line: true, run: () => onDelete(d) }] : []),
  ] : [
    ...(wide || question !== null ? [] : [{ label: 'Update with today’s data', icon: 'refresh' as const, run: update }]),
    ...(question !== null && !wide ? [{ label: 'Look again', icon: 'refresh' as const, run: again }] : []),
    { label: 'Name and note', icon: 'pencil', run: () => setSheet('name') },
    ...(question === null ? [
      { label: 'Keep it up to date', icon: 'tasks' as const, run: () => navigate(`/agent?view=tasks&new=report&document=${id}`) },
      { label: 'Save as template', icon: 'documents' as const, run: () => setSheet('template') },
    ] : [
      { label: 'Look again every Monday', icon: 'tasks' as const, run: () => lookAgain(`Every Monday, look again: ${question}`) },
    ]),
    ...(onDelete ? [{ label: 'Delete', icon: 'trash' as const, line: true, run: () => onDelete(d) }] : []),
  ];
  const editing = mode === 'edit' && !old;
  return frame(<>
    <header className="dhd">
      <div className="what">
        <h2>{d.title}</h2>
        {/* The summary and the note are the latest version's; an earlier one had its own. */}
        <p>{old ? 'An earlier version' : live ? 'Shows today’s data each time it is opened' : d.summary}</p>
        {d.note && !old && <p className="dnote">{d.note}</p>}
      </div>
      <div className="ak-acts">
        <span className="dl-pri"><DownloadButton formats={d.formats} path={(f) => file(f)} /></span>
        {d.kind !== 'supplier_email' && <Btn icon="share" onClick={() => setSheet('share')}>Share</Btn>}
        {wide && !screen && question === null && <Btn icon="refresh" busy={updating} title="Update with today’s data" aria-label="Update with today’s data" onClick={update}>Update</Btn>}
        {wide && question !== null && <Btn icon="refresh" disabled={!question} title="Ask the same question again" onClick={again}>Look again</Btn>}
        <MenuButton label="More for this document" items={more} />
      </div>
      <p className="dmeta">
        {!old && (!screen || d.kind === 'dashboard') && <Seg label="Pages or parts" value={mode} onChange={setMode} options={[{ value: 'view', label: 'Preview' }, { value: 'edit', label: 'Edit' }]} />}
        {d.kind !== 'supplier_email' && (!live || old) && <span>Data from {asOf ? inSentence(when(asOf)) : 'an earlier day'}</span>}
        {versions.length > 1 ? (
          <Choose label="Version" value={old ?? d.version} text={`Version ${old ?? d.version}`} onChange={(v) => onVersion(v === d.version ? undefined : v)}
            options={versions.map((v) => ({ value: v.version, label: `Version ${v.version}`, note: `${v.change}, ${inSentence(when(v.created_at))}` }))} />
        ) : <span>{ORIGIN[d.origin].replace(/^./, (c) => c.toUpperCase())}</span>}
        {old && <button type="button" className="lnk" disabled={edits.restore.isPending} onClick={goBack}>Go back to this version</button>}
        {old && <button type="button" className="lnk" onClick={() => onVersion(undefined)}>Show the latest</button>}
      </p>
    </header>
    {screen ? <OnScreen ws={ws} id={id} version={old} d={latest} edits={editing ? edits : undefined} narrow={narrow} onNarrow={setNarrow} />
    : <div className={editing ? 'dwork editing' : 'dwork'}>
      {editing && latest && <DocEdit d={latest} edits={edits} />}
      <Preview ws={ws} path={d.formats.includes('pdf') ? previewPath(id, old ?? d.version) : null} title={d.title} busy={updating || edits.change.isPending || edits.restore.isPending}
        instead={d.formats.includes('xlsx') ? <SheetPreview ws={ws} id={id} version={old ?? d.version} /> : undefined}
        wait={updating ? `Updating ${theKind(d.kind)} with today’s data` : 'Opening the document'} />
    </div>}
    {sheet === 'name' && <NameSheet ws={ws} d={d} onClose={() => setSheet(null)} />}
    {sheet === 'share' && <ShareSheet ws={ws} doc={d} onClose={() => setSheet(null)} />}
    {sheet === 'template' && <SaveTemplateSheet ws={ws} d={d} onClose={() => setSheet(null)} />}
  </>);
}

/** What is looked at and used rather than read: today's heat map or dashboard, or an email to finish. */
function OnScreen({ ws, id, version, d, edits, narrow, onNarrow }: { ws: string; id: string; version?: number; d?: DocDetail; edits?: ReturnType<typeof useDocumentEdits>; narrow: Narrow | null; onNarrow: (n: Narrow) => void }) {
  const found = useScreen(ws, id, version);
  const s = found.data;
  return (
    <div className="lv">
      {!s ? found.isError ? <Trouble error={found.error} retry={() => void found.refetch()} title="This did not load" /> : <p className="lv-none" role="status"><Spin size={16} /> Opening it</p>
        : <>
          {s.email ? <EmailDraft key={version ?? 'now'} ws={ws} id={id} email={s.email} fixed={!!version} />
            : s.tiles ? <Dashboard screen={s} d={d} edits={edits} />
              : s.heatmap && <HeatMap heat={s.heatmap} narrow={narrow ?? usual(s.heatmap)} onNarrow={onNarrow} />}
          {!s.email && <p className="lv-key"><span>{s.live ? 'Today’s data' : 'Data'} as of {inSentence(when(s.as_of))}</span></p>}
        </>}
    </div>
  );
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
