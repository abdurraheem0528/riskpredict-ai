// Home (/): the assistant beside the satellite globe. The chat panel (assistant/ChatPanel)
// explains; the globe shows what the engine and the workspace's data say:
//   - strait circles: one per chokepoint a drawn route passes, sized by the yearly supplier
//     spend through it (or by routes when spend cannot be added up, map/straits.ts);
//   - no sea lanes at rest: hovering a supplier or a route draws its route, hovering a circle
//     draws every route through it, and the rest dims;
//   - a red pulse where an open story sits; the home site's white house pin;
//   - an answer's `focus`: the globe fits and rings those places and keeps those entities
//     bright; a scenario card turns on the what-if state (closed straits, the reroute).
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Feature, LineString } from 'geojson';
import { useDisruptions, useEntities, useMapEntities, useRiskSummary, useRisks } from '../api/queries';
import { HomeControls, HomeLegend, MapNote, totalSpend } from './home/MapChrome';
import { useSession } from '../app/Session';
import { useMap } from '../map/MapRoot';
import { fitTo, sheetPadding, useIdleRotation, useOpeningMove, type LonLat } from '../map/camera';
import { EntityMap, pillPlace } from '../map/EntityLayers';
import { Chokepoints, useChokepoints } from '../map/Chokepoints';
import { storyPills } from '../map/StoryPills';
import { routeInputs, reroute, chokepointPlaces, seaLaneCoords, useLanes, useNetwork, type RouteInput } from '../map/lanes';
import { setSelected, useFocus, clearFocus } from '../map/focus';
import { countryPoint, portName, portPoint } from '../map/geo';
import { useGazetteer, usePlaced } from '../map/data';
import { StraitCircles, type StraitCircle } from '../map/StraitCircles';
import { RouteDraw } from '../map/RouteDraw';
import { RiskSpots, type RiskSpot } from '../map/RiskSpots';
import { sizeStraits, spendOf, straitRadius, straitValueText, type StraitRoute } from '../map/straits';
import { ChatPanel, type Applied } from '../assistant/ChatPanel';
import { KINDS, levelOf, plural, scoreText } from '../lib/format';
import { Link, navigate, useLocation } from '../lib/router';
import { Icon } from '../ui/Icon';
import { embedded } from '../lib/embed';
import { askedOnMap, mapAsked, showAllOnMap } from './asked';
import './home/rm-map-details.css';

export const PANEL = 400;
// Beside the Agent's conversation the map has no assistant panel of its own.
const pad = () => sheetPadding('right', embedded() ? 0 : PANEL);
const WHITE = '#ffffff';
const ORANGE = '#ff9f0a';
const CAPE = 'cape_of_good_hope';
const humanize = (id: string) => id.split('_').map((w, i) => (i === 0 || !['of', 'el', 'the'].includes(w) ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');

/** The shocks of a what-if that shut chokepoints (an event at one or more chokepoints). */
export function closedBy(applied: Applied | null): Set<string> {
  const out = new Set<string>();
  for (const s of applied?.scenario?.shocks ?? []) if (s.type === 'event' && s.chokepoints) for (const c of s.chokepoints) out.add(c);
  return out;
}

function MapPointDetails({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const titleId = useId();
  return (
    <section className="map-point-details glass" aria-labelledby={titleId} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <header>
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="ib" title="Close map details" aria-label="Close map details" onClick={onClose}>
          <Icon name="close" size={18} />
        </button>
      </header>
      {children}
    </section>
  );
}

export function Home() {
  const { workspace } = useSession();
  const ws = workspace.id;
  const { query } = useLocation();
  const gate = query.get('gate');
  const aimed = useRef<string | null>(null);
  useGazetteer();
  const { map } = useMap();
  const entities = useMapEntities(ws);
  const list = useEntities(ws);
  const disruptions = useDisruptions();
  const lanes = useLanes(entities.data, disruptions.data);
  const net = useNetwork();
  const chokepoints = useChokepoints();
  const placed = usePlaced(entities.data);
  const stories = useRisks(ws, { group: 'story', limit: 50, sort: '-score' });
  const summary = useRiskSummary(ws);
  const focus = useFocus();
  const [applied, setApplied] = useState<Applied | null>(null);
  const [hoveredStrait, setHoveredStrait] = useState<string | null>(null);
  const [pickedChokepoint, setPickedChokepoint] = useState<string | null>(null);
  const lit = hoveredStrait ?? pickedChokepoint;

  useEffect(() => () => clearFocus(), []);

  // The camera: the opening move frames every entity (not only the densest group).
  const points = useMemo(() => placed?.fc.features.map((f) => f.geometry.coordinates as LonLat) ?? null, [placed]);
  const requestedGate = chokepoints.find((item) => item.id === gate);
  // What the address asks to be shown (the Agent's "show me our suppliers in China").
  const filtered = mapAsked(query);
  const askedKey = query.toString();
  const asked = useMemo(() => askedOnMap(new URLSearchParams(askedKey), entities.data?.features), [askedKey, entities.data]);
  useOpeningMove(map, requestedGate || filtered ? null : points, 'home', pad, true);
  useEffect(() => {
    if (asked?.select) setSelected(asked.select);
  }, [asked?.select]);
  useEffect(() => {
    if (!gate) { aimed.current = null; return; }
    if (!map || !requestedGate || aimed.current === gate) return;
    aimed.current = gate;
    setSelected(null);
    setPickedChokepoint(gate);
    const [lon, lat] = requestedGate.at;
    fitTo(map, [[lon - .5, lat - .5], [lon + .5, lat + .5]], pad(), 4.5);
  }, [gate, map, requestedGate]);
  useIdleRotation(map, !filtered && !applied && !lit && !focus.hovered && !focus.selected);

  // --- routes, suppliers and their ports ---
  const features = entities.data?.features;
  const inputs = useMemo<RouteInput[]>(() => (features ? routeInputs(features) : []), [features]);
  const extra = useMemo(() => chokepointPlaces(disruptions.data?.features), [disruptions.data]);
  const portOf = useMemo(() => new Map((features ?? []).map((f) => [String(f.id), f.properties.ports[0] ?? null])), [features]);
  const nameOf = useMemo(() => new Map((features ?? []).map((f) => [String(f.id), f.properties.name])), [features]);
  const suppliers = useMemo(
    () =>
      (list.data?.items ?? [])
        .filter((e) => e.kind === 'supplier')
        .map((e) => ({ id: e.id, port: e.ports[0] ?? null, spend: spendOf(e.exposure.annual_spend), currency: e.exposure.spend_currency ?? null })),
    [list.data],
  );

  // --- what-if: closed straits, and the lanes that would go round them ---
  const closed = useMemo(() => closedBy(applied), [applied]);
  const rerouted = useMemo(() => {
    const out = new Map<string, { passes: string[]; line: Feature<LineString> }>();
    if (!net || !closed.size || !lanes) return out;
    for (const r of inputs) {
      const passes = lanes.passes.get(r.id);
      if (!passes?.some((c) => closed.has(c))) continue;
      const p = reroute(net, r, closed, extra);
      // Drawn only where the lane logic itself goes round the Cape with the strait shut.
      if (!p || !p.passes.includes(CAPE)) continue;
      out.set(r.id, { passes: p.passes, line: { type: 'Feature', id: r.id, properties: { id: r.id }, geometry: { type: 'LineString', coordinates: seaLaneCoords(p) } } });
    }
    return out;
  }, [net, closed, lanes, inputs, extra]);

  // --- strait circles ---
  // the highest open risk score at each chokepoint: its circle takes that risk's severity colour
  const storyAt = useMemo(() => {
    const s = new Map<string, number>();
    for (const r of stories.data?.pages.flatMap((p) => p.items) ?? []) {
      if (r.where?.match_type !== 'chokepoint') continue;
      s.set(r.where.match_value, Math.max(s.get(r.where.match_value) ?? 0, r.score));
    }
    return s;
  }, [stories.data]);
  const circles = useMemo<StraitCircle[]>(() => {
    if (!lanes) return [];
    const base: StraitRoute[] = [...lanes.passes].map(([id, passes]) => ({ id, name: nameOf.get(id) ?? id, port: portOf.get(id) ?? null, passes }));
    const now: StraitRoute[] = base.map((r) => (rerouted.has(r.id) ? { ...r, passes: rerouted.get(r.id)!.passes } : r));
    const sizing = sizeStraits(now, suppliers);
    const before = sizeStraits(base, suppliers);
    const shown = [...sizing.straits, ...before.straits.filter((s) => closed.has(s.id) && !sizing.straits.some((x) => x.id === s.id))];
    const largest = Math.max(0, ...shown.map((s) => s.value));
    const viaCape = [...rerouted.keys()];
    return shown.flatMap((s): StraitCircle[] => {
      const cp = chokepoints.find((c) => c.id === s.id);
      const at = cp?.at ?? net?.gates[s.id]?.at;
      if (!at) return [];
      const isClosed = closed.has(s.id);
      const src = isClosed ? (before.straits.find((x) => x.id === s.id) ?? s) : s;
      const goesRound = isClosed && src.routes.some((r) => viaCape.includes(r));
      const capeName = chokepoints.find((c) => c.id === CAPE)?.name ?? humanize(CAPE);
      return [{
        id: s.id,
        name: cp?.name ?? humanize(s.id),
        at,
        r: straitRadius(src.value, largest),
        value: straitValueText(sizing, src),
        routes: src.routes.map((r) => nameOf.get(r) ?? r),
        via: goesRound ? `Via ${capeName}` : s.id === CAPE && viaCape.length ? `Via here instead: ${viaCape.map((r) => nameOf.get(r) ?? r).join(', ')}` : null,
        level: storyAt.has(s.id) ? levelOf(storyAt.get(s.id)!) : null,
        score: storyAt.get(s.id) ?? null,
        closed: isClosed,
      }];
    });
  }, [lanes, rerouted, suppliers, closed, chokepoints, net, nameOf, portOf, storyAt]);
  const circled = useMemo(() => new Set(circles.map((c) => c.id)), [circles]);
  const others = useMemo(() => new Set(chokepoints.filter((c) => !circled.has(c.id)).map((c) => c.id)), [chokepoints, circled]);

  // --- routes on request ---
  const routesFor = useCallback(
    (entityId: string | null): string[] => {
      if (!entityId || !lanes) return [];
      if (lanes.routes.has(entityId)) return [entityId];
      const port = portOf.get(entityId);
      return port ? [...lanes.routes.keys()].filter((r) => portOf.get(r) === port) : [];
    },
    [lanes, portOf],
  );
  const lineOf = useCallback(
    (id: string): Feature<LineString> | null => {
      const l = rerouted.get(id)?.line ?? lanes?.routes.get(id);
      return l ? { ...l, id } : null;
    },
    [rerouted, lanes],
  );
  const hoverIds = useMemo(() => {
    if (lit) return circles.find((c) => c.id === lit) ? [...(lanes?.passes ?? [])].filter(([id, p]) => p.includes(lit) || rerouted.get(id)?.passes.includes(lit)).map(([id]) => id) : [];
    return routesFor(focus.hovered ?? focus.selected);
  }, [lit, circles, lanes, rerouted, routesFor, focus.hovered, focus.selected]);
  const hoverLines = useMemo(() => hoverIds.flatMap((id) => lineOf(id) ?? []), [hoverIds, lineOf]);
  const whatIfLines = useMemo(() => [...rerouted.values()].map((r) => r.line), [rerouted]);

  // Dimming: a hovered supplier keeps itself and its routes bright; a hovered circle its routes
  // and their suppliers; an answer the entities it names.
  const dimmed = useMemo<Set<string> | null>(() => {
    if (hoverIds.length) {
      const ports = new Set(hoverIds.map((r) => portOf.get(r)).filter(Boolean));
      const keep = new Set<string>(hoverIds);
      const entity = focus.hovered ?? focus.selected;
      if (entity) keep.add(entity);
      for (const s of suppliers) if (s.port && ports.has(s.port)) keep.add(s.id);
      return keep;
    }
    const ids = (applied ?? asked)?.focus.entity_ids;
    return ids?.length ? new Set(ids) : null;
  }, [hoverIds, portOf, focus.hovered, focus.selected, suppliers, applied, asked]);

  // --- risk spots: where open stories sit ---
  const placedById = useMemo(
    () => new Map((placed?.fc.features ?? []).map((f) => [f.properties._id, { at: f.geometry.coordinates as LonLat, props: f.properties }])),
    [placed],
  );
  const spots = useMemo<RiskSpot[]>(() => {
    const rows = stories.data?.pages.flatMap((p) => p.items) ?? [];
    const seen = new Set<string>();
    const out: RiskSpot[] = [];
    for (const p of storyPills(rows, chokepoints, placedById)) {
      const key = p.at.map((v) => v.toFixed(2)).join(',');
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ id: p.id, at: p.at, entityId: p.chokepoint ? undefined : p.focus });
    }
    return out.slice(0, 12);
  }, [stories.data, chokepoints, placedById]);

  // --- an answer's focus: fit, ring, highlight ---
  const rings = useMemo<RiskSpot[]>(() => {
    const f = (applied ?? asked)?.focus;
    if (!f) return [];
    const pts: [string, LonLat | null][] = [
      ...f.entity_ids.map((id): [string, LonLat | null] => [`e:${id}`, placedById.get(id)?.at ?? null]),
      ...f.chokepoints.map((id): [string, LonLat | null] => [`c:${id}`, chokepoints.find((c) => c.id === id)?.at ?? net?.gates[id]?.at ?? null]),
      ...f.ports.map((p): [string, LonLat | null] => [`p:${p}`, portPoint(p)]),
      ...(f.entity_ids.length || f.chokepoints.length || f.ports.length ? [] : f.countries.map((c): [string, LonLat | null] => [`k:${c}`, countryPoint(c)])),
    ];
    return pts.flatMap(([id, at]) => (at ? [{ id, at }] : [])).slice(0, 25);
  }, [applied, asked, placedById, chokepoints, net]);
  const ringKey = rings.map((r) => r.id).join('|');
  useEffect(() => {
    if (!map || !rings.length) return;
    let w = 180, s = 90, e = -180, n = -90;
    for (const { at: [x, y] } of rings) {
      w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y);
    }
    fitTo(map, [[w, s], [e, n]], pad(), 4.5);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key stands for the rings
  }, [map, ringKey]);

  const color = closed.size ? ORANGE : WHITE;
  const entity = focus.selected ? placedById.get(focus.selected)?.props : undefined;
  const entityPlace = entity ? pillPlace(entity) : null;
  const routePorts = entity?.kind === 'route' ? entity.ports?.map(portName).join(' → ') : null;
  const circle = circles.find((c) => c.id === pickedChokepoint);
  const chokepoint = chokepoints.find((c) => c.id === pickedChokepoint);
  const chokepointName = circle?.name ?? chokepoint?.name;
  const chokepointRisk = pickedChokepoint ? stories.data?.pages.flatMap((p) => p.items).find((r) =>
    r.where?.match_type === 'chokepoint' && r.where.match_value === pickedChokepoint,
  ) : null;

  const forgetGate = () => {
    if (!gate) return;
    const url = new URL(window.location.href);
    url.searchParams.delete('gate');
    navigate(url.pathname + url.search + url.hash, { replace: true });
  };
  const pickChokepoint = (id: string) => {
    if (id !== gate) forgetGate();
    setSelected(null);
    setPickedChokepoint(id);
  };
  const closeChokepoint = () => { forgetGate(); setPickedChokepoint(null); };

  return (
    <>
      <RouteDraw id="whatif-routes" lines={whatIfLines} color={ORANGE} />
      <RouteDraw id="hover-routes" lines={hoverLines} color={color} />
      <EntityMap data={placed?.fc ?? null} dimmed={dimmed} pills={false} home onPick={closeChokepoint} />
      <Chokepoints only={others} onPick={pickChokepoint} />
      <StraitCircles circles={circles} lit={lit} onHover={setHoveredStrait} onPick={pickChokepoint} />
      <RiskSpots spots={spots} onPick={(id) => navigate(`/risks/${id}`)} />
      <RiskSpots spots={rings} ring />
      {asked && (
        <div className="map-asked" role="status">
          <span>{asked.label}</span>
          <button type="button" onClick={showAllOnMap}>Show all</button>
        </div>
      )}

      {entity && (
        <MapPointDetails title={entity.name} onClose={() => setSelected(null)}>
          <p>{KINDS[entity.kind]?.one ?? entity.kind}{(routePorts || (entityPlace && entityPlace !== entity.name)) && ` · ${routePorts || entityPlace}`}</p>
          <p className="map-point-risk"><Icon name="warning" size={16} aria-hidden="true" />{entity.open_risk_count ? `${plural(entity.open_risk_count, 'open risk')}${entity.max_score == null ? '' : ` · Highest score ${scoreText(entity.max_score)}`}` : 'No open risks'}</p>
          {!!entity.open_risk_count && <Link to={`/register?entity=${encodeURIComponent(entity._id)}`} className="b pri map-point-action">View risks</Link>}
        </MapPointDetails>
      )}
      {chokepointName && (
        <MapPointDetails title={chokepointName} onClose={closeChokepoint}>
          <p>{circle?.closed ? 'Closed in this scenario' : chokepointRisk ? `Open risk · ${scoreText(chokepointRisk.score)}` : chokepoint?.status === 'disrupted' ? 'Disrupted' : chokepoint?.status === 'watch' ? 'Under watch' : 'Shipping chokepoint'}{circle && ` · ${circle.value}`}</p>
          {circle?.via && <p>{circle.via}</p>}
          {!!circle?.routes.length && <div className="map-point-routes"><h3>Routes through it</h3><ul>{circle.routes.slice(0, 5).map((route, i) => <li key={i}>{route}</li>)}</ul></div>}
          {chokepointRisk && <Link to={`/risks/${chokepointRisk.id}`} className="b pri map-point-action">View risk</Link>}
        </MapPointDetails>
      )}
      <MapNote suppliers={suppliers.length} spend={totalSpend(suppliers)} open={summary.data?.story_count ?? null} />
      <HomeLegend />
      <HomeControls panel={embedded() ? 0 : PANEL} />
      {!embedded() && <ChatPanel onApply={setApplied} hasEntities={(features?.length ?? 0) > 0} />}
    </>
  );
}
