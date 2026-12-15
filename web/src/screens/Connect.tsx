// design/project/Connect.dc.html — Sources. The tiles are GET /v1/connections/providers
// (Google Sheets directly, others through Composio, and uploaded files), never a fixed list.
// Google uses OAuth then the Google Picker; Composio uses its hosted sign-in, then browsing
// what the tool holds (Airtable bases and tables; QuickBooks, Xero and Zoho suppliers, bills and
// purchase orders; Excel workbooks and worksheets); "Upload files" opens the drop zones
// (src/screens/Upload.tsx).
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useFeedHealth, useBrowse, useConnection, useConnections, useMapEntities, useProviders, useSources, type Connection, type S } from '../api/queries';
import { api, unwrap } from '../api/client';
import { wsh } from '../api/workspace';
import { errorText } from '../api/errors';
import { isReadOnlyRole, useSession, canAdmin, canEdit } from '../app/Session';
import { useToast } from '../app/Toast';
import { useWorkspaceState } from '../app/TopBar';
import { navigate, useLocation } from '../lib/router';
import { feedSummary, isLive } from '../lib/feeds';
import { ago, feedName, fmtDate, fmtInt, fmtTime, plural } from '../lib/format';
import { pickSpreadsheet } from '../lib/picker';
import { EntitiesLayer } from '../map/layers';
import { usePlaced } from '../map/data';
import { Icon } from '../ui/Icon';
import { ErrorState, SheetHead, SkeletonRows } from '../ui/parts';
import { Grab } from '../ui/Grab';
import { UploadPanel } from './Upload';
import airtableLogo from '../assets/source-logos/airtable.svg';
import excelLogo from '../assets/source-logos/excel.svg';
import sheetsLogo from '../assets/source-logos/google-sheets.svg';
import quickbooksLogo from '../assets/source-logos/quickbooks.svg';
import xeroLogo from '../assets/source-logos/xero.svg';
import zohoBooksLogo from '../assets/source-logos/zoho-books.svg';
import zohoInventoryLogo from '../assets/source-logos/zoho-inventory.svg';

const needsConfirm = (s: S['Source']) => s.status === 'new' || s.status === 'mapping_suggested';
const UPLOAD = 'upload';
const LOGOS: Partial<Record<string, string>> = {
  google_sheets: sheetsLogo,
  'composio:quickbooks': quickbooksLogo,
  'composio:xero': xeroLogo,
  'composio:zoho_books': zohoBooksLogo,
  'composio:zoho_inventory': zohoInventoryLogo,
  'composio:excel': excelLogo,
  'composio:airtable': airtableLogo,
};
// What each tool is read for, under its name on the tile.
const ACCOUNTING = 'Suppliers, bills';
const SUBTITLES: Record<string, string> = { quickbooks: ACCOUNTING, xero: ACCOUNTING, zoho_books: ACCOUNTING, zoho_inventory: ACCOUNTING, excel: 'OneDrive files', airtable: 'Bases and tables' };
const appOf = (provider: string) => provider.replace(/^composio:/, '');

function FeedDetails() {
  const health = useFeedHealth();
  const feeds = feedSummary(health.data);
  const sources = [...(health.data?.sources ?? [])].sort((a, b) =>
    Number(isLive(a)) - Number(isLive(b)) || feedName(a.source).localeCompare(feedName(b.source))
  );
  return (
    <aside className="sheet glass" aria-label="Data feeds">
      <Grab />
      <SheetHead back={{ to: '/dashboard', label: 'Risk map', onClick: () => navigate('/dashboard') }} />
      <h1 className="h1">Data feeds</h1>
      {health.isPending ? <SkeletonRows n={5} h={56} /> : health.isError ? (
        <ErrorState title="Could not check feeds" error={health.error} retry={() => void health.refetch()} />
      ) : (
        <>
          <span className="body15">{feeds.text}</span>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, overflowY: 'auto' }}>
            {sources.map((source) => (
              <li key={source.source} style={{ display: 'grid', gap: 4, padding: '10px 0', borderBottom: '1px solid var(--line)' }}>
                <strong>{feedName(source.source)}</strong>
                <span className="t13">
                  {source.status === 'ok' ? 'Updated' : source.status === 'empty' ? 'No new records'
                    : source.status === 'partial' ? 'Partial update' : source.status === 'throttled' ? 'Rate limited'
                    : source.status === 'skipped' ? 'Skipped' : 'Update failed'}
                  {' · '}{fmtDate(source.last_run_at)} {fmtTime(source.last_run_at)}
                </span>
                {!isLive(source) && <span className="t12">{source.last_success_at
                  ? 'Last successful update ' + ago(source.last_success_at) : 'No successful update yet'}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      <button type="button" className="b sec2" onClick={() => navigate('/connect')}>Workspace sources</button>
    </aside>
  );
}

export function Connect() {
  const { query } = useLocation();
  return query.get('panel') === 'feeds' ? <FeedDetails /> : <WorkspaceSources />;
}

function WorkspaceSources() {
  const { workspace, role, portalRole } = useSession();
  const ws = workspace.id;
  const { query } = useLocation();
  const executive = query.get('view') === 'executive';
  const returned = query.get('connection_id');
  const returnStatus = query.get('status');
  const returnCode = query.get('code');
  const providers = useProviders();
  const connections = useConnections(ws);
  const sources = useSources(ws);
  const entities = useMapEntities(ws);
  const placed = usePlaced(entities.data);
  const toast = useToast();
  const qc = useQueryClient();
  // "Step 1 of 3" belongs to the first connect flow only: once a source is live this
  // screen is where connected tools are managed, not a step.
  const { ready } = useWorkspaceState();
  const firstRun = sources.isSuccess && !ready;
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<string | null>(returned);

  // Back from Composio's hosted sign-in: wait for the connection to turn active.
  const polled = useConnection(ws, returned, true);
  const announced = useRef(false);
  useEffect(() => {
    if (!polled.data || announced.current) return;
    if (polled.data.status === 'active') {
      announced.current = true;
      toast({ text: `${polled.data.display_name} connected` });
      void qc.invalidateQueries({ queryKey: [ws, 'connections'] });
    }
  }, [polled.data, toast, qc, ws]);

  const byProvider = useMemo(() => {
    const m = new Map<string, Connection>();
    for (const c of connections.data?.items ?? []) {
      if (c.status === 'revoked') continue;
      const prev = m.get(c.provider);
      if (!prev || (c.status === 'active' && prev.status !== 'active')) m.set(c.provider, c);
    }
    return m;
  }, [connections.data]);

  const items = (providers.data?.items ?? []).filter((p) => !q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase()));
  const selConn = selected === UPLOAD ? (byProvider.get(UPLOAD) ?? null) : ((connections.data?.items ?? []).find((c) => c.id === selected) ?? [...byProvider.values()][0] ?? null);
  // Uploads have no sign-in: the tile opens the drop zones, and the connection is made with the first file.
  const uploading = selected === UPLOAD || selConn?.provider === UPLOAD;
  const admin = (canAdmin(role) && !isReadOnlyRole(role, portalRole));

  const start = useMutation({
    mutationFn: async (p: S['Provider']) => {
      if (p.kind === 'direct') {
        const r = await unwrap(api.POST('/v1/connections/google/start', { params: { header: wsh(ws) }, body: { return_path: '/connect' } }));
        return r.authorization_url;
      }
      const app = p.id.replace(/^composio:/, '');
      const r = await unwrap(api.POST('/v1/connections/composio', { params: { header: wsh(ws) }, body: { app } }));
      return r.redirect_url;
    },
    onSuccess: (url) => window.location.assign(url),
    onError: (e) => toast({ text: errorText(e) }),
  });

  const onTile = (p: S['Provider']) => {
    const c = byProvider.get(p.id);
    if (p.kind === 'upload') {
      setSelected(c?.id ?? UPLOAD);
      return;
    }
    if (c && c.status !== 'pending') {
      setSelected(c.id);
      return;
    }
    if (!admin) {
      toast({ text: 'Only an admin can connect tools. Ask one to add it.' });
      return;
    }
    start.mutate(p);
  };

  return (
    <>
      <EntitiesLayer data={placed?.fc ?? null} labels="names" />
      <aside className="sheet glass" aria-label="Connect a source">
        <Grab />
        <SheetHead back={{ to: '/', label: 'Overview', onClick: () => navigate('/') }} right={firstRun ? <span className="t12" style={{ paddingRight: 12 }}>Step 1 of 3</span> : undefined} />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: -6 }}>
          <h1 className="h1">{executive ? 'Sources' : 'Connect a source'}</h1>
          <span className="body15">Pick wherever you already keep suppliers, shipments or invoices. Access is read-only, and changes sync on their own.</span>
        </div>
        {executive && <>
          <h2>Connected sources</h2>
          {sources.isPending ? <SkeletonRows n={2} h={48} /> : sources.isError ?
            <ErrorState error={sources.error} retry={()=>void sources.refetch()} /> :
            sources.data.items.length ? sources.data.items.map(source =>
              <button className="ed-file" key={source.id} onClick={() => setSelected(source.connection_id)}>
                <Icon name="spreadsheet" size={22} />
                <strong>{source.name}</strong>
                <span>{source.row_count ?? '—'} rows</span>
                <span>{source.last_synced_at ? new Date(source.last_synced_at).toLocaleDateString() : source.status.replaceAll('_',' ')}</span>
              </button>) : <span>No files connected yet.</span>}
          <h2>Connect a source</h2>
        </>}
        {returnStatus === 'error' && (
          <div className="note" role="alert">
            <Icon name="warning" style={{ flex: 'none', marginTop: 1 }} />
            The connection did not finish{returnCode ? ` (${returnCode.replace(/_/g, ' ')})` : ''}. Try again.
          </div>
        )}
        <label style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
          <span className="searchicon"><Icon name="search" /></span>
          <span className="vh">Search tools</span>
          <input className="search" type="text" placeholder="Search tools" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        {providers.isPending ? (
          <SkeletonRows n={2} h={60} />
        ) : providers.isError ? (
          <ErrorState error={providers.error} retry={() => void providers.refetch()} />
        ) : items.length === 0 ? (
          <span className="t13">{q ? `No tool matches “${q}”.` : 'No tools are set up on this server yet. An administrator adds Google or Composio credentials to the API.'}</span>
        ) : (
          <div className="tiles">
            {items.map((p) => {
              const c = byProvider.get(p.id);
              const logo = LOGOS[p.id];
              const on = p.kind === 'upload' ? uploading : !!c && selConn?.id === c.id;
              let sub: { text: string; tone?: 'tx-live' | 'tx-danger' } = { text: p.kind === 'direct' ? 'Spreadsheets' : p.kind === 'upload' ? 'CSV, Excel, invoices' : SUBTITLES[appOf(p.id)] ?? 'Tables' };
              if (!p.available) sub = { text: 'Needs setup' };
              else if (p.kind === 'upload') sub = c?.source_count ? { text: plural(c.source_count, 'file') } : sub;
              else if (c?.status === 'active') sub = { text: 'Connected · live', tone: 'tx-live' };
              else if (c?.status === 'needs_reauth' || c?.status === 'error') sub = { text: 'Needs reconnecting', tone: 'tx-danger' };
              else if (c?.status === 'pending') sub = { text: 'Waiting for sign-in' };
              return (
                <button key={p.id} type="button" className={`ctile${on ? ' on' : ''}`} aria-pressed={on} disabled={!p.available || (start.isPending && start.variables?.id === p.id)} onClick={() => onTile(p)}>
                  <span className="mg" aria-hidden="true">
                    {logo ? <img src={logo} alt="" width={20} height={20} /> : <Icon name={p.kind === 'upload' ? 'upload' : 'sources'} size={16} stroke={1.75} />}
                  </span>
                  <span style={{ minWidth: 0 }}>
                    <b>{p.name}</b>
                    <span className={`s${sub.tone ? ` ${sub.tone}` : ''}`}>{start.isPending && start.variables?.id === p.id ? 'Opening sign-in…' : sub.text}</span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
        <span className="t12" style={{ marginTop: 'auto' }}>
          {admin ? 'More tools connect through Composio as the server adds them.' : 'Only admins connect tools. Editors pick sheets and confirm how they are read.'}
        </span>
        {uploading ? (
          <div className="fold">
            <UploadPanel conn={selConn} sources={sources.data?.items ?? []} compact />
          </div>
        ) : selConn && (
          <div className="fold">
            <ConnectionPanel conn={selConn} sources={sources.data?.items ?? []} compact />
          </div>
        )}
      </aside>

      {uploading ? (
        <section className="side above glass" aria-label="Upload files">
          <UploadPanel conn={selConn} sources={sources.data?.items ?? []} />
        </section>
      ) : selConn && (
        <section className="side above glass" aria-label={`${selConn.display_name} connection`}>
          <ConnectionPanel conn={selConn} sources={sources.data?.items ?? []} />
        </section>
      )}

      <div className="legend glass">
        <span className="k"><span className="sw ink" />From your sources</span>
        <span className="k"><span className="sw ink sq" />Your sites</span>
        <span>{entities.data ? plural(entities.data.features.length, 'entity', 'entities') + ' on the map' : ''}</span>
      </div>
    </>
  );
}

function ConnectionPanel({ conn, sources, compact = false }: { conn: Connection; sources: S['Source'][]; compact?: boolean }) {
  const { workspace, role, portalRole } = useSession();
  const ws = workspace.id;
  const toast = useToast();
  const qc = useQueryClient();
  const mine = sources.filter((s) => s.connection_id === conn.id);
  const pending = mine.find(needsConfirm) ?? null;
  const google = conn.provider === 'google_sheets';
  const [browsing, setBrowsing] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const editor = canEdit(role) && !isReadOnlyRole(role, portalRole);

  const addSource = useMutation({
    mutationFn: (body: { external_id: string; external_table_id?: string }) =>
      unwrap(api.POST('/v1/sources', { params: { header: wsh(ws) }, body: { connection_id: conn.id, ...body } })),
    onSuccess: (s) => {
      void qc.invalidateQueries({ queryKey: [ws, 'sources'] });
      navigate(`/sources/${s.id}/confirm`);
    },
    onError: (e) => toast({ text: errorText(e) }),
  });

  const pick = useMutation({
    mutationFn: async () => {
      const creds = await unwrap(api.POST('/v1/connections/{connection_id}/google/picker-token', { params: { header: wsh(ws), path: { connection_id: conn.id } } }));
      return pickSpreadsheet(creds);
    },
    onSuccess: (doc) => {
      if (doc) addSource.mutate({ external_id: doc.id });
    },
    onError: (e) => toast({ text: e instanceof Error && !('status' in e) ? e.message : errorText(e) }),
  });

  const sync = useMutation({
    mutationFn: (id: string) => unwrap(api.POST('/v1/sources/{source_id}/sync', { params: { header: wsh(ws), path: { source_id: id } } })),
    onSuccess: () => toast({ text: 'Reading it again now' }),
    onError: (e) => toast({ text: errorText(e) }),
  });

  const disconnect = useMutation({
    mutationFn: () => unwrap(api.DELETE('/v1/connections/{connection_id}', { params: { header: wsh(ws), path: { connection_id: conn.id } } })),
    onSuccess: () => {
      setConfirmDisconnect(false);
      void qc.invalidateQueries({ queryKey: [ws] });
      toast({ text: `${conn.display_name} disconnected` });
    },
    onError: (e) => toast({ text: errorText(e) }),
  });

  const reconnect = useMutation({
    mutationFn: async () => {
      if (google) {
        const r = await unwrap(api.POST('/v1/connections/google/start', { params: { header: wsh(ws) }, body: { return_path: '/connect' } }));
        return r.authorization_url;
      }
      const r = await unwrap(api.POST('/v1/connections/composio', { params: { header: wsh(ws) }, body: { app: conn.provider.replace(/^composio:/, '') } }));
      return r.redirect_url;
    },
    onSuccess: (url) => window.location.assign(url),
    onError: (e) => toast({ text: errorText(e) }),
  });

  const live = conn.status === 'active';
  const busy = pick.isPending || addSource.isPending;
  const read = mine.filter((s) => !needsConfirm(s));
  const totalRows = read.reduce((n, s) => n + (s.row_count ?? 0), 0);
  const placedN = read.reduce((n, s) => n + s.entity_count, 0);
  const lastChange = mine.map((s) => s.last_change_at).filter(Boolean).sort().pop() ?? null;
  const lastSync = mine.map((s) => s.last_synced_at).filter(Boolean).sort().pop() ?? null;
  const failing = mine.find((s) => s.status === 'error');

  const primary = pending ? (
    <button type="button" className="b pri" onClick={() => navigate(`/sources/${pending.id}/confirm`)}>Review what we found</button>
  ) : null;
  const addBtn = editor && live && (google || !browsing) ? (
    <button type="button" className={`b ${primary ? 'sec2' : 'pri'}`} style={{ flex: 1, minWidth: 0 }} disabled={busy} onClick={() => (google ? pick.mutate() : setBrowsing(true))}>
      {busy && <span className="spin" />}
      {google ? (mine.length ? 'Add a sheet' : 'Pick a sheet') : appOf(conn.provider) === 'excel' ? 'Choose a worksheet' : appOf(conn.provider) === 'airtable' ? 'Choose a table' : 'Choose what to read'}
    </button>
  ) : null;

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontSize: 15, lineHeight: '20px', fontWeight: 600 }}>{conn.display_name}</span>
        <span className="t12" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <span className={`sdot${live && !failing ? ' live' : conn.status === 'pending' ? '' : ' bad'}`} aria-hidden="true" />
          {live ? (failing ? 'Sync failed' : 'Live') : conn.status === 'pending' ? 'Waiting' : 'Needs reconnecting'}
        </span>
      </div>
      <span className="t12" style={{ marginTop: -8 }}>
        {[conn.account_label, plural(conn.source_count, google ? 'sheet' : 'table'), google && conn.watch ? 'syncs on every edit' : 'syncs on a schedule', 'read-only'].filter(Boolean).join(' · ')}
      </span>
      {conn.status_reason && !live && <span className="t12 tx-danger">{conn.status_reason}</span>}

      {mine.length > 0 && !compact && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 14, borderTop: '1px solid var(--rule)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
            <span style={{ fontSize: 13, lineHeight: '18px', fontWeight: 600 }}>Placing rows on the map</span>
            <span className="t12 tnum">{totalRows ? `${fmtInt(placedN)} of ${fmtInt(totalRows)}` : fmtInt(placedN)}</span>
          </div>
          <div className="prog" role="progressbar" aria-valuenow={placedN} aria-valuemin={0} aria-valuemax={totalRows || placedN || 1} aria-label="Rows placed">
            <i style={{ width: `${totalRows ? Math.min(100, (placedN / totalRows) * 100) : placedN ? 100 : 0}%` }} />
          </div>
          {mine.map((s) => (
            <div key={s.id} className="kv">
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</span>
              <span>
                {s.status === 'error' ? (
                  <button type="button" className="b plain bsm" onClick={() => sync.mutate(s.id)}>Retry</button>
                ) : needsConfirm(s) ? 'to review' : s.status === 'paused' ? 'paused' : plural(s.entity_count, 'entity', 'entities')}
              </span>
            </div>
          ))}
        </div>
      )}

      {mine.length > 0 && !compact && (lastChange || lastSync) && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 14, borderTop: '1px solid var(--rule)' }}>
          <span className="lbl">Changes picked up</span>
          {lastChange && <div className="ev"><span className="t12 tnum">{fmtTime(lastChange)}</span><span>Last edit in the tool · {ago(lastChange)}</span></div>}
          {lastSync && <div className="ev"><span className="t12 tnum">{fmtTime(lastSync)}</span><span>Last read · {ago(lastSync)}</span></div>}
        </div>
      )}

      {browsing && !google && <Browse conn={conn} onPick={(base, table) => { setBrowsing(false); addSource.mutate({ external_id: base, external_table_id: table }); }} onCancel={() => setBrowsing(false)} />}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
        {primary}
        {!live && conn.status !== 'pending' && (canAdmin(role) && !isReadOnlyRole(role, portalRole)) && (
          <button type="button" className="b pri" disabled={reconnect.isPending} onClick={() => reconnect.mutate()}>
            {reconnect.isPending && <span className="spin" />}Reconnect
          </button>
        )}
        {(addBtn || ((canAdmin(role) && !isReadOnlyRole(role, portalRole)) && !compact)) && (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            {addBtn}
            {(canAdmin(role) && !isReadOnlyRole(role, portalRole)) && !compact && (
              <button type="button" className="b plain muted" style={{ flex: addBtn ? 'none' : 1, padding: '0 14px', fontSize: 14 }} onClick={() => setConfirmDisconnect(true)}>
                Disconnect…
              </button>
            )}
          </div>
        )}
      </div>

      {confirmDisconnect && (
        <>
          <div className="scrim" style={{ position: 'fixed' }} onClick={() => setConfirmDisconnect(false)} aria-hidden="true" />
          <div role="alertdialog" aria-modal="true" aria-labelledby="dc-t" className="card solid" style={{ position: 'fixed', width: 400, gap: 16, zIndex: 21 }}>
            <span id="dc-t" className="h3">Disconnect {conn.display_name}?</span>
            <span className="t13">Its {plural(mine.length, 'source')}, the entities read from them and their risks are deleted. Alerts from it stop until you connect it again.</span>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" className="b sec2" autoFocus onClick={() => setConfirmDisconnect(false)}>Cancel</button>
              <button type="button" className="b dest" disabled={disconnect.isPending} onClick={() => disconnect.mutate()}>
                {disconnect.isPending && <span className="spin" />}Disconnect
              </button>
            </div>
          </div>
        </>
      )}
    </>
  );
}

function Browse({ conn, onPick, onCancel }: { conn: Connection; onPick: (externalId: string, table: string) => void; onCancel: () => void }) {
  const { workspace } = useSession();
  // The open level (a base, organisation or workbook); null at the top.
  const [open, setOpen] = useState<{ id: string; name: string; auto: boolean } | null>(null);
  const list = useBrowse(workspace.id, conn.id, open?.id);
  const items = list.data?.items;
  // One organisation or workbook only: open it, so the first thing seen is what to read.
  useEffect(() => {
    if (!open && items?.length === 1 && !items[0].selectable) setOpen({ id: items[0].id, name: items[0].name, auto: true });
  }, [open, items]);
  const back = open && !open.auto;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', paddingTop: 14, borderTop: '1px solid var(--rule)', maxHeight: 260, overflow: 'auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <span className="lbl" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{open ? open.name : list.data?.title ?? 'Tables'}</span>
        <button type="button" className="b plain bsm" onClick={() => (back ? setOpen(null) : onCancel())}>
          {back ? 'Back' : 'Cancel'}
        </button>
      </div>
      {list.isPending && <SkeletonRows n={3} h={36} />}
      {list.isError && <ErrorState error={list.error} retry={() => void list.refetch()} />}
      {list.isSuccess && list.data.items.length === 0 && <span className="t13" style={{ padding: '8px 0' }}>Nothing here to read.</span>}
      {items?.map((it) => (
        <button
          key={it.id}
          type="button"
          className="mi"
          style={{ margin: '0 -12px' }}
          disabled={it.kind === 'table' && !it.selectable}
          onClick={() => (it.selectable ? onPick(it.external_id ?? open?.id ?? 'default', it.id) : setOpen({ id: it.id, name: it.name, auto: false }))}
        >
          <span>{it.name}</span>
          <Icon name="chev" size={14} stroke={2} />
        </button>
      ))}
    </div>
  );
}
