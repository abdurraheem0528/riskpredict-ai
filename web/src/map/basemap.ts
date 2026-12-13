// The base map's geometry and paint: the graticule, borders and coastlines split out of
// the country polygons, the sky, and the base layers' colours for a palette.
import type { Feature, FeatureCollection, MultiLineString, MultiPolygon, Point, Polygon, Position } from 'geojson';
import type { SkySpecification } from 'maplibre-gl';
import type { Palette } from '../lib/theme';

/** 20° lines: meridians from 80°S to 80°N, parallels every 20° (2° steps, so they curve on the globe). */
export function graticule(step = 20): Feature<MultiLineString> {
  const lines: Position[][] = [];
  for (let lon = -180; lon < 180; lon += step) {
    const l: Position[] = [];
    for (let lat = -80; lat <= 80; lat += 2) l.push([lon, lat]);
    lines.push(l);
  }
  for (let lat = -80; lat <= 80; lat += step) {
    const l: Position[] = [];
    for (let lon = -180; lon <= 180; lon += 2) l.push([lon, lat]);
    lines.push(l);
  }
  return { type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: lines } };
}

/**
 * Borders and coastlines from country polygons that share their edges exactly (the build
 * simplifies Natural Earth with topology kept, scripts/build-map-data.mjs): an edge two
 * polygons have is a border, an edge only one has is coast. Runs of one kind are joined
 * into lines.
 */
export function splitBorders(fc: FeatureCollection<Polygon | MultiPolygon>): { borders: Feature<MultiLineString>; coast: Feature<MultiLineString> } {
  const rings: Position[][] = [];
  for (const f of fc.features) {
    const g = f.geometry;
    if (!g) continue;
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    for (const p of polys) for (const r of p) rings.push(r);
  }
  const k = (a: Position, b: Position) => {
    const x = `${a[0]},${a[1]}`, y = `${b[0]},${b[1]}`;
    return x < y ? `${x}|${y}` : `${y}|${x}`;
  };
  const count = new Map<string, number>();
  for (const r of rings) for (let i = 0; i < r.length - 1; i++) {
    const key = k(r[i], r[i + 1]);
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  const borders: Position[][] = [];
  const coast: Position[][] = [];
  const seenBorder = new Set<string>();
  for (const r of rings) {
    let run: Position[] | null = null;
    let runBorder = false;
    const flush = () => {
      if (run && run.length > 1) (runBorder ? borders : coast).push(run);
      run = null;
    };
    for (let i = 0; i < r.length - 1; i++) {
      const key = k(r[i], r[i + 1]);
      const isBorder = (count.get(key) ?? 0) > 1;
      // a shared edge is drawn once, from the first ring that has it
      if (isBorder && seenBorder.has(key)) {
        flush();
        continue;
      }
      if (isBorder) seenBorder.add(key);
      if (!run || runBorder !== isBorder) {
        flush();
        run = [r[i]];
        runBorder = isBorder;
      }
      run.push(r[i + 1]);
    }
    flush();
  }
  const mls = (coordinates: Position[][]): Feature<MultiLineString> => ({ type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates } });
  return { borders: mls(borders), coast: mls(coast) };
}

/** The sky for a palette: weak atmosphere (a stronger blend washed the globe out). */
export function skyFor(P: Palette): SkySpecification {
  return {
    'sky-color': P.space,
    'horizon-color': P.sea,
    'fog-color': P.sea,
    'sky-horizon-blend': 0.6,
    'horizon-fog-blend': 1,
    'fog-ground-blend': 1,
    'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, P.atmo, 3, P.atmo * 0.8, 5, 0],
  };
}

/**
 * Zoomed in past these levels, the detailed street map (OpenStreetMap, ./tiles) takes over from
 * the world base (Natural Earth 1:50m polygons, the 4096 px satellite imagery): their coasts and
 * borders are generalised by kilometres, so dots and lanes at their true positions looked off
 * them. The world base fades out from DETAIL_FROM and is gone at DETAIL_AT.
 */
export const DETAIL_FROM = 5;
export const DETAIL_AT = 6.5;
/** A value that holds for the world view and fades to 0 as the street map takes over. */
export const worldOnly = (v: number): unknown => ['interpolate', ['linear'], ['zoom'], DETAIL_FROM, v, DETAIL_AT, 0];
/** How much of the world base shows at a zoom: 1 out to DETAIL_FROM, 0 from DETAIL_AT. */
export function worldShare(zoom: number): number {
  const t = Math.min(1, Math.max(0, (zoom - DETAIL_FROM) / (DETAIL_AT - DETAIL_FROM)));
  return 1 - t * t * (3 - 2 * t);
}
/**
 * The background: the sea for the world view; land once the street map is in, whose water
 * polygons then draw the sea with OpenStreetMap's exact coastline. Without the tiles (they
 * failed to load) it stays the sea, under the Natural Earth land.
 */
export function seaPaint(P: Palette, tiles = true): unknown {
  return tiles ? ['interpolate', ['linear'], ['zoom'], DETAIL_FROM, P.sea, DETAIL_AT, P.land] : P.sea;
}

/** Base layer paint that follows the theme: [layer, property, value]. */
export function basePaint(P: Palette, tiles = true): [string, string, unknown][] {
  return [
    ['sea', 'background-color', seaPaint(P, tiles)],
    ['grat', 'line-color', P.grat],
    ['land', 'fill-color', P.land],
    ['borders', 'line-color', P.border],
    ['coast', 'line-color', P.coast],
    ['cnames', 'text-color', P.placeText],
    ['cnames', 'text-halo-color', P.land],
  ];
}

/** White country names over the imagery, with a soft dark halo (the same in both themes). */
export const IMAGERY_LABEL_PAINT = { 'text-color': '#ffffff', 'text-halo-color': 'rgba(0,0,0,0.55)', 'text-halo-width': 1.2, 'text-halo-blur': 1 };
export const IMAGERY_CREDIT = 'Imagery: NASA Earth Observatory (Blue Marble, Black Marble)';

/**
 * The base layers over the satellite imagery, or back to the vector globe: the land fill kept
 * under the imagery (it shows once the imagery fades out when zoomed in), thin white borders, no coastline and no graticule, and
 * the country names shown. [layer, 'paint' | 'layout', property, value].
 */
export function imageryBase(on: boolean, P: Palette, globe: boolean): [string, 'paint' | 'layout', string, unknown][] {
  return on
    ? [
        // The land stays under the imagery: the imagery fades out as the map zooms in.
        ['land', 'layout', 'visibility', 'visible'],
        ['coast', 'layout', 'visibility', 'none'],
        ['grat', 'layout', 'visibility', 'none'],
        ['borders', 'paint', 'line-color', '#ffffff'],
        ['borders', 'paint', 'line-opacity', worldOnly(0.26)],
        ['clabels', 'layout', 'visibility', 'visible'],
        ['cnames', 'layout', 'visibility', 'none'],
      ]
    : [
        ['land', 'layout', 'visibility', 'visible'],
        ['coast', 'layout', 'visibility', 'visible'],
        ['grat', 'layout', 'visibility', globe ? 'visible' : 'none'],
        ['borders', 'paint', 'line-color', P.border],
        ['borders', 'paint', 'line-opacity', worldOnly(1)],
        ['clabels', 'layout', 'visibility', 'none'],
        ['cnames', 'layout', 'visibility', 'visible'],
      ];
}

/** Country label points from the gazetteer's centroids (one per name). */
export function countryLabelPoints(c: Record<string, [number, number, string]>): FeatureCollection<Point> {
  const seen = new Set<string>();
  const features: Feature<Point>[] = [];
  for (const [lon, lat, name] of Object.values(c)) {
    if (seen.has(name)) continue;
    seen.add(name);
    features.push({ type: 'Feature', properties: { name }, geometry: { type: 'Point', coordinates: [lon, lat] } });
  }
  return { type: 'FeatureCollection', features };
}
