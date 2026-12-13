// The Risks list (System-Nav, phone), as redesigned
// for plain reading: each row is one story, listed once by place ("Shipping through Bab
// el-Mandeb"), with the real headline of its strongest report, what it reaches, and its score
// on the 0–100 scale. The map marks each story on screen at the place the trouble is.
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { FeatureCollection, Point } from 'geojson';
import { prefetchRiskDetail, useDisruptions, useMapEntities, useMapEvents, useRiskSummary, useRisks, useFeedHealth, type Risk, type RiskSort } from '../api/queries';
import { useQueryClient } from '@tanstack/react-query';
import { useSession } from '../app/Session';
import { useDismiss, useWorkspaceState } from '../app/TopBar';
import { Link, navigate, useLocation } from '../lib/router';
import { CATEGORIES, CATEGORY_ORDER, fmtInt, levelOf, plural, scoreText, type RiskCategory } from '../lib/format';
import { rowHeadline, rowPlace, rowReason } from '../ui/rows';
import { reachLine } from '../lib/story';
import { useMap } from '../map/MapRoot';
import { fitTo, moveTo, sheetPadding, useOpeningMove, type LonLat } from '../map/camera';
import { EntityMap } from '../map/EntityLayers';
import { Chokepoints, useChokepoints } from '../map/Chokepoints';
import { StoryPills, storyPills } from '../map/StoryPills';
import { LanesLayer } from '../map/LanesLayer';
import { useLanes } from '../map/lanes';
import { MapControls } from '../map/MapControls';
import { Legend } from '../map/Legend';
import { clearFocus, setHovered, setSelected, useFocus } from '../map/focus';
import { useGazetteer, usePlaced } from '../map/data';
import { Icon } from '../ui/Icon';
import { ErrorState, FeedStatus, SkeletonRows } from '../ui/parts';
import { ScoreScale } from '../ui/ScoreScale';
import { CountUp } from '../live/CountUp';
import { LiveLine } from '../live/LiveDot';
import { useListMotion } from '../live/presence';
import { FeedDots } from '../live/FeedDots';
import { Grab } from '../ui/Grab';

const LEGEND: Partial<Record<RiskCategory, string>> = {
  geopolitical: 'Conflict and tension near your entities and routes',
  logistics: 'Choke points and ports on your routes',
  natural_hazard: 'Storms, floods and quakes near your entities',
  sanctions: 'Entities that match a sanctions list',
  financial: 'Currency and financial stress where you pay or sell',
  cyber: 'Your software, checked against known exploited flaws',
};

/** One story: the place, the lead headline (two lines at most), what it reaches; the score and its mini scale. */
export function RowBody({ r, vt }: { r: Risk; vt?: boolean }) {
  return (
    <>
      <span className="rt">
        <span className="rp" data-vt-title={vt ? r.id : undefined}>{rowPlace(r)}</span>
        <span className="rh">{rowHeadline(r)}</span>
        <span className="rr">{reachLine(r)}</span>
        {rowReason(r) && <span className="rwhy" title={r.reason ?? undefined}>{rowReason(r)}</span>}
      </span>
      <span className="rs">
        <CountUp value={r.score} format={(n) => scoreText(n)} className="tnum" style={{ fontSize: 17, lineHeight: '20px', fontWeight: 600 }} />
        <ScoreScale score={r.score} size="mini" />
      </span>
    </>
  );
}

/** The sort control: "Highest first" and a chevron, opening the two choices. */
function SortMenu({ sort, setSort }: { sort: RiskSort; setSort: (s: RiskSort) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  const label = (s: RiskSort) => (s === '-score' ? 'Highest first' : 'Newest first');
  return (
    <div ref={ref} style={{ position: 'relative', marginRight: -10 }}>
      <button type="button" className="b plain" style={{ height: 44, padding: '0 10px', fontSize: 13, gap: 4 }} aria-haspopup="true" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {label(sort)}
        <Icon name="expand" size={16} stroke={2} />
      </button>
      {open && (
        <div className="menu r" role="menu" aria-label="Sort" style={{ top: 46, width: 200 }}>
          {(['-score', '-last_seen_at'] as RiskSort[]).map((s) => (
            <button key={s} type="button" role="menuitemradio" aria-checked={sort === s} className={`mi${sort === s ? ' on' : ''}`} onClick={() => { setSort(s); setOpen(false); }}>
              {label(s)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function Main() {
  const { workspace, stream } = useSession();
  const ws = workspace.id;
  const { query } = useLocation();
  const entityFilter = query.get('entity');
  // /risks?category=… (the assistant's "N more in categories you don't follow") opens filtered.
  const [category, setCategory] = useState<RiskCategory | null>(() => {
    const c = query.get('category');
    return c && c in CATEGORIES ? (c as RiskCategory) : null;
  });
  const [sort, setSort] = useState<RiskSort>('-score');
  useGazetteer(); // country names in the place phrases

  const summary = useRiskSummary(ws);
  // One row per story (a category at a place): a report that reaches ten suppliers is one row.
  const risks = useRisks(ws, { category, sort, limit: 50, entityId: entityFilter, group: entityFilter ? null : 'story' });
  const entities = useMapEntities(ws);
  const health = useFeedHealth();
  const { broken } = useWorkspaceState();

  const items = useMemo(() => risks.data?.pages.flatMap((p) => p.items) ?? [], [risks.data]);
  // After a live update: rows slide to their new place, enter, leave, and the changed one flashes.
  // A row under the pointer loads its risk, so the place can morph into the risk page's title.
  const qc = useQueryClient();
  const motion = useListMotion(risks.data ? items : undefined, (r) => r.id, (r) => [r.id, r.story.key]);

  const placedEntities = usePlaced(entities.data);
  // Feed signals that matched nothing of yours: quiet grey dots that fade with age.
  const events = useMapEvents();
  const placedEvents = usePlaced(events.data);

  // The one entity the list is filtered to: its name, and its point on the map.
  const focusFeature = entityFilter ? (entities.data?.features.find((f) => f.id === entityFilter) ?? null) : null;
  const focusName = focusFeature?.properties.name ?? (entityFilter ? items.find((r) => r.entity.id === entityFilter)?.entity.name : null) ?? null;
  const focusPoint = useMemo(
    () => (entityFilter ? ((placedEntities?.fc.features.find((f) => f.properties._id === entityFilter)?.geometry.coordinates as LonLat | undefined) ?? null) : null),
    [entityFilter, placedEntities],
  );

  // Dimming: with a category chosen, the entities its stories reach stay bright; on the list
  // for one entity, only that entity does.
  const dimmed = useMemo<Set<string> | null>(() => {
    if (entityFilter) return focusPoint ? new Set([entityFilter]) : null;
    if (!category || !risks.data) return null;
    return new Set(items.flatMap((r) => [r.entity.id, ...r.story.entities.map((e) => e.id)]));
  }, [entityFilter, focusPoint, category, risks.data, items]);

  // The camera: the opening move (globe: the densest group), or the one entity the list is
  // filtered to.
  const { map } = useMap();
  const points = useMemo(() => placedEntities?.fc.features.map((f) => f.geometry.coordinates as LonLat) ?? null, [placedEntities]);
  const fitBox = useMemo(() => boxOf(placedEntities?.fc), [placedEntities]);
  useOpeningMove(entityFilter ? null : map, points, 'overview');
  useEffect(() => {
    if (!map || !entityFilter || !placedEntities) return;
    // An entity with no place on the map keeps the whole business in view.
    if (focusPoint) moveTo(map, { center: focusPoint, zoom: Math.max(map.getZoom(), 3.2), padding: sheetPadding('left', 344) });
    else if (fitBox) fitTo(map, fitBox, sheetPadding('left', 344));
  }, [map, entityFilter, focusPoint, fitBox, placedEntities]);

  // Linked hover and selection: a row, its story's pill, and its entity's dot and lanes.
  const focus = useFocus();
  // Sea lanes of the declared routes, and how many pass each chokepoint.
  const disruptions = useDisruptions();
  const lanes = useLanes(entities.data, disruptions.data);
  // The entity the list is filtered to is the one selected on the map.
  useEffect(() => {
    setSelected(entityFilter ?? null);
  }, [entityFilter]);
  useEffect(() => () => clearFocus(), []);

  // A pill per story on screen (the list's first five, and a hovered
  // or selected one further down), at the chokepoint or at the reached entity.
  const chokepoints = useChokepoints();
  const placedById = useMemo(
    () => new Map((placedEntities?.fc.features ?? []).map((f) => [f.properties._id, { at: f.geometry.coordinates as LonLat, props: f.properties }])),
    [placedEntities],
  );
  const reaches = (r: Risk, id: string | null) => !!id && (r.entity.id === id || r.story.entities.some((e) => e.id === id));
  const pilled = useMemo(() => {
    const top = items.slice(0, 5);
    const more = items.filter((r) => !top.includes(r) && (reaches(r, focus.hovered) || reaches(r, focus.selected))).slice(0, 2);
    return storyPills([...top, ...more], chokepoints, placedById);
  }, [items, chokepoints, placedById, focus.hovered, focus.selected]);
  const unlabelled = useMemo(() => new Set(pilled.flatMap((p) => (p.chokepoint ? [p.chokepoint] : []))), [pilled]);

  const rowHover = (entityId: string) => ({
    onMouseEnter: () => setHovered(entityId, 'list'),
    onMouseLeave: () => setHovered(null, 'list'),
    onFocus: () => setHovered(entityId, 'list'),
    onBlur: () => setHovered(null, 'list'),
  });
  const hl = (r: Risk) => (focus.source === 'map' && reaches(r, focus.hovered) ? ' hl' : '');

  // A dot or pill picked on the map: the list for that entity.
  const pickEntity = (entityId: string) => navigate(`/register?entity=${entityId}`);

  const byCategory = summary.data?.stories_by_category ?? summary.data?.by_category;
  const chips = CATEGORY_ORDER.filter((c) => (byCategory?.[c] ?? 0) > 0);
  // A story is one category at one place, however many entities it reaches; the headline counts them.
  const open = summary.data?.story_count ?? summary.data?.open_count ?? 0;
  const noRisks = summary.isSuccess && open === 0;

  let header: ReactNode;
  if (summary.isPending) header = <div className="sk" style={{ height: 52, width: 220 }} />;
  else if (summary.isError) header = <ErrorState error={summary.error} retry={() => void summary.refetch()} />;
  else
    header = (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <h1 className="h1">Risks</h1>
          {!entityFilter && <SortMenu sort={sort} setSort={setSort} />}
        </div>
        <LiveLine status={stream} scoredAt={summary.data.last_scored_at} lead={open ? `${fmtInt(open)} ${open === 1 ? 'touches' : 'touch'} your business.` : 'Nothing touches your business yet.'} />
      </div>
    );

  return (
    <>
      <FeedDots data={placedEvents?.fc ?? null} />
      <LanesLayer lanes={lanes} selected={focus.selected} />
      <EntityMap data={placedEntities?.fc ?? null} dimmed={dimmed} pills={false} onPick={pickEntity} />
      <Chokepoints laneCounts={lanes?.counts} unlabelled={unlabelled} />
      <StoryPills pills={pilled} onPick={pickEntity} />

      <aside className="sheet w344 glass" aria-label="Risks">
        <Grab />
        <div className="sec" style={{ paddingTop: 18, paddingBottom: chips.length && !entityFilter ? 6 : 14 }}>
          {header}
          {!entityFilter && chips.length > 0 && (
            <div className="chiprow" role="group" aria-label="Category" style={{ marginTop: 10 }}>
              <button type="button" className={`chip${category === null ? ' on' : ''}`} aria-pressed={category === null} onClick={() => setCategory(null)}>
                All<small>{fmtInt(open)}</small>
              </button>
              {chips.map((c) => (
                <button key={c} type="button" className={`chip${category === c ? ' on' : ''}`} aria-pressed={category === c} title={LEGEND[c]} onClick={() => setCategory(c)}>
                  {CATEGORIES[c].name}
                  <small>{fmtInt(byCategory?.[c] ?? 0)}</small>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="sec" style={{ paddingTop: 8, paddingBottom: 8 }}>
          {entityFilter && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 }}>
              <span className="lbl" style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={focusName ?? undefined}>
                {focusName ?? 'One entity'}
              </span>
              <Link to="/register" className="b plain" style={{ height: 44, padding: '0 10px', fontSize: 13 }}>Show all</Link>
            </div>
          )}
          {risks.isPending ? (
            <SkeletonRows n={3} h={72} />
          ) : risks.isError ? (
            <ErrorState error={risks.error} retry={() => void risks.refetch()} />
          ) : items.length === 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 0' }}>
              <span className="h3" style={{ fontSize: 15 }}>{noRisks ? 'No risks touch you yet' : 'Nothing in this category'}</span>
              <span className="t13">
                {noRisks
                  ? `Every feed is checked against your ${plural(entities.data?.features.length ?? 0, 'entity', 'entities')}. A risk appears here the moment one matches.`
                  : 'Pick another category, or All.'}
              </span>
            </div>
          ) : (
            <div role="group" aria-label="Risks in this category" className="rp-rows" ref={motion.ref}>
              {items.map((r) => (
                <Link key={r.id} to={`/risks/${r.id}`} className={`rrow${hl(r)}`} {...rowHover(r.entity.id)} {...motion.row(r.id)} data-lvl={levelOf(r.score)} onPointerEnter={() => prefetchRiskDetail(qc, ws, r.id)} onFocusCapture={() => prefetchRiskDetail(qc, ws, r.id)}>
                  <RowBody r={r} vt />
                </Link>
              ))}
              {/* rows that just left the list, fading out where they were */}
              {motion.ghosts.map((g) => (
                <div key={`gone:${g.key}`} className="rrow rp-leave" style={g.style} aria-hidden="true" inert>
                  <RowBody r={g.item} />
                </div>
              ))}
              {risks.hasNextPage && (
                <button type="button" className="b sec2" style={{ width: '100%', marginTop: 8 }} onClick={() => void risks.fetchNextPage()} disabled={risks.isFetchingNextPage}>
                  {risks.isFetchingNextPage && <span className="spin" />}Show more
                </button>
              )}
            </div>
          )}
        </div>

      </aside>

      <MapControls fit={fitBox} fitLabel="Fit all your entities" />

      <Legend sheet={344}>
        {broken.length ? (
          <>
            <span className="k" style={{ color: 'var(--ink)' }}><span className="rdot" />{broken[0]} stopped syncing</span>
            <Link to="/connect" className="b plain" style={{ height: 44, margin: '0 -10px 0 -6px', padding: '0 12px', fontSize: 13 }}>Fix</Link>
          </>
        ) : (
          <FeedStatus health={health.data} pending={health.isPending} failed={health.isError} />
        )}
      </Legend>
    </>
  );
}

export function boxOf(fc: FeatureCollection<Point> | undefined | null): [[number, number], [number, number]] | null {
  if (!fc || !fc.features.length) return null;
  let w = 180, s = 90, e = -180, n = -90;
  for (const f of fc.features) {
    const [x, y] = f.geometry.coordinates;
    w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y);
  }
  return [[w, s], [e, n]];
}
