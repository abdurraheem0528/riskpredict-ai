import { useEffect, useState } from 'react';

type Ring = number[][];
type Geometry = { type: 'Polygon'; coordinates: Ring[] } | { type: 'MultiPolygon'; coordinates: Ring[][] };

/** Plate carrée in a 360 × 180 box: x = lon + 180, y = 90 − lat. */
const pt = ([lon, lat]: number[]) => `${(lon + 180).toFixed(1)} ${(90 - lat).toFixed(1)}`;
const ring = (r: Ring) => 'M' + r.map(pt).join('L') + 'Z';

// Example suppliers and the routes between them, for the signed-out pages only (not data).
const SUPPLIERS: [number, number][] = [
  [121.5, 31.2], [114.3, 22.6], [103.8, 1.3], [72.9, 19], [55.1, 25], [32.3, 31.3],
  [4.4, 51.9], [-74, 40.7], [-118.2, 33.7], [139.7, 35.5], [126.6, 37.4], [-46.3, -23.9],
];
const ROUTES: [number, number][] = [[0, 2], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [0, 9], [9, 8], [10, 8], [7, 11]];

function arc(a: [number, number], b: [number, number]) {
  const [x1, y1] = [a[0] + 180, 90 - a[1]];
  const [x2, y2] = [b[0] + 180, 90 - b[1]];
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2 - Math.hypot(x2 - x1, y2 - y1) * 0.18;
  return `M${x1} ${y1}Q${mx} ${my} ${x2} ${y2}`;
}

/** A dim flat world with example suppliers and lanes, drawn behind the signed-out panels. */
export function AuthMap() {
  const [land, setLand] = useState<string | null>(null);
  useEffect(() => {
    // Decorative only: skipped where there is no layout (unit tests), and silent on failure.
    if (typeof ResizeObserver === 'undefined') return;
    let live = true;
    fetch('/map/countries.geojson')
      .then((r) => (r.ok ? r.json() : null))
      .then((fc: { features?: { geometry: Geometry | null }[] } | null) => {
        if (!live || !fc?.features) return;
        const parts: string[] = [];
        for (const f of fc.features) {
          const g = f.geometry;
          if (!g) continue;
          const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
          for (const p of polys) parts.push(ring(p[0]));
        }
        setLand(parts.join(''));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  return (
    <svg className="au-map" viewBox="0 6 360 150" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
      {land && <path className="land" d={land} />}
      {ROUTES.map(([a, b]) => (
        <path key={`${a}-${b}`} className="lane" d={arc(SUPPLIERS[a], SUPPLIERS[b])} />
      ))}
      {SUPPLIERS.map(([lon, lat]) => (
        <g key={`${lon},${lat}`} transform={`translate(${lon + 180} ${90 - lat})`}>
          <circle className="sup-h" r="2.4" />
          <circle className="sup" r="0.9" />
        </g>
      ))}
    </svg>
  );
}
