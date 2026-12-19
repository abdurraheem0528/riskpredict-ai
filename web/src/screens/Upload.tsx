// Uploaded files as a source (contracts README "Uploads"). A supplier list (CSV or .xlsx) goes
// up as it is and lands on the confirm screen like a picked sheet. Invoices and purchase
// orders are drawn to page images here, read by the API's vision model, checked by the person
// in "Check what we read", then saved as one row per supplier.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { Connection, S } from '../api/queries';
import { api, unwrap } from '../api/client';
import { wsh } from '../api/workspace';
import { errorText } from '../api/errors';
import { isReadOnlyRole, useSession, canAdmin, canEdit } from '../app/Session';
import { useToast } from '../app/Toast';
import { navigate } from '../lib/router';
import { plural } from '../lib/format';
import { Icon } from '../ui/Icon';
import './upload.css';

export const MAX_SHEET_BYTES = 4 * 1024 * 1024;
export const MAX_DOCUMENT_FILES = 20;
const PAGES_PER_READ = 3;
const AT_ONCE = 2;

const needsConfirm = (s: S['Source']) => s.status === 'new' || s.status === 'mapping_suggested';
const isSheet = (f: File) => /\.(csv|xlsx)$/i.test(f.name);

/** The "Upload files" panel: two drop zones and the files already uploaded. */
export function UploadPanel({ conn, sources, board = false, onClose }: { conn: Connection | null; sources: S['Source'][]; compact?: boolean; board?: boolean; onClose?: () => void }) {
  const { workspace, role, portalRole } = useSession();
  const ws = workspace.id;
  const qc = useQueryClient();
  const toast = useToast();
  const editor = canEdit(role) && !isReadOnlyRole(role, portalRole);
  const mine = conn ? sources.filter((s) => s.connection_id === conn.id) : [];
  const [docs, setDocs] = useState<File[] | null>(null);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [docError, setDocError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);

  const sheet = useMutation({
    mutationFn: async (file: File) =>
      unwrap(
        api.POST('/v1/uploads/spreadsheet', {
          params: { header: wsh(ws), query: { file_name: file.name } },
          // the bytes, not the File: a retry after a token refresh sends them again
          body: (await file.arrayBuffer()) as unknown as string,
          bodySerializer: (b: unknown) => b as BodyInit,
          headers: { 'Content-Type': 'application/octet-stream' },
        }),
      ),
    onSuccess: (s) => {
      void qc.invalidateQueries({ queryKey: [ws, 'sources'] });
      void qc.invalidateQueries({ queryKey: [ws, 'connections'] });
      navigate(`/sources/${s.id}/confirm`);
    },
    onError: (e) => setSheetError(errorText(e)),
  });

  const remove = useMutation({
    mutationFn: (id: string) => unwrap(api.DELETE('/v1/sources/{source_id}', { params: { header: wsh(ws), path: { source_id: id } } })),
    onSuccess: () => {
      setRemoving(null);
      void qc.invalidateQueries({ queryKey: [ws] });
      toast({ text: 'Upload removed' });
    },
    onError: (e) => toast({ text: errorText(e) }),
  });

  const removeAll = useMutation({
    mutationFn: () => unwrap(api.DELETE('/v1/connections/{connection_id}', { params: { header: wsh(ws), path: { connection_id: conn!.id } } })),
    onSuccess: () => {
      setConfirmAll(false);
      void qc.invalidateQueries({ queryKey: [ws] });
      toast({ text: 'Every upload removed' });
    },
    onError: (e) => toast({ text: errorText(e) }),
  });

  const onSheet = (files: File[]) => {
    setSheetError(null);
    const f = files[0];
    if (!f) return;
    if (!isSheet(f)) return setSheetError(/\.xls$/i.test(f.name) ? 'This is an older Excel file (.xls). Save it as .xlsx or .csv and upload it again.' : 'Use a .csv or .xlsx file here. Invoices and purchase orders go under Documents.');
    if (f.size > MAX_SHEET_BYTES) return setSheetError('This file is over 4 MB. Keep the supplier columns and upload it again.');
    sheet.mutate(f);
  };

  const onDocs = (files: File[]) => {
    setDocError(null);
    if (!files.length) return;
    const sheets = files.filter(isSheet);
    if (sheets.length === files.length) return setDocError('Spreadsheets go under Supplier list.');
    const rest = files.filter((f) => !isSheet(f));
    if (rest.length > MAX_DOCUMENT_FILES) return setDocError(`Add up to ${MAX_DOCUMENT_FILES} files at a time.`);
    setDocs(rest);
  };

  return (
    <>
      {board ? (
        <div className="k-h">
          <span className="k-bt" aria-hidden="true"><Icon name="upload" size={18} /></span>
          <span className="k-t">
            <b>Upload files</b>
            <small>{mine.length > 0 ? `${plural(mine.length, 'upload')} · stays in this workspace` : 'Files stay in this workspace'}</small>
          </span>
          {onClose && (
            <button type="button" className="k-ib" aria-label="Close panel" onClick={onClose}>
              <Icon name="close" size={16} />
            </button>
          )}
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 15, lineHeight: '20px', fontWeight: 600 }}>Upload files</span>
            {mine.length > 0 && <span className="t12">{plural(mine.length, 'upload')}</span>}
          </div>
          <span className="t12" style={{ marginTop: -8 }}>Files stay in this workspace. Upload a new version when they change.</span>
        </>
      )}

      <div className={board ? 'k-b up-b' : undefined} style={board ? undefined : { display: 'contents' }}>
      {board && <p className="k-lede">Drop a supplier list to place your suppliers, or invoices and orders to read who you buy from. Upload a new version when they change.</p>}
      {editor ? (
        <div className="drops">
          <Drop
            icon="spreadsheet"
            title="Supplier list"
            hint="CSV or Excel (.xlsx), up to 4 MB"
            accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            busy={sheet.isPending}
            busyText="Reading the columns…"
            error={sheetError}
            onFiles={onSheet}
          />
          <Drop
            icon="upload"
            title="Invoices and purchase orders"
            hint={`PDFs or photos, up to ${MAX_DOCUMENT_FILES} files`}
            accept="application/pdf,.pdf,image/jpeg,image/png,image/webp"
            multiple
            error={docError}
            onFiles={onDocs}
          />
        </div>
      ) : (
        <div className="note info">Only editors upload files. Ask one to add your supplier list.</div>
      )}

      {mine.length > 0 && (
        <div className="uplist">
          <span className="lbl">Uploaded</span>
          {mine.map((s) =>
            removing === s.id ? (
              <div key={s.id} className="uprow ask">
                <span>Remove {s.name} and what was read from it?</span>
                <span style={{ display: 'flex', gap: 4, flex: 'none' }}>
                  <button type="button" className="b plain bsm" onClick={() => setRemoving(null)}>Cancel</button>
                  <button type="button" className="b plain bsm tx-danger" disabled={remove.isPending} onClick={() => remove.mutate(s.id)}>Remove</button>
                </span>
              </div>
            ) : (
              <div key={s.id} className="uprow">
                <span className="nm">{s.name}</span>
                {needsConfirm(s) ? (
                  <button type="button" className="b plain bsm" onClick={() => navigate(`/sources/${s.id}/confirm`)}>Review</button>
                ) : (
                  <span className="t12 tnum">{plural(s.entity_count, 'entity', 'entities')}</span>
                )}
                {editor && (
                  <button type="button" className="cib sm" aria-label={`Remove ${s.name}`} onClick={() => setRemoving(s.id)}>
                    <Icon name="close" size={14} stroke={1.75} />
                  </button>
                )}
              </div>
            ),
          )}
          {canAdmin(role, portalRole) && mine.length > 1 && (
            <button type="button" className="b plain muted bsm" style={{ alignSelf: 'flex-start', marginLeft: -8 }} onClick={() => setConfirmAll(true)}>
              Remove every upload…
            </button>
          )}
        </div>
      )}
      </div>

      {confirmAll &&
        createPortal(
          <>
            <div className="scrim" style={{ position: 'fixed' }} onClick={() => setConfirmAll(false)} aria-hidden="true" />
            <div role="alertdialog" aria-modal="true" aria-labelledby="ua-t" className="card solid" style={{ position: 'fixed', width: 400, gap: 16, zIndex: 21 }}>
              <span id="ua-t" className="h3">Remove every upload?</span>
              <span className="t13">Its {plural(mine.length, 'file')}, the entities read from them and their risks are deleted.</span>
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                <button type="button" className="b sec2" autoFocus onClick={() => setConfirmAll(false)}>Cancel</button>
                <button type="button" className="b dest" disabled={removeAll.isPending} onClick={() => removeAll.mutate()}>
                  {removeAll.isPending && <span className="spin" />}Remove all
                </button>
              </div>
            </div>
          </>,
          document.body,
        )}

      {docs && createPortal(<DocumentsReview files={docs} onClose={() => setDocs(null)} />, document.body)}
    </>
  );
}

function Drop({
  icon, title, hint, accept, multiple = false, busy = false, busyText, error, onFiles,
}: {
  icon: 'spreadsheet' | 'upload';
  title: string;
  hint: string;
  accept: string;
  multiple?: boolean;
  busy?: boolean;
  busyText?: string;
  error: string | null;
  onFiles: (files: File[]) => void;
}) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const take = (list: FileList | null) => {
    const files = list ? Array.from(list) : [];
    if (input.current) input.current.value = '';
    onFiles(multiple ? files : files.slice(0, 1));
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    if (!busy) take(e.dataTransfer.files);
  };
  return (
    <div className="dropw">
      <label
        className={`drop${over ? ' over' : ''}${busy ? ' busy' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        <input ref={input} className="vh" type="file" accept={accept} multiple={multiple} disabled={busy} onChange={(e) => take(e.target.files)} />
        <span className="dic">{busy ? <span className="spin" /> : <Icon name={icon} size={20} stroke={1.5} />}</span>
        <span className="dtx">
          <b>{title}</b>
          <span>{busy ? busyText : hint}</span>
        </span>
        <span className="dgo">{busy ? '' : 'Choose'}</span>
      </label>
      {error && <span className="err" role="alert">{error}</span>}
    </div>
  );
}

// --- Check what we read ------------------------------------------------------------------

type Doc = S['UploadDocument'] & { key: string; fileKey: string };
type FileState = {
  key: string;
  file: File;
  status: 'waiting' | 'drawing' | 'reading' | 'done' | 'failed';
  thumb?: string;
  drawn: number;
  total: number;
  found: number;
  error?: string;
};

const TYPES: { value: S['UploadDocument']['type']; label: string }[] = [
  { value: 'invoice', label: 'Invoice' },
  { value: 'purchase_order', label: 'Purchase order' },
  { value: 'other', label: 'Other' },
];

let seq = 0;
const nextKey = () => `d${++seq}`;

function fileLine(f: FileState): string {
  switch (f.status) {
    case 'waiting':
      return 'Waiting';
    case 'drawing':
      return 'Opening';
    case 'reading':
      return f.drawn > 1 ? `Reading ${plural(f.drawn, 'page')}` : 'Reading';
    case 'failed':
      return f.error ?? 'Could not be read';
    case 'done': {
      const found = f.found ? plural(f.found, 'document') : 'No invoice or order found';
      return f.total > f.drawn ? `${found} · first ${f.drawn} of ${f.total} pages` : found;
    }
  }
}

/** The documents read from the files, for the person to check, fix and save. */
export function DocumentsReview({ files, onClose }: { files: File[]; onClose: () => void }) {
  const { workspace } = useSession();
  const ws = workspace.id;
  const qc = useQueryClient();
  const [items, setItems] = useState<FileState[]>(() => files.map((file) => ({ key: nextKey(), file, status: 'waiting', drawn: 0, total: 0, found: 0 })));
  const [docs, setDocs] = useState<Doc[]>([]);
  const [model, setModel] = useState<string | null>(null);
  const [name, setName] = useState('Invoices and orders');
  const [tried, setTried] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const started = useRef(false);
  const alive = useRef(true);

  const patch = (key: string, p: Partial<FileState>) => alive.current && setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...p } : x)));

  useEffect(() => {
    alive.current = true;
    if (started.current) return () => void (alive.current = false);
    started.current = true;
    const queue = [...items];
    // pdf.js comes with this module, so it is fetched once, when documents are first added
    const pages = import('../lib/pages');
    const work = async () => {
      for (let it = queue.shift(); it; it = queue.shift()) {
        if (!alive.current) return;
        patch(it.key, { status: 'drawing' });
        try {
          const { renderFile } = await pages;
          const r = await renderFile(it.file);
          patch(it.key, { status: 'reading', thumb: r.pages[0], drawn: r.pages.length, total: r.total });
          let found = 0;
          for (let i = 0; i < r.pages.length; i += PAGES_PER_READ) {
            const pages = r.pages.slice(i, i + PAGES_PER_READ).map((image) => ({ file_name: it.file.name, image }));
            const res = await unwrap(api.POST('/v1/uploads/documents/read', { params: { header: wsh(ws) }, body: { pages } }));
            if (!alive.current) return;
            found += res.documents.length;
            const key = it.key;
            setModel(res.model);
            const add = res.documents.map((d) => ({ ...d, file_name: d.file_name || it.file.name, key: nextKey(), fileKey: key }));
            // A document that needs a supplier named goes to the top, where it is seen first. Placed on
            // arrival only, so nothing moves while someone types.
            setDocs((ds) => [...add.filter((d) => !d.supplier.trim()), ...ds, ...add.filter((d) => d.supplier.trim())]);
          }
          patch(it.key, { status: 'done', found });
        } catch (e) {
          patch(it.key, { status: 'failed', error: e instanceof Error && e.name !== 'ApiError' && !('status' in e) ? e.message : errorText(e) });
        }
      }
    };
    void Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, work));
    return () => void (alive.current = false);
    // one run per mount: `items` is the starting list
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    box.current?.querySelector<HTMLElement>('.dclose')?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const reading = items.some((f) => f.status !== 'done' && f.status !== 'failed');
  const missing = docs.filter((d) => !d.supplier.trim()).length;
  const suppliers = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of docs) {
      const k = d.supplier.trim();
      if (k) m.set(k, (m.get(k) ?? 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [docs]);

  const edit = (key: string, p: Partial<Doc>) => setDocs((ds) => ds.map((d) => (d.key === key ? { ...d, ...p } : d)));
  const drop = (key: string) => setDocs((ds) => ds.filter((d) => d.key !== key));

  const save = useMutation({
    mutationFn: () =>
      unwrap(
        api.POST('/v1/uploads/documents', {
          params: { header: wsh(ws) },
          body: {
            name: name.trim() || 'Invoices and orders',
            files: items.filter((f) => f.status === 'done').map((f) => ({ name: f.file.name.slice(0, 200), pages: Math.max(1, f.total) })),
            documents: docs.map(({ key: _k, fileKey: _f, ...d }) => ({ ...d, supplier: d.supplier.trim(), currency: d.currency.trim().toUpperCase() })),
            model,
          },
        }),
      ),
    onSuccess: (s) => {
      void qc.invalidateQueries({ queryKey: [ws, 'sources'] });
      void qc.invalidateQueries({ queryKey: [ws, 'connections'] });
      onClose();
      navigate(`/sources/${s.id}/confirm`);
    },
  });

  const onSave = () => {
    setTried(true);
    if (!missing && docs.length) save.mutate();
  };

  const lead = reading
    ? docs.length
      ? `${plural(docs.length, 'document')} so far. Reading the rest…`
      : 'Reading your files. This takes a few seconds a page.'
    : docs.length
      ? `${plural(docs.length, 'document')} from ${plural(suppliers.length, 'supplier')}. Fix anything misread, then save.`
      : 'No invoice or purchase order was found in these files.';

  return (
    <>
      <div className="scrim" style={{ position: 'fixed' }} onClick={onClose} aria-hidden="true" />
      <div className="dreview" role="dialog" aria-modal="true" aria-labelledby="dr-t" ref={box}>
        <header className="drhead">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <h2 id="dr-t" className="h3">Check what we read</h2>
            <span className="t13" aria-live="polite">{lead}</span>
          </div>
          <button type="button" className="cib dclose" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={18} stroke={1.75} />
          </button>
        </header>

        <div className="drbody">
          <ol className="dfiles" aria-label="Files">
            {items.map((f) => (
              <li key={f.key} className={`dfile ${f.status}`}>
                <span className="dthumb" aria-hidden="true">
                  {f.thumb ? <img src={f.thumb} alt="" /> : <Icon name="upload" size={16} stroke={1.5} />}
                  {(f.status === 'reading' || f.status === 'drawing') && <i className="scan" />}
                </span>
                <span className="dfmeta">
                  <b title={f.file.name}>{f.file.name}</b>
                  <span className={f.status === 'failed' ? 'tx-danger' : undefined}>{fileLine(f)}</span>
                </span>
              </li>
            ))}
          </ol>

          <div className="ddocs">
            {suppliers.length > 0 && (
              <div className="dsups" aria-label="Rows this makes">
                {suppliers.map(([s, n]) => (
                  <span key={s} className="dsup" title={s}><b>{s}</b><i>{n}</i></span>
                ))}
              </div>
            )}
            {docs.map((d, i) => (
              <DocRow key={d.key} d={d} n={i + 1} flag={tried} onEdit={(p) => edit(d.key, p)} onDrop={() => drop(d.key)} />
            ))}
            {reading && <div className="dghost" aria-hidden="true"><i /><i /></div>}
            {!reading && !docs.length && (
              <div className="note info">Try a clearer scan or photo, or upload the supplier list as a spreadsheet instead.</div>
            )}
          </div>
        </div>

        <footer className="drfoot">
          <label className="dname">
            <span className="lbl">Save as</span>
            <input className="inp" value={name} maxLength={300} onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="dacts">
            {(save.isError || (tried && missing > 0)) && (
              <span className="err" role="alert">
                {save.isError ? errorText(save.error) : `Name the supplier on ${plural(missing, 'document')} to save.`}
              </span>
            )}
            <button type="button" className="b sec2" onClick={onClose}>Cancel</button>
            <button type="button" className="b pri" disabled={reading || !docs.length || save.isPending} onClick={onSave}>
              {save.isPending && <span className="spin" />}
              {docs.length ? `Save ${plural(docs.length, 'document')}` : 'Save'}
            </button>
          </div>
        </footer>
      </div>
    </>
  );
}

function Field({ label, span, phoneWide, children }: { label: string; span: number; phoneWide?: boolean; children: ReactNode }) {
  return (
    <label className={`dfield${span >= 6 || phoneWide ? ' wide' : ''}`} style={{ '--span': span } as CSSProperties}>
      <span>{label}</span>
      {children}
    </label>
  );
}

function DocRow({ d, n, flag, onEdit, onDrop }: { d: Doc; n: number; flag: boolean; onEdit: (p: Partial<Doc>) => void; onDrop: () => void }) {
  const [total, setTotal] = useState(d.total == null ? '' : String(d.total));
  const bad = flag && !d.supplier.trim();
  const what = `${TYPES.find((t) => t.value === d.type)?.label ?? 'Document'} ${d.number || n}`;
  return (
    <section className="drow" aria-label={what}>
      <div className="drtop">
        <span className={`dtype ${d.type}`}>{d.type === 'purchase_order' ? 'PO' : d.type === 'invoice' ? 'INV' : 'DOC'}</span>
        <span className="t12 dsrc" title={d.file_name}>{d.file_name}</span>
        <button type="button" className="cib sm" aria-label={`Leave out ${what}`} onClick={onDrop}>
          <Icon name="close" size={14} stroke={1.75} />
        </button>
      </div>
      <div className="dgrid">
        <Field label="Supplier" span={6}>
          <input value={d.supplier} aria-invalid={bad || undefined} placeholder="Who sold it" maxLength={200} onChange={(e) => onEdit({ supplier: e.target.value })} />
        </Field>
        <Field label="Type" span={3}>
          <select value={d.type} onChange={(e) => onEdit({ type: e.target.value as Doc['type'] })}>
            {TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </Field>
        <Field label="Number" span={3}>
          <input value={d.number} maxLength={60} onChange={(e) => onEdit({ number: e.target.value })} />
        </Field>
        <Field label="Country" span={2}>
          <input value={d.supplier_country} maxLength={80} onChange={(e) => onEdit({ supplier_country: e.target.value })} />
        </Field>
        <Field label="City" span={3}>
          <input value={d.supplier_city} maxLength={80} onChange={(e) => onEdit({ supplier_city: e.target.value })} />
        </Field>
        <Field label="Delivery" span={3} phoneWide>
          <input type="date" value={d.delivery_date} onChange={(e) => onEdit({ delivery_date: e.target.value })} />
        </Field>
        <Field label="Total" span={2}>
          <input
            inputMode="decimal"
            value={total}
            onChange={(e) => {
              setTotal(e.target.value);
              const v = Number(e.target.value.replace(/[,\s]/g, ''));
              onEdit({ total: e.target.value.trim() && Number.isFinite(v) && v >= 0 ? v : null });
            }}
          />
        </Field>
        <Field label="Currency" span={2}>
          <input value={d.currency} maxLength={3} placeholder="USD" onChange={(e) => onEdit({ currency: e.target.value.toUpperCase() })} />
        </Field>
      </div>
    </section>
  );
}
