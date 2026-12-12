// The Executive brief: the same workspace as the Risk manager, read for a leader in a minute.
// One sentence says where things stand, three figures back it, then the stories that need a
// decision, where the risk comes from by kind, and what changed most recently. The globe
// behind it is the Risk manager's (lanes, chokepoints, entities, a pill per top story), so
// moving between the two views keeps the same world. Every number comes from the API; when
// there is nothing to say, it says so.
import { useEffect, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { prefetchRiskDetail, useAlerts, useDisruptions, useMapEntities, useRiskSummary, useRisks, type Risk, type S } from '../api/queries';
import { useSession } from '../app/Session';
import { Link } from '../lib/router';
import { CATEGORIES, CATEGORY_ORDER, LEVELS, ago, fmtInt, levelOf, plural, scoreText, type Level, type RiskCategory } from '../lib/format';
import { rowPlace } from '../ui/rows';
import { useMap } from '../map/MapRoot';
import { sheetPadding, useOpeningMove, type LonLat } from '../map/camera';
import { EntityMap } from '../map/EntityLayers';
import { Chokepoints, useChokepoints } from '../map/Chokepoints';
import { StoryPills, storyPills } from '../map/StoryPills';
import { LanesLayer } from '../map/LanesLayer';
import { useLanes } from '../map/lanes';
import { MapControls } from '../map/MapControls';
import { clearFocus, setHovered } from '../map/focus';
import { useGazetteer, usePlaced } from '../map/data';
import { ErrorState, SkeletonRows } from '../ui/parts';
import { CountUp } from '../live/CountUp';
import { LiveLine, useNow } from '../live/LiveDot';
import { useListMotion } from '../live/presence';
import { Grab } from '../ui/Grab';
import { RowBody, boxOf } from './Main';

const SHEET = 440;
const TOP = 5;
const CHANGES = 6;

type Alert = S['Alert'];

/** The brief's opening sentence, from the risks (one per story) as the Risks list ranks them. */
export function headline(stories: number, top: Pick<Risk, 'score'> | undefined, place: string | undefined): { lead: string; detail: string | null } {
  if (!stories || !top) return { lead: 'Nothing touches your business right now.', detail: null };
  const lead = `${fmtInt(stories)} ${stories === 1 ? 'risk touches' : 'risks touch'} your business.`;
  const lvl = levelOf(top.score);
  if (lvl === 'low') return { lead, detail: `All are low. The highest scores ${scoreText(top.score)} of 100.` };
  return { lead, detail: `The most serious is ${place ?? 'one risk'}, ${LEVELS[lvl].name.toLowerCase()} at ${scoreText(top.score)}.` };
}

/** Per kind of risk: how many stories, and the level of the highest one. Highest first. */
export function byKind(counts: Partial<Record<string, number>> | undefined, stories: readonly Pick<Risk, 'category' | 'score'>[]) {
  const max = new Map<string, number>();
  for (const r of stories) max.set(r.category, Math.max(max.get(r.category) ?? 0, r.score));
  return CATEGORY_ORDER.filter((c) => (counts?.[c] ?? 0) > 0)
    .map((c) => ({ c, n: counts?.[c] ?? 0, top: max.get(c) ?? null }))
    .sort((a, b) => (b.top ?? -1) - (a.top ?? -1) || b.n - a.n);
}

function KindRow({ c, n, top, total }: { c: RiskCategory; n: number; top: number | null; total: number }) {
  const lvl: Level = top == null ? 'low' : levelOf(top);
  const share = total ? Math.max(0.04, n / total) : 0;
  return (
    <div className="xkind">
      <span className="xkn">{CATEGORIES[c].name}</span>
      <span className="xkb" aria-hidden="true">
        <i style={{ width: `${share * 100}%`, background: `var(--${lvl}-fill)` }} />
      </span>
      <span className="xkc tnum">{fmtInt(n)}</span>
      <span className={`xkt tnum tx-${lvl}`} title="Highest score of this kind">{top == null ? '–' : scoreText(top)}</span>
    </div>
  );
}

const SEV_DOT: Record<Alert['severity'], string> = { info: 'dot-info', warning: 'dot-warn', critical: 'rdot' };

function ChangeRow({ a, now }: { a: Alert; now: number }) {
  const body = (
    <>
      <span className={`xcd ${SEV_DOT[a.severity]}`} aria-hidden="true" />
      <span className="xct">{a.title}</span>
      <span className="xcw tnum">{ago(a.created_at, now)}</span>
    </>
  );
  return a.risk_id ? (
    <Link to={`/risks/${a.risk_id}`} className="xchg">{body}</Link>
  ) : (
    <div className="xchg">{body}</div>
  );
}

export function Executive() {
  const { workspace, stream } = useSession();
  const ws = workspace.id;
  const qc = useQueryClient();
  useGazetteer();

  const summary = useRiskSummary(ws);
  // The same query as the Risks list's default, so moving between the two views is instant.
  const risks = useRisks(ws, { category: null, sort: '-score', limit: 50, entityId: null, group: 'story' });
  const alerts = useAlerts(ws);
  const entities = useMapEntities(ws);
  const disruptions = useDisruptions();

  const stories = useMemo(() => risks.data?.pages.flatMap((p) => p.items) ?? [], [risks.data]);
  const top = stories.slice(0, TOP);
  const storyCount = summary.data?.story_count ?? summary.data?.open_count ?? 0;
  const entityCount = entities.data?.features.length ?? null;
  const reached = useMemo(() => new Set(stories.flatMap((r) => [r.entity.id, ...r.story.entities.map((e) => e.id)])).size, [stories]);
  const kinds = byKind(summary.data?.stories_by_category ?? summary.data?.by_category, stories);
  const changes = useMemo(() => (alerts.data?.pages.flatMap((p) => p.items) ?? []).slice(0, CHANGES), [alerts.data]);
  const motion = useListMotion(risks.data ? top : undefined, (r) => r.id, (r) => [r.id, r.story.key]);
  const changeMotion = useListMotion(alerts.data ? changes : undefined, (a) => a.id);
  const now = useNow(changes[0]?.created_at ?? null);

  // The map: the Risk manager's world, framed with room for the brief on the left.
  const { map } = useMap();
  const placed = usePlaced(entities.data);
  const points = useMemo(() => placed?.fc.features.map((f) => f.geometry.coordinates as LonLat) ?? null, [placed]);
  const fitBox = useMemo(() => boxOf(placed?.fc), [placed]);
  // the brief's sheet is wider than the Risk manager's: frame the world beside its real width
  useOpeningMove(map, points, 'overview', () => sheetPadding('left', document.querySelector('.sheet.xv')?.getBoundingClientRect().width ?? 440));
  const lanes = useLanes(entities.data, disruptions.data);
  const chokepoints = useChokepoints();
  const placedById = useMemo(
    () => new Map((placed?.fc.features ?? []).map((f) => [f.properties._id, { at: f.geometry.coordinates as LonLat, props: f.properties }])),
    [placed],
  );
  const pills = useMemo(() => storyPills(top, chokepoints, placedById), [top, chokepoints, placedById]);
  const unlabelled = useMemo(() => new Set(pills.flatMap((p) => (p.chokepoint ? [p.chokepoint] : []))), [pills]);
  useEffect(() => () => clearFocus(), []);

  const h = headline(storyCount, stories[0], stories[0] ? rowPlace(stories[0]) : undefined);
  const lvl = stories[0] ? levelOf(stories[0].score) : 'low';

  return (
    <>
      <LanesLayer lanes={lanes} />
      <EntityMap data={placed?.fc ?? null} dimmed={null} pills={false} />
      <Chokepoints laneCounts={lanes?.counts} unlabelled={unlabelled} />
      <StoryPills pills={pills} />

      <aside className="sheet w440 glass xv" aria-label="Executive brief">
        <Grab />
        <header className="xhead">
          {summary.isPending || risks.isPending ? (
            <div className="sk" style={{ height: 64, width: '80%' }} />
          ) : summary.isError ? (
            <ErrorState error={summary.error} retry={() => void summary.refetch()} />
          ) : (
            <>
              <h1 className="xh">
                {h.lead}
                {h.detail && <span className={`xhd${lvl === 'low' ? '' : ` tx-${lvl}`}`}> {h.detail}</span>}
              </h1>
              <LiveLine status={stream} scoredAt={summary.data.last_scored_at} lead="Scores update as the feeds run." />
            </>
          )}
        </header>

        <dl className="xfigs">
          <div>
            <dt>Open risks</dt>
            <dd><CountUp value={storyCount} format={(n) => fmtInt(Math.round(n))} className="tnum" /></dd>
          </div>
          <div>
            <dt>Top score</dt>
            <dd className={stories[0] ? `tx-${lvl}` : undefined}>
              {stories[0] ? <CountUp value={stories[0].score} format={(n) => scoreText(n)} className="tnum" /> : '–'}
            </dd>
          </div>
          <div>
            <dt>Entities</dt>
            <dd className="tnum">
              {fmtInt(reached)}
              {entityCount != null && <small> of {fmtInt(entityCount)}</small>}
            </dd>
          </div>
        </dl>

        <section className="xsec" aria-labelledby="x-top">
          <h2 className="xl" id="x-top">Needs a decision</h2>
          {risks.isPending ? (
            <SkeletonRows n={3} h={64} />
          ) : risks.isError ? (
            <ErrorState error={risks.error} retry={() => void risks.refetch()} />
          ) : top.length === 0 ? (
            <p className="t13 xnone">No open risks. Every feed is checked against your {plural(entityCount ?? 0, 'entity', 'entities')} as it runs.</p>
          ) : (
            <div className="rp-rows" ref={motion.ref}>
              {top.map((r) => (
                <Link
                  key={r.id}
                  to={`/risks/${r.id}`}
                  className="rrow"
                  data-lvl={levelOf(r.score)}
                  {...motion.row(r.id)}
                  onMouseEnter={() => setHovered(r.entity.id, 'list')}
                  onMouseLeave={() => setHovered(null, 'list')}
                  onPointerEnter={() => prefetchRiskDetail(qc, ws, r.id)}
                >
                  <RowBody r={r} vt />
                </Link>
              ))}
              {storyCount > top.length && (
                <Link to="/register" className="b plain xall">See all {fmtInt(storyCount)} in Risks</Link>
              )}
            </div>
          )}
        </section>

        {kinds.length > 0 && (
          <section className="xsec" aria-labelledby="x-kind">
            <h2 className="xl" id="x-kind">Where it comes from</h2>
            <div className="xkinds">
              {kinds.map((k) => <KindRow key={k.c} c={k.c} n={k.n} top={k.top} total={storyCount} />)}
            </div>
          </section>
        )}

        <section className="xsec" aria-labelledby="x-chg">
          <h2 className="xl" id="x-chg">What changed</h2>
          {alerts.isPending ? (
            <SkeletonRows n={3} h={32} />
          ) : alerts.isError ? (
            <ErrorState error={alerts.error} retry={() => void alerts.refetch()} />
          ) : changes.length === 0 ? (
            <p className="t13 xnone">No alerts yet. New and rising risks are listed here as they happen.</p>
          ) : (
            <div className="xchgs rp-rows" ref={changeMotion.ref}>
              {changes.map((a) => (
                <div key={a.id} {...changeMotion.row(a.id)}>
                  <ChangeRow a={a} now={now} />
                </div>
              ))}
            </div>
          )}
        </section>
      </aside>

      <MapControls fit={fitBox} fitLabel="Fit all your entities" sheet={SHEET} />
    </>
  );
}
