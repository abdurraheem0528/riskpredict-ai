// Home (/): the assistant beside the satellite globe. The chat panel (assistant/ChatPanel)
// explains; the globe shows what the engine and the workspace's data say:
//   - strait circles: one per chokepoint a drawn route passes, sized by the yearly supplier
//     spend through it (or by routes when spend cannot be added up, map/straits.ts);
//   - no sea lanes at rest: hovering a supplier or a route draws its route, hovering a circle
//     draws every route through it, and the rest dims;
//   - a red pulse where an open story sits; the home site's white house pin;
//   - an answer's `focus`: the globe fits and rings those places and keeps those entities
//     bright; a scenario card turns on the what-if state (closed straits, the reroute).
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Feature, LineString } from 'geojson';
import { useDisruptions, useEntities, useMapEntities, useRisks, useFeedHealth } from '../api/queries';
import { useSession } from '../app/Session';
import { useWorkspaceState } from '../app/TopBar';
import { Link } from '../lib/router';
import { useMap } from '../map/MapRoot';
import { fitTo, sheetPadding, useIdleRotation, useOpeningMove, type LonLat } from '../map/camera';
import { EntityMap } from '../map/EntityLayers';
import { Chokepoints, useChokepoints } from '../map/Chokepoints';
import { storyPills } from '../map/StoryPills';
import { routeInputs, reroute, chokepointPlaces, useLanes, useNetwork, type RouteInput } from '../map/lanes';
import { MapControls } from '../map/MapControls';
import { Legend } from '../map/Legend';
import { setHovered, useFocus, clearFocus } from '../map/focus';
import { countryPoint, portPoint } from '../map/geo';
import { useGazetteer, usePlaced } from '../map/data';
import { StraitCircles, type StraitCircle } from '../map/StraitCircles';
import { RouteDraw } from '../map/RouteDraw';
import { RiskSpots, type RiskSpot } from '../map/RiskSpots';
import { sizeStraits, spendOf, straitRadius, straitValueText, type StraitRoute } from '../map/straits';
import { FeedStatus } from '../ui/parts';
import { ChatPanel, type Applied } from '../assistant/ChatPanel';
import { boxOf } from './Main';

export const PANEL = 424;
const pad = () => sheetPadding('left', PANEL);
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

export function Home() {
  const { workspace } = useSession();
  const ws = workspace.id;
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
  const health = useFeedHealth();
  const { broken } = useWorkspaceState();
  const focus = useFocus();
  const [applied, setApplied] = useState<Applied | null>(null);
  const [lit, setLit] = useState<string | null>(null);

  useEffect(() => () => clearFocus(), []);

  // The camera: the opening move frames every entity (not only the densest group).
  const points = useMemo(() => placed?.fc.features.map((f) => f.geometry.coordinates as LonLat) ?? null, [placed]);
  const fitBox = useMemo(() => boxOf(placed?.fc), [placed]);
  useOpeningMove(map, points, 'home', pad, true);
  useIdleRotation(map, !applied && !lit && !focus.hovered);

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
      out.set(r.id, { passes: p.passes, line: { type: 'Feature', id: r.id, properties: { id: r.id }, geometry: { type: 'LineString', coordinates: p.coords } } });
    }
    return out;
  }, [net, closed, lanes, inputs, extra]);

  // --- strait circles ---
  const storyAt = useMemo(() => {
    const s = new Set<string>();
    for (const r of stories.data?.pages.flatMap((p) => p.items) ?? []) if (r.where?.match_type === 'chokepoint') s.add(r.where.match_value);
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
        story: storyAt.has(s.id),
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
    return routesFor(focus.hovered);
  }, [lit, circles, lanes, rerouted, routesFor, focus.hovered]);
  const hoverLines = useMemo(() => hoverIds.flatMap((id) => lineOf(id) ?? []), [hoverIds, lineOf]);
  const whatIfLines = useMemo(() => [...rerouted.values()].map((r) => r.line), [rerouted]);

  // Dimming: a hovered supplier keeps itself and its routes bright; a hovered circle its routes
  // and their suppliers; an answer the entities it names.
  const dimmed = useMemo<Set<string> | null>(() => {
    if (hoverIds.length) {
      const ports = new Set(hoverIds.map((r) => portOf.get(r)).filter(Boolean));
      const keep = new Set<string>(hoverIds);
      if (focus.hovered) keep.add(focus.hovered);
      for (const s of suppliers) if (s.port && ports.has(s.port)) keep.add(s.id);
      return keep;
    }
    if (applied?.focus.entity_ids.length) return new Set(applied.focus.entity_ids);
    return null;
  }, [hoverIds, portOf, focus.hovered, suppliers, applied]);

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
      out.push({ id: key, at: p.at });
    }
    return out.slice(0, 12);
  }, [stories.data, chokepoints, placedById]);

  // --- an answer's focus: fit, ring, highlight ---
  const rings = useMemo<RiskSpot[]>(() => {
    if (!applied) return [];
    const f = applied.focus;
    const pts: [string, LonLat | null][] = [
      ...f.entity_ids.map((id): [string, LonLat | null] => [`e:${id}`, placedById.get(id)?.at ?? null]),
      ...f.chokepoints.map((id): [string, LonLat | null] => [`c:${id}`, chokepoints.find((c) => c.id === id)?.at ?? net?.gates[id]?.at ?? null]),
      ...f.ports.map((p): [string, LonLat | null] => [`p:${p}`, portPoint(p)]),
      ...(f.entity_ids.length || f.chokepoints.length || f.ports.length ? [] : f.countries.map((c): [string, LonLat | null] => [`k:${c}`, countryPoint(c)])),
    ];
    return pts.flatMap(([id, at]) => (at ? [{ id, at }] : [])).slice(0, 25);
  }, [applied, placedById, chokepoints, net]);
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
  const spendMode = useMemo(() => sizeStraits([...(lanes?.passes ?? [])].map(([id, passes]) => ({ id, name: id, port: portOf.get(id) ?? null, passes })), suppliers).mode, [lanes, portOf, suppliers]);

  return (
    <>
      <RouteDraw id="whatif-routes" lines={whatIfLines} color={ORANGE} />
      <RouteDraw id="hover-routes" lines={hoverLines} color={color} />
      <EntityMap data={placed?.fc ?? null} dimmed={dimmed} pills={false} home onPick={(id) => setHovered(id, 'map')} />
      <Chokepoints only={others} />
      <StraitCircles circles={circles} lit={lit} onHover={setLit} />
      <RiskSpots spots={spots} />
      <RiskSpots spots={rings} ring />

      <ChatPanel onApply={setApplied} hasEntities={(features?.length ?? 0) > 0} />

      <MapControls fit={fitBox} fitLabel="Fit all your entities" sheet={PANEL} />
      <Legend sheet={PANEL} marks={['strait', 'choke', 'site']} spend={spendMode}>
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
