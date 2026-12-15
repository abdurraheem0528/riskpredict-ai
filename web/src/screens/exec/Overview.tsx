import { useState } from 'react';
import { type Entity, type Risk, useEntities, useRisk, useRisks } from '../../api/queries';
import { useSession, isReadOnlyRole } from '../../app/Session';
import { CATEGORIES, fmtInt, levelOf, plural, scoreText } from '../../lib/format';
import { Link, useLocation } from '../../lib/router';
import { useGazetteer } from '../../map/data';
import { Icon } from '../../ui/Icon';
import { ErrorState, SkeletonRows } from '../../ui/parts';
import { rowPlace } from '../../ui/rows';
import { levelWord, money, reachWords, spendOf } from './model';
import { Glyph } from './Frame';
import { Globe } from './Globe';

function Badge({ score }: { score: number }) {
  const severe = score >= 60;
  return <span className={'ed-level ed-' + levelOf(score)}><Glyph name={severe ? 'risks' : 'circle'} />{levelWord(score)}</span>;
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
            <Link className="ed-action" to={pending ? '/sources/'+pending+'/confirm' : '/connect'}>
              {pending ? 'Review columns' : 'Connect a source'}<Glyph name="arrow" />
            </Link></>}
      </div>
    </section>
  </main>;
}

export function Overview() {
  const { workspace, role, portalRole } = useSession();
  const risks = useRisks(workspace.id, { sort: '-score', limit: 50 });
  const entities = useEntities(workspace.id);
  const readOnly = isReadOnlyRole(role,portalRole);
  if (risks.isPending || entities.isPending) return <SkeletonRows n={5} h={80} />;
  if (risks.isLoadingError || entities.isError) return <ErrorState error={risks.error ?? entities.error} retry={() => { void risks.refetch(); void entities.refetch(); }} />;
  const items = risks.data?.pages.flatMap(p => p.items) ?? [];
  const { gate, rows, total } = exposure(entities.data.items,items);
  const scope = gate ? gate.label : 'Open risks';
  const count = plural(rows.length,'supplier');
  return <main>
    <div className="ed-title">
      <div><h1>Overview</h1><p>Supplier exposure · {scope}{risks.hasNextPage && ` · First ${items.length} risks`}</p></div>
      <span className="ed-badge"><Glyph name={readOnly ? 'lock' : 'key'} />{readOnly ? 'Read only' : role}</span>
    </div>
    <section className="ed-hero" aria-label="Supplier exposure">
      <Globe gate={gate?.match_value} />
      <div>
        <span>{total ? count + (gate ? ' on this route' : ' exposed') : 'Suppliers exposed'}</span>
        <strong>{total ?? fmtInt(rows.length)}</strong>
        <p>{total ? 'Annual spend with these suppliers' : rows.length ? 'See available spend by supplier below' : 'No supplier matches in the loaded risks'}</p>
        {gate && !readOnly ? <Link className="ed-action" to={'/scenarios?gate='+encodeURIComponent(gate.match_value)}>Test a closure <Glyph name="arrow" /></Link>
          : <Link className="ed-action" to="/register">View risks <Glyph name="arrow" /></Link>}
      </div>
    </section>
    <div className="ed-title ed-sub"><h2>Who to call first</h2><span>Annual spend</span></div>
    {rows.map(({supplier,risk,spend,currency}) => <Link key={supplier.id} className="ed-contact" to={'/risks/'+risk.id}>
      <span><strong>{supplier.name}</strong><small>{supplier.place || supplier.city || risk.place || rowPlace(risk)}</small></span>
      <Badge score={risk.score} />
      <b>{spend != null && currency ? money(spend,currency) : '—'}</b><Glyph name="arrow" />
    </Link>)}
    {!rows.length && <p className="ed-note">Suppliers appear here when an open risk matches them. <Link to="/connect">Check sources</Link></p>}
    {risks.isFetchNextPageError && <ErrorState title="Could not load more risks" error={risks.error} retry={() => void risks.fetchNextPage()} />}
    {risks.hasNextPage && !risks.isFetchNextPageError && <div className="ed-note">Showing matches from the first {items.length} risks. <button disabled={risks.isFetching} onClick={() => void risks.fetchNextPage()}>Load more risks</button></div>}
    {risks.isFetchNextPageError && <p role="alert">Couldn’t load more risks. Try again.</p>}
    <p className="ed-note">Sorted by highest open score. <Link to="/executive?panel=brief">Open Executive brief</Link></p>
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
  const waiting = risks.isPending || risks.isPlaceholderData;
  const rows = (waiting ? [] : risks.data?.pages.flatMap(p=>p.items) ?? []).filter(r =>
    [rowPlace(r),r.title,r.entity.name,reachWords(r),...r.story.entities.map(e=>e.name)].join(' ').toLowerCase().includes(term.trim().toLowerCase()));
  return <main>
    <div className="ed-title"><div><h1>Risks</h1><p>{workspace.name} · {waiting ? 'Loading risks…' : risks.isLoadingError ? 'Risks unavailable' : plural(rows.length,'risk') + (risks.hasNextPage ? ' loaded' : '')}</p></div>
      {entityId && <Link to="/register">All suppliers</Link>}
    </div>
    <div className="ed-filters">
      <input className="inp" type="search" aria-label="Search risks" placeholder="Search risks or suppliers" value={term} onChange={e=>setTerm(e.target.value)} />
      <select className="sel" aria-label="Category" value={category} onChange={e=>setCategory(e.target.value)}>
        <option value="">All categories</option>{Object.entries(CATEGORIES).map(([id,c])=><option key={id} value={id}>{c.name}</option>)}
      </select>
      <select className="sel" aria-label="Sort risks" value={sort} onChange={e=>setSort(e.target.value === '-score' ? '-score' : '-last_seen_at')}>
        <option value="-score">Highest first</option><option value="-last_seen_at">Newest first</option>
      </select>
    </div>
    <div className="ed-row ed-label"><span>Risk</span><span>Score</span><span>Trend</span><span>Status</span></div>
    {waiting && <SkeletonRows n={5} h={70} />}
    {risks.isError && <ErrorState error={risks.error} retry={()=>void (risks.isFetchNextPageError ? risks.fetchNextPage() : risks.refetch())} />}
    {risks.isSuccess && !waiting && !rows.length && <p className="ed-note" role="status">
      {risks.hasNextPage ? 'No matches in the risks loaded so far.' : term.trim() || category ? 'No matching risks.' : 'No open risks.'}
      {(term.trim() || category) && <> <button onClick={() => { setTerm(''); setCategory(''); setLimit(10); }}>Clear filters</button></>}
    </p>}
    {rows.slice(0,limit).map(r=><Link className="ed-row" key={r.id} to={'/risks/'+r.id}>
      <span><Icon name={CATEGORIES[r.category].icon} size={26}/><span><strong>{rowPlace(r)}</strong><small>{reachWords(r)} · {CATEGORIES[r.category].name}</small></span></span>
      <b>{scoreText(r.score)}</b><span className={'ed-'+levelOf(r.score)}><History id={r.id}/></span><Badge score={r.score}/><Glyph name="arrow" />
    </Link>)}
    {!waiting && !risks.isFetchNextPageError && (rows.length>limit || risks.hasNextPage) && <button className="ed-more" disabled={risks.isFetching} onClick={()=>{
      if (limit >= rows.length && risks.hasNextPage) void risks.fetchNextPage();
      setLimit(limit+10);
    }}>Load more risks</button>}
  </main>;
}
