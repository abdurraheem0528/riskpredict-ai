// design/project/Connect.dc.html — Sources. The tiles are GET /v1/connections/providers
// (Google Sheets directly, others through Composio, and uploaded files), never a fixed list.
// Google uses OAuth then the Google Picker; Composio uses its hosted sign-in, then browsing
// what the tool holds (Airtable bases and tables; QuickBooks, Xero and Zoho suppliers, bills and
// purchase orders; Excel workbooks and worksheets); "Upload files" opens the drop zones
// (src/screens/Upload.tsx).
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useFeedHealth, useBrowse, useConnection, useConnections, useMapEntities, useProviders, useSources, type Connection, type S } from '../api/queries';
import { usePanelEscape } from '../app/usePanelEscape';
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
import { dropAsked, troubled } from './asked';
import './rm-kit.css';
import './rm-sources.css';
import './rm-connect-overlays.css';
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
  // ?state=down (the Agent's "show me disconnected sources"): only what failed or went quiet, saying what.
  const onlyDown = query.get('state') === 'down';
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

  usePanelEscape(!!selected && selected !== UPLOAD, () => setSelected(null));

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

  const wrong = onlyDown ? troubled(connections.data?.items ?? [], sources.data?.items ?? []) : null;
  const downNote = wrong && connections.data && sources.data && (
    <div className="src-down" role="status">
      <span>{wrong.size ? 'Showing sources that need attention.' : 'All your sources are up to date.'}</span>
      <button type="button" onClick={() => dropAsked('state')}>Show all</button>
    </div>
  );
  const items = (providers.data?.items ?? []).filter((p) => !q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase()));
  const selConn = selected === UPLOAD ? (byProvider.get(UPLOAD) ?? null) : ((connections.data?.items ?? []).find((c) => c.id === selected) ?? [...byProvider.values()][0] ?? null);
  // Uploads have no sign-in: the tile opens the drop zones, and the connection is made with the first file.
  const uploading = selected === UPLOAD || selConn?.provider === UPLOAD;
  const admin = canAdmin(role, portalRole);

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

  // The Risk manager (boards RM-Sources, RM-Connection, RM-Upload, RM-Sources-phone): a page
  // over the map with what is connected, then every tool, and the chosen one's panel beside it.
  if (!executive) {
    const live = (connections.data?.items ?? []).filter((c) => c.status !== 'revoked');
    const allSources = sources.data?.items ?? [];
    const broken = live.filter((c) => c.status === 'needs_reauth' || c.status === 'error');
    const open = selected ? (uploading ? 'upload' : selConn ? 'conn' : null) : null;
    const nameOf = (c: Connection) => (c.provider === UPLOAD ? 'Uploaded files' : c.display_name);
    const rowText = (c: Connection) => {
      const mine = allSources.filter((s) => s.connection_id === c.id);
      const last = mine.map((s) => s.last_synced_at).filter(Boolean).sort().pop() ?? null;
      const what = c.provider === UPLOAD ? 'Upload' : (providers.data?.items.find((p) => p.id === c.provider)?.name ?? c.display_name);
      const count = plural(mine.length || c.source_count, c.provider === UPLOAD ? 'file' : c.provider === 'google_sheets' ? 'sheet' : 'table');
      if (c.status === 'needs_reauth' || c.status === 'error') return `${what} · ${count} · ${c.status_reason ?? 'stopped syncing'}`;
      return [what, count, last ? `synced ${ago(last)}` : null].filter(Boolean).join(' · ');
    };
    return (
      <>
        <div className="src-page">
          <div className={`src-wrap${open ? ' open' : ''}`}>
            <div className="src-main">
              <header className="src-top">
                <div>
                  <h1 className="src-h1">Sources</h1>
                  <p className="src-sub">Pick wherever you already keep suppliers, shipments or invoices. RiskPredict reads your selected data and syncs changes automatically.</p>
                </div>
                {firstRun && <span className="k-chip">Step 1 of 3</span>}
              </header>

              {returnStatus === 'error' && (
                <div className="k-note warn" role="alert">
                  <Icon name="warning" />
                  <span><b>The connection did not finish{returnCode ? ` (${returnCode.replace(/_/g, ' ')})` : ''}.</b> Try again.</span>
                </div>
              )}

              <section className="k-sec" aria-labelledby="src-cs">
                <h2 id="src-cs" className="src-h2">Connected sources</h2>
                {broken.map((c) => (
                  <div key={c.id} className="k-note warn src-warn" role="status">
                    <Icon name="warning" />
                    <span><b>{nameOf(c)} needs reconnecting.</b> {c.status_reason ? `${c.status_reason.replace(/\.$/, '')}, so` : 'It stopped syncing, so'} risks from it are not updating.</span>
                    <button type="button" className="k-btn pri" onClick={() => setSelected(c.id)}>Reconnect</button>
                  </div>
                ))}
                {downNote}
                {connections.isPending || sources.isPending ? (
                  <SkeletonRows n={2} h={56} />
                ) : connections.isError ? (
                  <ErrorState error={connections.error} retry={() => void connections.refetch()} />
                ) : wrong && !wrong.size ? null : live.length === 0 ? (
                  <div className="k-note"><Icon name="info" /><span>Nothing connected yet. Pick a tool below, or upload a supplier list.</span></div>
                ) : (
                  <ul className="k-grp k-list ic src-conn" aria-label="Connected sources">
                    {live.filter((c) => !wrong || wrong.has(c.id)).map((c) => {
                      const on = selected === c.id || (c.provider === UPLOAD && selected === UPLOAD);
                      const bad = c.status === 'needs_reauth' || c.status === 'error';
                      const failing = allSources.some((s) => s.connection_id === c.id && s.status === 'error');
                      const logo = LOGOS[c.provider];
                      return (
                        <li key={c.id} className={on ? 'on' : undefined}>
                          <button type="button" className={`k-row${on ? ' on' : ''}`} aria-pressed={on} onClick={() => setSelected(on ? null : c.id)}>
                            <span className="k-bt" aria-hidden="true">{logo ? <img src={logo} alt="" width={24} height={24} /> : <Icon name={c.provider === UPLOAD ? 'upload' : 'sources'} size={18} />}</span>
                            <span className="k-rt"><b>{nameOf(c)}</b><small className={wrong ? 'src-wrong' : undefined}>{wrong ? wrong.get(c.id)!.join(' · ') : rowText(c)}</small></span>
                            {c.provider === UPLOAD && !wrong ? (
                              <span className="k-stt">{plural(c.source_count, 'file')}</span>
                            ) : bad || failing || wrong ? (
                              <span className="k-stt warn"><Icon name="warning" size={14} />{bad ? 'Needs reconnecting' : failing ? 'Sync failed' : 'Not updating'}</span>
                            ) : c.status === 'pending' ? (
                              <span className="k-stt">Waiting for sign-in</span>
                            ) : (
                              <span className="k-stt">{c.source_count ? <><i className="k-dot ok" />Connected · live</> : 'Connected · no source selected'}</span>
                            )}
                            <Icon name="chev" />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              <section className="k-sec" aria-labelledby="src-ct">
                <div className="src-ct">
                  <h2 id="src-ct" className="src-h2">Connect a source</h2>
                  <label className="src-q">
                    <Icon name="search" />
                    <span className="vh">Search tools</span>
                    <input type="search" placeholder="Search tools" value={q} onChange={(e) => setQ(e.target.value)} />
                  </label>
                </div>
                {providers.isPending ? (
                  <SkeletonRows n={2} h={60} />
                ) : providers.isError ? (
                  <ErrorState error={providers.error} retry={() => void providers.refetch()} />
                ) : items.length === 0 ? (
                  <span className="k-small" style={{ fontSize: 13 }}>{q ? `No tool matches “${q}”.` : 'No tools are set up on this server yet. An administrator adds Google or Composio credentials to the API.'}</span>
                ) : (
                  <div className="src-tiles">
                    {items.map((p) => {
                      const c = byProvider.get(p.id);
                      const logo = LOGOS[p.id];
                      const on = p.kind === 'upload' ? open === 'upload' : !!c && open === 'conn' && selConn?.id === c.id;
                      const opening = start.isPending && start.variables?.id === p.id;
                      const sub = opening ? 'Opening sign-in…' : !p.available ? 'Needs setup' : c?.status === 'pending' ? 'Waiting for sign-in' : p.kind === 'direct' ? 'Spreadsheets' : p.kind === 'upload' ? 'CSV, Excel, invoices' : SUBTITLES[appOf(p.id)] ?? 'Tables';
                      return (
                        <button key={p.id} type="button" className={`ctile k-tile${on ? ' on' : ''}`} aria-pressed={on} disabled={!p.available || opening} onClick={() => onTile(p)}>
                          <span className="k-bt" aria-hidden="true">
                            {logo ? <img src={logo} alt="" width={24} height={24} /> : <Icon name={p.kind === 'upload' ? 'upload' : 'sources'} size={18} />}
                          </span>
                          <span className="x"><b>{p.name}</b><small>{sub}</small></span>
                        </button>
                      );
                    })}
                  </div>
                )}
                <p className="k-small" style={{ fontSize: 13, margin: 0 }}>
                  {admin ? 'More tools appear here as your admin sets them up.' : 'Only admins connect tools. Editors pick sheets and confirm how they are read.'}
                </p>
              </section>
            </div>

            {open === 'upload' ? (
              <section className="src-side" aria-label="Upload files">
                <UploadPanel conn={selConn} sources={allSources} board onClose={() => setSelected(null)} />
              </section>
            ) : open === 'conn' && selConn ? (
              <section className="src-side" aria-label={`${selConn.display_name} connection`}>
                <ConnectionPanel conn={selConn} sources={allSources} board onClose={() => setSelected(null)} />
              </section>
            ) : null}
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <EntitiesLayer data={placed?.fc ?? null} labels="names" />
      <aside className="sheet glass rm-source-sheet" aria-label="Connect a source">
        <Grab />
        <SheetHead back={{ to: '/', label: 'Overview', onClick: () => navigate('/') }} right={firstRun ? <span className="t12" style={{ paddingRight: 12 }}>Step 1 of 3</span> : undefined} />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: -6 }}>
          <h1 className="h1">{executive ? 'Sources' : 'Connect a source'}</h1>
          <span className="body15">Pick wherever you already keep suppliers, shipments or invoices. RiskPredict reads your selected data and syncs changes automatically.</span>
        </div>
        {executive && <>
          <h2>Connected sources</h2>
          {downNote}
          {sources.isPending ? <SkeletonRows n={2} h={48} /> : sources.isError ?
            <ErrorState error={sources.error} retry={()=>void sources.refetch()} /> :
            sources.data.items.length ? sources.data.items.filter(source => !wrong || wrong.has(source.connection_id)).map(source =>
              <button className="ed-file" key={source.id} onClick={() => setSelected(source.connection_id)}>
                <Icon name="spreadsheet" size={22} />
                <strong>{source.name}</strong>
                <span>{source.row_count ?? '—'} rows</span>
                <span>{wrong ? wrong.get(source.connection_id)!.join(' · ') : source.last_synced_at ? new Date(source.last_synced_at).toLocaleDateString() : source.status.replaceAll('_',' ')}</span>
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
              else if (c?.status === 'active') sub = c.source_count ? { text: 'Connected · live', tone: 'tx-live' } : { text: 'Connected · no source selected' };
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
        <section className="side above glass rm-source-detail" aria-label="Upload files">
          <UploadPanel conn={selConn} sources={sources.data?.items ?? []} />
        </section>
      ) : selConn && (
        <section className="side above glass rm-source-detail" aria-label={`${selConn.display_name} connection`}>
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

function ConnectionPanel({ conn, sources, compact = false, board = false, onClose }: { conn: Connection; sources: S['Source'][]; compact?: boolean; board?: boolean; onClose?: () => void }) {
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

  if (board) {
    const admin = canAdmin(role, portalRole);
    const tone = live ? (failing ? 'warn' : 'ok') : conn.status === 'pending' ? '' : 'warn';
    const stateText = live ? (failing ? 'Sync failed' : conn.source_count ? 'Live' : 'Connected · no source selected') : conn.status === 'pending' ? 'Waiting for sign-in' : 'Needs reconnecting';
    const logo = LOGOS[conn.provider];
    return (
      <>
        <div className="k-h">
          <span className="k-bt" style={{ width: 32, height: 32 }} aria-hidden="true">{logo ? <img src={logo} alt="" width={20} height={20} /> : <Icon name="sources" size={16} />}</span>
          <div className="k-t"><b>{conn.display_name}</b><small><i className={`k-dot ${tone === 'ok' ? 'ok' : tone === 'warn' ? 'high' : ''}`} />{stateText}</small></div>
          {onClose && <button type="button" className="k-ib" aria-label="Close panel" onClick={onClose}><Icon name="close" size={18} /></button>}
        </div>
        <div className="k-b" style={{ gap: 16 }}>
          <p className="k-small" style={{ margin: 0, fontSize: 13 }}>
            {[conn.account_label, plural(conn.source_count, google ? 'sheet' : 'table'), conn.source_count ? (google && conn.watch ? 'syncs on every edit' : 'syncs on a schedule') : null].filter(Boolean).join(' · ')}
          </p>
          {!live && conn.status !== 'pending' && (
            <div className="k-note warn" role="alert">
              <Icon name="warning" />
              <span><b>{conn.status_reason ? `${conn.status_reason.replace(/\.$/, '')}.` : 'The sign-in expired.'}</b> Reconnect to keep reading it. Until then its risks are not updating.</span>
            </div>
          )}
          {failing && live && (
            <div className="k-note warn" role="alert"><Icon name="warning" /><span><b>{failing.name} did not sync.</b> Retry it below. What was read before stays on the map.</span></div>
          )}
          {mine.length > 0 && (
            <div className="k-sec" style={{ gap: 6 }}>
              <span className="k-sech">Placing rows on the map</span>
              <div>
                <div className="k-kv"><span>Rows placed</span><b>{totalRows ? `${fmtInt(placedN)} of ${fmtInt(totalRows)}` : fmtInt(placedN)}</b></div>
                <span className="k-pbar" role="progressbar" aria-valuenow={placedN} aria-valuemin={0} aria-valuemax={totalRows || placedN || 1} aria-label="Rows placed" style={{ margin: '2px 4px 8px' }}>
                  <i style={{ width: `${totalRows ? Math.min(100, (placedN / totalRows) * 100) : placedN ? 100 : 0}%` }} />
                </span>
                {mine.map((s) => (
                  <div key={s.id} className="k-kv">
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</span>
                    {s.status === 'error' ? (
                      <button type="button" className="k-btn" style={{ height: 28 }} onClick={() => sync.mutate(s.id)}>Retry</button>
                    ) : (
                      <b>{needsConfirm(s) ? 'to review' : s.status === 'paused' ? 'paused' : plural(s.entity_count, 'entity', 'entities')}</b>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
          {mine.length > 0 && (
            <div className="k-sec" style={{ gap: 6 }}>
              <span className="k-sech">Changes picked up</span>
              <div>
                <div className="k-kv"><span>Last edit in the {google ? 'sheet' : 'tool'}</span><b>{lastChange ? ago(lastChange) : 'Not available'}</b></div>
                <div className="k-kv"><span>Last read</span><b>{lastSync ? `${fmtDate(lastSync)}, ${fmtTime(lastSync)}` : 'Not yet'}</b></div>
              </div>
            </div>
          )}
          {browsing && !google && <Browse conn={conn} onPick={(base, table) => { setBrowsing(false); addSource.mutate({ external_id: base, external_table_id: table }); }} onCancel={() => setBrowsing(false)} />}
          <div className="k-btns">
            {!live && conn.status !== 'pending' && admin && (
              <button type="button" className="k-btn pri" disabled={reconnect.isPending} onClick={() => reconnect.mutate()}>{reconnect.isPending && <span className="spin" />}Reconnect</button>
            )}
            {pending && <button type="button" className="k-btn pri" onClick={() => navigate(`/sources/${pending.id}/confirm`)}>Review what we found</button>}
            {live && !pending && editor && read.length > 0 && (
              <button type="button" className="k-btn pri" disabled={sync.isPending} onClick={() => read.forEach((s) => sync.mutate(s.id))}><Icon name="refresh" />Resync</button>
            )}
            {editor && live && (google || !browsing) && (
              <button type="button" className="k-btn" disabled={busy} onClick={() => (google ? pick.mutate() : setBrowsing(true))}>
                {busy && <span className="spin" />}
                {google ? (mine.length ? 'Add a sheet' : 'Pick a sheet') : appOf(conn.provider) === 'excel' ? 'Choose a worksheet' : appOf(conn.provider) === 'airtable' ? 'Choose a table' : 'Choose what to read'}
              </button>
            )}
          </div>
          {admin && <button type="button" className="k-btn" style={{ alignSelf: 'flex-start' }} onClick={() => setConfirmDisconnect(true)}>Disconnect…</button>}
        </div>
        {confirmDisconnect && (
          <>
            <div className="k-scrim" onClick={() => setConfirmDisconnect(false)} aria-hidden="true" />
            <div role="alertdialog" aria-modal="true" aria-labelledby="dc-t" className="k-dialog">
              <h2 id="dc-t">Disconnect {conn.display_name}?</h2>
              <p>Its {plural(mine.length, 'source')}, the entities read from them and their risks are deleted. Alerts from it stop until you connect it again.</p>
              <div className="k-btns">
                <button type="button" className="k-btn" autoFocus onClick={() => setConfirmDisconnect(false)}>Cancel</button>
                <button type="button" className="k-btn pri" disabled={disconnect.isPending} onClick={() => disconnect.mutate()}>{disconnect.isPending && <span className="spin" />}Disconnect source</button>
              </div>
            </div>
          </>
        )}
      </>
    );
  }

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
          {live ? (failing ? 'Sync failed' : conn.source_count ? 'Live' : 'Connected · no source selected') : conn.status === 'pending' ? 'Waiting' : 'Needs reconnecting'}
        </span>
      </div>
      <span className="t12" style={{ marginTop: -8 }}>
        {[conn.account_label, plural(conn.source_count, google ? 'sheet' : 'table'), conn.source_count ? (google && conn.watch ? 'syncs on every edit' : 'syncs on a schedule') : null].filter(Boolean).join(' · ')}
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
        {!live && conn.status !== 'pending' && canAdmin(role, portalRole) && (
          <button type="button" className="b pri" disabled={reconnect.isPending} onClick={() => reconnect.mutate()}>
            {reconnect.isPending && <span className="spin" />}Reconnect
          </button>
        )}
        {(addBtn || (canAdmin(role, portalRole) && !compact)) && (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            {addBtn}
            {canAdmin(role, portalRole) && !compact && (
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
