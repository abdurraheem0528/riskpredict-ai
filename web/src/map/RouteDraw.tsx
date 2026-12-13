// Routes drawn on request (hovering a supplier, a route or a strait circle, or a what-if's
// reroute): 2 px round-capped lines, white (orange in a what-if), drawn from origin to
// destination over 750 ms and undrawn when let go. At rest no sea lane is drawn. The draw is a
// `line-gradient` stepped at the drawn share of each line (the source keeps line metrics);
// under reduced motion it lands at once. The map box says how many lines each one shows
// (`data-<id>`), for the tests: the lines themselves are only pixels.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ExpressionSpecification } from 'maplibre-gl';
import type { Feature, FeatureCollection, LineString } from 'geojson';
import { useMap } from './MapRoot';
import { useGeoJson } from './layers';
import { seaLaneOpacity } from './lanes';
import { D2, EASE, LINEAR, tween, type Tween } from '../lib/motion';

export const DRAW_MS = 750;
const CLEAR = 'rgba(0,0,0,0)';
const gradient = (color: string, p: number): ExpressionSpecification =>
  p <= 0 ? ['step', ['line-progress'], CLEAR, 1, CLEAR] : p >= 1 ? ['step', ['line-progress'], color, 1, color] : ['step', ['line-progress'], color, p, CLEAR];

export function RouteDraw({ id, lines, color }: { id: string; lines: readonly Feature<LineString>[]; color: string }) {
  const { map } = useMap();
  const key = lines.map((l) => `${l.id ?? ''}:${l.geometry.coordinates.length}`).join('|') + color;
  // The lines on the map: new ones at once, old ones kept until they are undrawn.
  const [shown, setShown] = useState<readonly Feature<LineString>[]>([]);
  const fc = useMemo<FeatureCollection>(() => ({ type: 'FeatureCollection', features: [...shown] }), [shown]);
  useGeoJson(
    id,
    fc,
    [{ id, type: 'line', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-width': 2, 'line-opacity': seaLaneOpacity(1), 'line-gradient': gradient(color, 0) } }],
    { lineMetrics: true },
    undefined,
    'lanes',
  );

  useEffect(() => {
    const box = map?.getContainer().closest('.mapbox');
    if (!box) return;
    if (shown.length) box.setAttribute(`data-${id}`, String(shown.length));
    else box.removeAttribute(`data-${id}`);
  }, [map, id, shown]);

  const p = useRef(0);
  useEffect(() => {
    if (!map) return;
    const set = (v: number) => {
      p.current = v;
      try {
        if (map.getLayer(id)) map.setPaintProperty(id, 'line-gradient', gradient(color, v));
      } catch {
        /* the map was removed */
      }
    };
    let t: Tween;
    if (lines.length) {
      setShown(lines);
      set(0);
      t = tween(DRAW_MS, set, { ease: LINEAR });
    } else {
      const from = p.current;
      t = tween(D2, (q) => set(from * (1 - q)), { ease: EASE, done: () => setShown([]) });
    }
    return () => t.cancel();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for `lines` and `color`
  }, [map, id, key]);
  return null;
}
