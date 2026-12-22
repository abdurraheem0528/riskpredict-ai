import { useEffect, useMemo, useState } from 'react';
import type { FeatureCollection, Point } from 'geojson';
import { useDisruptions, useEntities, useMapEntities, useMapEvents, useRiskSummary, useRisks, useFeedHealth, type Risk, type RiskSort } from '../api/queries';
import { useQueryClient } from '@tanstack/react-query';
import { usePanelEscape } from '../app/usePanelEscape';
import { useSession } from '../app/Session';
import { RisksUnavailable } from '../app/RiskManagerStates';
import { useDismiss, useWorkspaceState } from '../app/TopBar';
import { Link, navigate, useLocation } from '../lib/router';
import { CATEGORIES, CATEGORY_ORDER, LEVELS, fmtInt, levelOf, type Level, type RiskCategory } from '../lib/format';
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
import { FeedStatus } from '../ui/parts';
import { useNow } from '../live/LiveDot';
import { useListMotion } from '../live/presence';
import { FeedDots } from '../live/FeedDots';
import { Grab } from '../ui/Grab';
import { RiskFeedContent, RiskFeedRow, riskSpendByEntity } from './RiskFeed';
import {
  BulkBar, CategoryMenu, DEFAULT_STATUSES, FiltersMenu, LEVEL_ORDER, ListSkeleton, NoMatches, SortMenu, filterCount, sortName, type ListStatus,
} from './RiskListTools';
import { riskStatement } from './exec/model';
import { countryName } from '../map/geo';
import './rm-risks-phone.css';
import { askedLevel, dropAsked } from './asked';

export function Main() {
  const { workspace, user } = useSession();
  const ws = workspace.id;
  const { query } = useLocation();
  const entityFilter = query.get('entity');
  // /risks?category=… (the assistant's "N more in categories you don't follow") opens filtered.
  const categoryParam = query.get('category');
  const category = categoryParam && Object.hasOwn(CATEGORIES, categoryParam) ? categoryParam as RiskCategory : null;
  const [menu, setMenu] = useState<null | 'cat' | 'sort' | 'filters'>(null);
  const menuRef = useDismiss(!!menu, () => setMenu(null));
  const qc = useQueryClient();
  const filterKey = useMemo(() => ['register-filters', user.id, ws], [ws, user.id]);
  const [saved] = useState(() => qc.getQueryData<{
    q: string; sort: RiskSort; levels: Level[]; statuses: ListStatus[];
  }>(filterKey));
  const [sort, setSort] = useState<RiskSort>(saved?.sort ?? '-score');
  const [q, setQ] = useState(saved?.q ?? '');
  // Filters: severity narrows the rows loaded; status asks the server for other kinds.
  const [chosenLevels, chooseLevels] = useState<ReadonlySet<Level>>(new Set(saved?.levels));
  // ?level=… (the Agent's "highlight critical risks") shows that level over the saved choice, until one is chosen here.
  const asked = askedLevel(query);
  const levels = useMemo(() => (asked ? new Set<Level>([asked]) : chosenLevels), [asked, chosenLevels]);
  const setLevels = (next: ReadonlySet<Level>) => {
    chooseLevels(next);
    dropAsked('level');
  };
  const [statuses, setStatuses] = useState<ListStatus[]>(saved?.statuses ?? DEFAULT_STATUSES);
  useEffect(() => {
    qc.setQueryData(filterKey, { q, sort, levels: [...chosenLevels], statuses });
  }, [qc, filterKey, q, sort, chosenLevels, statuses]);
  const usualStatus = filterCount(new Set(), statuses) === 0;
  // Select mode: a checkbox in each row, and a bar that acts on the chosen risks.
  const [selecting, setSelecting] = useState(false);
  usePanelEscape(!menu, () => selecting ? stopSelecting() : navigate('/', { replace: true }));
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  useGazetteer(); // country names in the place phrases

  const summary = useRiskSummary(ws);
  // One row per story (a category at a place): a report that reaches ten suppliers is one row.
  const risks = useRisks(ws, { category, sort, limit: 50, entityId: entityFilter, group: entityFilter ? null : 'story', status: usualStatus ? null : STATUS_ORDER_JOIN(statuses) });
  const entities = useMapEntities(ws);
  const entityList = useEntities(ws);
  const spendBy = useMemo(() => riskSpendByEntity(entityList.data?.items), [entityList.data]);
  const now = useNow(summary.data?.last_scored_at ?? null);
  const health = useFeedHealth();
  const { broken } = useWorkspaceState();

  const waiting = risks.isPending || risks.isPlaceholderData;
  const all = useMemo(() => (waiting ? [] : risks.data?.pages.flatMap((p) => p.items) ?? []), [risks.data, waiting]);
  // The search narrows the rows already loaded: the risk in words, the place, what it reaches.
  const searched = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return all;
    return all.filter((r) => [riskStatement(r, countryName), r.entity.name, ...r.story.entities.map((e) => e.name)].some((x) => x.toLowerCase().includes(t)));
  }, [all, q]);
  const items = useMemo(() => (levels.size ? searched.filter((r) => levels.has(levelOf(r.score))) : searched), [searched, levels]);
  const levelCounts = useMemo(() => {
    const c: Record<Level, number> = { crit: 0, high: 0, med: 0, low: 0 };
    for (const r of searched) c[levelOf(r.score)] += 1;
    return c;
  }, [searched]);
  const statusCounts = useMemo(() => {
    if (waiting) return {};
    return Object.fromEntries(statuses.map((status) => [status, items.filter((r) => r.status === status).length]));
  }, [items, statuses, waiting]);
  const nFilters = filterCount(levels, statuses);
  // After a live update: rows slide to their new place, enter, leave, and the changed one flashes.
  // A row under the pointer loads its risk so the titles can transition together.
  const motion = useListMotion(risks.data && !waiting ? items : undefined, (r) => r.id, (r) => [r.id, r.story.key]);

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
    if (focusPoint) moveTo(map, { center: focusPoint, zoom: Math.max(map.getZoom(), 3.2), padding: sheetPadding('left', 420) });
    else if (fitBox) fitTo(map, fitBox, sheetPadding('left', 420));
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

  const selectCategory = (c: RiskCategory | null) => {
    setMenu(null);
    navigate(c ? `/register?category=${c}` : '/register', { replace: true });
  };
  const toggle = (m: 'cat' | 'sort' | 'filters') => setMenu((v) => (v === m ? null : m));
  const stopSelecting = () => { setSelecting(false); setPicked(new Set()); };
  const sevNames = LEVEL_ORDER.filter((l) => levels.has(l)).map((l) => LEVELS[l].name).join(', ');
  const openTotal = `${fmtInt(open)} open ${open === 1 ? 'risk' : 'risks'}`;
  const shownTotal = usualStatus
    ? `${fmtInt(items.length)} of ${fmtInt(open)} risks shown`
    : `${fmtInt(items.length)} ${items.length === 1 ? 'risk' : 'risks'} shown`;
  const showOpenTotal = !entityFilter && !selecting && !q.trim() && !levels.size && usualStatus && !!summary.data && !waiting;
  const sub = entityFilter
    ? (focusName ?? 'One entity')
    : waiting
      ? 'Loading risks'
      : !summary.data
        ? '\u00a0'
        : selecting
          ? `${usualStatus ? openTotal : shownTotal} · ${fmtInt(picked.size)} selected`
          : q.trim() || levels.size || !usualStatus
            ? `${shownTotal}${sevNames ? ` · ${sevNames}` : ''}`
            : `${openTotal} · ${sort === '-score' ? 'highest first' : 'newest first'}`;

  return (
    <>
      <FeedDots data={placedEvents?.fc ?? null} />
      <LanesLayer lanes={lanes} selected={focus.selected} />
      <EntityMap data={placedEntities?.fc ?? null} dimmed={dimmed} pills={false} onPick={pickEntity} />
      <Chokepoints laneCounts={lanes?.counts} unlabelled={unlabelled} />
      <StoryPills pills={pilled} onPick={pickEntity} />

      <aside className="sheet glass risk-feed-sheet" aria-label="Risks">
        <header className="risk-feed-head">
          <Grab />
          <div className="risk-feed-title">
            <div>
              <h1 aria-label="Risks to your business">Risks<span className="rmp-wide"> to your business</span></h1>
              <p className="risk-feed-sub" title={entityFilter ? (focusName ?? undefined) : undefined}>
                <span className={showOpenTotal ? 'rmp-wide' : undefined}>{sub}</span>
                {showOpenTotal &&
                  <span className="rmp-narrow">{openTotal} to your business</span>}
              </p>
            </div>
            <div className="risk-feed-actions">
              {entityFilter && <Link to="/register" className="dd">Show all</Link>}
              {!entityFilter && items.length > 0 && (
                <button type="button" className="dd rf-sel" aria-pressed={selecting} onClick={() => (selecting ? stopSelecting() : setSelecting(true))}>
                  {selecting ? 'Done' : 'Select'}
                </button>
              )}
              <button type="button" className="ib" aria-label="Close risks" title="Close risks" onClick={() => navigate('/', { replace: true })}>
                <Icon name="close" size={18} />
              </button>
            </div>
          </div>
          <label className="risk-feed-q">
            <Icon name="search" size={15} stroke={1.8} />
            <span className="vh">Search risks</span>
            <input type="search" placeholder="Search risks" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          {!entityFilter && summary.data && <div className="rmp-chips" role="group" aria-label="Risk categories">
            <button type="button" aria-pressed={category === null} onClick={() => selectCategory(null)}>All <small>{fmtInt(open)}</small></button>
            {chips.map((c) => <button key={c} type="button" aria-pressed={category === c} onClick={() => selectCategory(c)}>
              {CATEGORIES[c].name} <small>{fmtInt(byCategory?.[c] ?? 0)}</small>
            </button>)}
          </div>}
          {!entityFilter && (
            <div className="risk-feed-f rf-f" ref={menuRef}>
              <button type="button" className="dd" aria-haspopup="menu" aria-expanded={menu === 'cat'} onClick={() => toggle('cat')}>
                <span className="vh">Category: </span>
                {category ? CATEGORIES[category].name : summary.data ? `All ${fmtInt(open)} risks` : 'All risks'}
                <Icon name="chevDown" size={14} stroke={1.8} />
              </button>
              <button type="button" className="dd" aria-haspopup="menu" aria-expanded={menu === 'sort'} onClick={() => toggle('sort')}>
                <small>Sort</small>{sortName(sort)}
                <Icon name="chevDown" size={14} stroke={1.8} />
              </button>
              <button type="button" className="dd" aria-haspopup="dialog" aria-expanded={menu === 'filters'} onClick={() => toggle('filters')}>
                <Icon name="filter" size={15} stroke={1.8} />
                <span className="vh">Filters: </span>Filters
                {nFilters > 0 && <span className="cntb" aria-label={`, ${nFilters} on`}>{nFilters}</span>}
              </button>
              {menu === 'cat' && (
                <CategoryMenu
                  value={category}
                  total={open}
                  counts={chips.map((c) => [c, byCategory?.[c] ?? 0])}
                  onPick={selectCategory}
                />
              )}
              {menu === 'sort' && <SortMenu value={sort} onPick={(v) => { setMenu(null); setSort(v); }} />}
              {menu === 'filters' && (
                <FiltersMenu
                  levels={levels}
                  levelCounts={waiting ? {} : levelCounts}
                  statuses={statuses}
                  statusCounts={statusCounts}
                  partial={risks.hasNextPage}
                  onLevel={(l) => setLevels(toggled(levels, l))}
                  onStatus={(st) => setStatuses((prev) => (prev.includes(st) ? (prev.length > 1 ? prev.filter((x) => x !== st) : prev) : [...prev, st]))}
                  onClear={() => { setLevels(new Set()); setStatuses(DEFAULT_STATUSES); }}
                />
              )}
            </div>
          )}
        </header>

        <div className="risk-feed-body">
          {waiting ? (
            <ListSkeleton />
          ) : risks.isError && !risks.data ? (
            <RisksUnavailable onRetry={() => void risks.refetch()} />
          ) : items.length === 0 ? (
            q.trim() || levels.size || !usualStatus ? (
              <NoMatches
                q={q.trim()}
                open={open}
                filtered={!!levels.size || !usualStatus}
                onClearSearch={() => setQ('')}
                onClearFilters={() => { setLevels(new Set()); setStatuses(DEFAULT_STATUSES); }}
              />
            ) : (
              <p className="xnone risk-feed-empty">
                {entityFilter ? 'No open risks for this entity.' : category ? 'No risks in this category.' : 'No open risks. New ones appear here as the feeds find them.'}
              </p>
            )
          ) : (
            <div aria-label="Risk list" className={`xf-list rp-rows${selecting ? ' rf-picking' : ''}`} ref={motion.ref}>
              {items.map((r) => (
                <div key={r.id} {...motion.row(r.id)}>
                  {selecting ? (
                    <label className={`xfeed-i rf-pick${picked.has(r.id) ? ' on' : ''}`}>
                      <input type="checkbox" className="vh" checked={picked.has(r.id)} onChange={() => setPicked((prev) => toggled(prev, r.id))} aria-label={riskStatement(r, countryName)} />
                      <span className={`chk${picked.has(r.id) ? ' on' : ''}`} aria-hidden="true">{picked.has(r.id) && <Icon name="done" size={14} stroke={2.6} />}</span>
                      <RiskFeedContent r={r} now={now} spendBy={spendBy} />
                    </label>
                  ) : (
                    <RiskFeedRow r={r} now={now} spendBy={spendBy} className={hl(r)} transitionTitle {...rowHover(r.entity.id)} />
                  )}
                </div>
              ))}
              {motion.ghosts.map((g) => (
                <div key={`gone:${g.key}`} className="xfeed-i rp-leave" style={g.style} aria-hidden="true" inert>
                  <RiskFeedContent r={g.item} now={now} spendBy={spendBy} />
                </div>
              ))}
              {risks.hasNextPage && (
                <button type="button" className="b sec2 risk-feed-more" onClick={() => void risks.fetchNextPage()} disabled={risks.isFetchingNextPage}>
                  {risks.isFetchingNextPage && <span className="spin" />}Show more
                  {!category && !q.trim() && usualStatus && open > all.length && <span className="tnum risk-feed-left">{fmtInt(open - all.length)} left</span>}
                </button>
              )}
            </div>
          )}
        </div>
        {selecting && <BulkBar ws={ws} ids={[...picked]} onDone={stopSelecting} onCancel={stopSelecting} />}
      </aside>

      <MapControls fit={fitBox} fitLabel="Fit all your entities" />

      <Legend sheet={420}>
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

const STATUS_ORDER_JOIN = (s: readonly ListStatus[]) => [...s].sort().join(',');

function toggled<T>(set: ReadonlySet<T>, v: T): ReadonlySet<T> {
  const next = new Set(set);
  if (next.has(v)) next.delete(v);
  else next.add(v);
  return next;
}
