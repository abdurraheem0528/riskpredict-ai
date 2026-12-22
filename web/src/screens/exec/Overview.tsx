import { useState } from 'react';
import { type Entity, type Risk, useRisk, useRisks } from '../../api/queries';
import { useSession, isReadOnlyRole } from '../../app/Session';
import { CATEGORIES, levelOf, plural, scoreText } from '../../lib/format';
import { Link, useLocation } from '../../lib/router';
import { useGazetteer } from '../../map/data';
import { ErrorState } from '../../ui/parts';
import { rowPlace } from '../../ui/rows';
import { money, reachWords, spendOf } from './model';
import { Glyph } from './Frame';
import { Globe } from './Globe';
import { Chev, SEV, SevGlyph } from './parts';
import { Overview as OverviewPage } from './OverviewPage';
import { Focus } from './Focus';
import { askedLevel, dropAsked, mapAsked } from '../asked';

/** The Overview, or, when the address asks for places, the globe turned to them. */
export function Overview() {
  const { query } = useLocation();
  return mapAsked(query) || query.get('gate') ? <Focus /> : <OverviewPage />;
}


// Use the actual entity-level risks for the call order. A grouped story's
// score belongs to its leading entity and must not be copied to every supplier.
export function exposure(entities: Entity[], risks: Risk[]) {
  const suppliers = new Map(entities.filter(e => e.kind === 'supplier').map(e => [e.id,e]));
  const gate = risks.find(r => r.where?.match_type === 'chokepoint' && suppliers.has(r.entity.id))?.where;
  const ranked = new Map<string, { supplier: Entity; risk: Risk; spend: number | null; currency: string | null }>();
  for (const risk of risks) {
    if (gate && (risk.where?.match_type !== 'chokepoint' || risk.where.match_value !== gate.match_value)) continue;
    const supplier = suppliers.get(risk.entity.id);
    if (!supplier || (ranked.get(supplier.id)?.risk.score ?? -1) >= risk.score) continue;
    ranked.set(supplier.id, { supplier, risk, spend: spendOf(supplier.exposure.annual_spend), currency: supplier.exposure.spend_currency ?? null });
  }
  const rows = [...ranked.values()].sort((a,b) => b.risk.score-a.risk.score || a.supplier.name.localeCompare(b.supplier.name));
  const currency = rows[0]?.currency;
  const total = currency && rows.every(r => r.currency === currency && r.spend != null)
    ? money(rows.reduce((n,r) => n + (r.spend ?? 0),0),currency) : null;
  return { gate, rows, total };
}

export function SetUp({ pending }: { pending?: string }) {
  const { role, portalRole } = useSession();
  return <main>
    <div className="ed-title"><h1>Overview</h1></div>
    <section className="ed-hero">
      <Globe />
      <div><h2>{isReadOnlyRole(role, portalRole) ? 'No suppliers yet' : 'Map your first supplier'}</h2>
        {isReadOnlyRole(role, portalRole)
          ? <p>{role === 'owner'
            ? 'This workspace is read-only. To add data, open the workspace menu and choose New workspace.'
            : 'Ask a workspace editor to connect a supplier list.'}</p>
          : <><p>Start with a supplier list or an invoice.</p>
            <ol className="ed-steps">
              <li><b>Connect a source</b><span>Google Sheets, QuickBooks, Excel or a file upload.</span></li>
              <li><b>Check how we read it</b><span>It takes about two minutes.</span></li>
              <li><b>See your risks</b><span>They appear as soon as something matches.</span></li>
            </ol>
            <Link className="ed-action" to={pending ? '/sources/'+pending+'/confirm' : '/connect'}>
              {pending ? 'Review columns' : 'Connect a source'}<Glyph name="arrow" />
            </Link></>}
      </div>
    </section>
  </main>;
}

function History({ id }: { id: string }) {
  const { workspace } = useSession();
  const { data } = useRisk(workspace.id,id);
  const samples = data?.history.slice(-20) ?? [];
  if (samples.length < 2) return <span title="No score history">—</span>;
  const points = samples.map((p,i) => (i*100/(samples.length-1)) + ',' + (32-p.score*.3)).join(' ');
  return <svg viewBox="0 0 100 34" role="img" aria-label={'Score from '+scoreText(samples[0].score)+' to '+scoreText(samples[samples.length-1].score)}>
    <polyline fill="none" stroke="currentColor" strokeWidth="2" points={points} />
  </svg>;
}

export function Register() {
  const { workspace } = useSession();
  const { query } = useLocation();
  useGazetteer();
  const [term, setTerm] = useState('');
  const [sort,setSort] = useState<'-score'|'-last_seen_at'>('-score');
  const [category,setCategory] = useState(query.get('category') ?? '');
  const [limit,setLimit] = useState(10);
  const entityId = query.get('entity');
  const risks = useRisks(workspace.id, { sort, category: category || null, entityId, group: entityId ? null : 'story', limit: 50 });
  const only = askedLevel(query);
  const waiting = risks.isPending || risks.isPlaceholderData;
  const rows = (waiting ? [] : risks.data?.pages.flatMap(p=>p.items) ?? []).filter(r =>
    (!only || levelOf(r.score) === only) &&
    [rowPlace(r),r.title,r.entity.name,reachWords(r),...r.story.entities.map(e=>e.name)].join(' ').toLowerCase().includes(term.trim().toLowerCase()));
  const shown = rows.slice(0, limit);
  return <div className="hxp page rpage">
    <div className="phead"><h1>Risks</h1>
      <p role="status">{waiting ? 'Loading risks…' : risks.isLoadingError ? 'Risks unavailable.' : `${plural(rows.length, only ? `${SEV[only].word.toLowerCase()} risk` : 'open risk')}${risks.hasNextPage ? ' loaded' : ''}, highest first.`}</p>
      {entityId && <Link className="btn lk" to="/register">All suppliers</Link>}
      {only && <button type="button" className="btn lk" onClick={() => dropAsked('level')}>All levels</button>}
    </div>
    <div className="filters">
      <label className="hsrch"><span className="vh">Search risks</span>
        <input type="search" placeholder="Search risks or suppliers" value={term} onChange={e=>setTerm(e.target.value)} /></label>
      <label><span className="vh">Kind of risk</span><select className="pop" value={category} onChange={e=>setCategory(e.target.value)}>
        <option value="">All kinds of risk</option>{Object.entries(CATEGORIES).map(([id,c])=><option key={id} value={id}>{c.name}</option>)}
      </select></label>
      <label><span className="vh">Sort risks</span><select className="pop" value={sort} onChange={e=>setSort(e.target.value === '-score' ? '-score' : '-last_seen_at')}>
        <option value="-score">Highest first</option><option value="-last_seen_at">Newest first</option>
      </select></label>
    </div>
    {risks.isError && <ErrorState error={risks.error} retry={()=>void (risks.isFetchNextPageError ? risks.fetchNextPage() : risks.refetch())} />}
    {waiting && <div className="grp pad hsk" aria-busy="true"><i /><i /><i /><i /></div>}
    {risks.isSuccess && !waiting && !rows.length && <div className="grp pad"><p className="hcap" role="status">
      {risks.hasNextPage ? 'No matches in the risks loaded so far.' : term.trim() || category ? 'No matching risks.' : 'No open risks.'}
      {(term.trim() || category) && <> <button type="button" className="lnk" onClick={() => { setTerm(''); setCategory(''); setLimit(10); }}>Clear filters</button></>}
    </p></div>}
    {!waiting && rows.length > 0 && <ol className="grp list rlist">
      <li className="rhead" aria-hidden="true"><span /><span>Risk</span><span>Last 20 scores</span><span>Score</span><span /></li>
      {shown.map((r, k) => { const l = levelOf(r.score); return <li key={r.id}><Link className="row" to={'/risks/'+r.id}>
        <span className="rk num">{k + 1}</span>
        <SevGlyph level={l} />
        <span className="rt"><b>{rowPlace(r)}</b><small>{reachWords(r)}, {CATEGORIES[r.category].name.toLowerCase()}</small></span>
        <span className="spark"><History id={r.id}/></span>
        <span className="rs"><b className="num">{scoreText(r.score)}</b><small>{SEV[l].word}</small></span><Chev />
      </Link></li>; })}
      {!risks.isFetchNextPageError && (rows.length>limit || risks.hasNextPage) && <li><button type="button" className="row hmore" disabled={risks.isFetching} onClick={()=>{
        if (limit >= rows.length && risks.hasNextPage) void risks.fetchNextPage();
        setLimit(limit+10);
      }}><span className="rt"><b>Show more risks</b></span><Chev /></button></li>}
    </ol>}
  </div>;
}
