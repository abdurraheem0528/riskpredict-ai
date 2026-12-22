// The Executive view's answer to an address that asks for places (screens/asked.ts): the globe turned to them and
// what is there, in a list. The Overview is one click away.
import { useMapEntities, useRisks } from '../../api/queries';
import { useSession } from '../../app/Session';
import { levelOf, plural, scoreText } from '../../lib/format';
import { Link, useLocation } from '../../lib/router';
import { useChokepoints } from '../../map/Chokepoints';
import { useGazetteer } from '../../map/data';
import { countryPoint, portPoint } from '../../map/geo';
import { ErrorState } from '../../ui/parts';
import { askedOnMap } from '../asked';
import { Globe } from './Globe';
import { Chev, SEV, SevGlyph } from './parts';

export function Focus() {
  const { workspace } = useSession();
  const { query } = useLocation();
  useGazetteer();
  const places = useMapEntities(workspace.id);
  const risks = useRisks(workspace.id, { sort: '-score', category: null, entityId: null, group: 'story', limit: 50 });
  const gate = useChokepoints().find((c) => c.id === query.get('gate'));
  const asked = askedOnMap(query, places.data?.features);
  const there = gate
    ? (risks.data?.pages.flatMap((p) => p.items) ?? []).filter((r) => r.where?.match_type === 'chokepoint' && r.where.match_value === gate.id)
    : [];
  const ids = new Set(gate ? there.flatMap((r) => [r.entity.id, ...r.story.entities.map((e) => e.id)]) : asked?.focus.entity_ids);
  const rows = (places.data?.features ?? []).filter((f) => ids.has(String(f.id)));
  const at = rows[0]?.geometry?.type === 'Point' ? rows[0].geometry.coordinates : null;
  const port = query.get('port');
  const country = query.get('country');
  const point = gate ? null : at ?? (port ? portPoint(port) : country ? countryPoint(country) : null);
  const waiting = places.isPending || (!!gate && risks.isPending);
  const error = places.error ?? (gate ? risks.error : null);

  return <div className="hxp page rpage">
    <div className="phead"><h1>{gate?.name ?? asked?.label ?? 'Overview'}</h1>
      <p role="status">{waiting ? 'Loading…' : rows.length ? `${plural(rows.length, gate ? 'place affected' : 'place')} on the globe.` : 'No open risks or places to show here.'}</p>
      <Link className="btn lk" to="/executive">Back to Overview</Link>
    </div>
    {error && <ErrorState error={error} retry={() => { void places.refetch(); void risks.refetch(); }} />}
    <div className="grp pad exf-globe"><Globe gate={gate?.id} point={point} /></div>
    {rows.length > 0 && <ol className="grp list rlist exf-list">
      {rows.map((f) => { const p = f.properties; const score = p.max_score; return <li key={String(f.id)}><Link className="row" to={`/register?entity=${f.id}`}>
        {score == null ? <span /> : <SevGlyph level={levelOf(score)} />}
        <span className="rt"><b>{p.name}</b><small>{p.open_risk_count ? plural(p.open_risk_count, 'open risk') : 'No open risks'}</small></span>
        <span className="rs">{score != null && <><b className="num">{scoreText(score)}</b><small>{SEV[levelOf(score)].word}</small></>}</span><Chev />
      </Link></li>; })}
    </ol>}
  </div>;
}
