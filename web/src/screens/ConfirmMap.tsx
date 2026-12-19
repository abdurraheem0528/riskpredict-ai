import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { FeatureCollection, MultiPolygon, Polygon, Position } from 'geojson';

type Place = { geometry: { coordinates: Position }; properties: { _id: string } };
type Countries = FeatureCollection<Polygon | MultiPolygon>;
const WIDTH = 360;
const HEIGHT = 190;

function project(places: readonly Place[]) {
  const xs = places.map(({ geometry }) => geometry.coordinates[0]);
  const ys = places.map(({ geometry }) => geometry.coordinates[1]);
  const lo = Math.min(...xs), hi = Math.max(...xs);
  const south = Math.min(...ys), north = Math.max(...ys);
  const scale = Math.min((WIDTH - 32) / Math.max(hi - lo, 22), (HEIGHT - 32) / Math.max(north - south, 14));
  return ([lon, lat]: Position) => [WIDTH / 2 + (lon - (lo + hi) / 2) * scale, HEIGHT / 2 - (lat - (south + north) / 2) * scale];
}

async function countries(): Promise<Countries> {
  const response = await fetch('/map/countries.geojson');
  if (!response.ok) throw new Error('Map outline did not load');
  return await response.json() as Countries;
}

/** A small preview of the same known positions used by the workspace map, not mock map pins. */
export function ConfirmMap({ places }: { places: readonly Place[] }) {
  const { data } = useQuery({ queryKey: ['rm-confirm-country-outlines'], queryFn: countries, enabled: places.length > 0, staleTime: Infinity, retry: false });
  const toPoint = useMemo(() => project(places), [places]);
  const land = useMemo(() => data?.features.flatMap(({ geometry }, i) => {
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    return polygons.flatMap((polygon, j) => {
      const rings = polygon.map((ring) => ring.map(toPoint));
      if (!rings[0]?.length) return [];
      if ([0, 1].some((axis) => {
        const max = axis === 0 ? WIDTH : HEIGHT;
        return rings[0].every((p) => p[axis] < 0) || rings[0].every((p) => p[axis] > max);
      })) return [];
      const path = rings.map((ring) => 'M' + ring.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join('L') + 'Z').join('');
      return [<path key={`${i}:${j}`} d={path} />];
    });
  }), [data, toPoint]);

  if (!places.length) return <p className="k-note rm-confirm-no-points">No rows are placed on the map yet.</p>;
  return <div className="rm-confirm-map">
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={`Map preview of ${places.length} placed ${places.length === 1 ? 'row' : 'rows'}`}>
      <g className="rm-confirm-land" fillRule="evenodd">{land}</g>
      {places.map(({ geometry, properties }) => {
        const [x, y] = toPoint(geometry.coordinates);
        return <g key={properties._id} className="rm-confirm-pin"><circle cx={x} cy={y} r={5} /><circle cx={x} cy={y} r={1.5} /></g>;
      })}
    </svg>
  </div>;
}
