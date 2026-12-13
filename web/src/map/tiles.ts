// Street-level detail under the risk layers: OpenFreeMap vector tiles (OpenStreetMap data,
// free, no key). Every layer starts at zoom 3, so nothing is fetched while the whole world is
// in view, and each fades in over a zoom step, so the coarse Natural Earth base stays the world
// view. Text is drawn locally with the Inter faces (no `glyphs` URL, see labels.ts). If the
// tiles do not load, the layers draw nothing and the Natural Earth base remains.
import type { ExpressionSpecification, LayerSpecification } from 'maplibre-gl';
import type { FeatureCollection, Point } from 'geojson';
import type { Palette } from '../lib/theme';
import { FONT, FONT_SEMIBOLD } from './labels';
import { DETAIL_AT, DETAIL_FROM } from './basemap';

export const TILES_URL = 'https://tiles.openfreemap.org/planet';
export const TILES_ATTRIBUTION =
  '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">© OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';

const SRC = 'ofm';
const fade = (from: number, to = from + 1): unknown => ['interpolate', ['linear'], ['zoom'], from, 0, to, 1];
const name = ['coalesce', ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']] as ExpressionSpecification;

/** The tile layers, to sit just under the borders. Colours come from the palette. */
export function tileLayers(P: Palette): LayerSpecification[] {
  const text = { 'text-font': [FONT] as string[], 'text-field': name, 'text-max-width': 7, 'text-padding': 6 };
  const roadW = (a: number, b: number) => ['interpolate', ['exponential', 1.6], ['zoom'], 5, a, 15, b] as never;
  return [
    {
      id: 'ofm-landcover', type: 'fill', source: SRC, 'source-layer': 'landcover', minzoom: 3,
      filter: ['in', ['get', 'class'], ['literal', ['wood', 'grass', 'wetland']]],
      paint: { 'fill-color': P.green, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 3, 0, 4, 0.9] as never },
    },
    {
      id: 'ofm-ice', type: 'fill', source: SRC, 'source-layer': 'landcover', minzoom: 3,
      filter: ['==', ['get', 'class'], 'ice'],
      paint: { 'fill-color': P.halo, 'fill-opacity': fade(3, 4) as never },
    },
    { id: 'ofm-water', type: 'fill', source: SRC, 'source-layer': 'water', minzoom: 3, paint: { 'fill-color': P.sea, 'fill-opacity': fade(3, 4.5) as never, 'fill-antialias': true } },
    { id: 'ofm-park', type: 'fill', source: SRC, 'source-layer': 'park', minzoom: 5, paint: { 'fill-color': P.green, 'fill-opacity': fade(5, 7) as never } },
    { id: 'ofm-residential', type: 'fill', source: SRC, 'source-layer': 'landuse', filter: ['==', ['get', 'class'], 'residential'], minzoom: 6, paint: { 'fill-color': P.border, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 6, 0, 9, 0.35] as never } },
    { id: 'ofm-building', type: 'fill', source: SRC, 'source-layer': 'building', minzoom: 12, paint: { 'fill-color': P.border, 'fill-opacity': fade(12, 14) as never } },
    { id: 'ofm-waterway', type: 'line', source: SRC, 'source-layer': 'waterway', minzoom: 8, paint: { 'line-color': P.sea, 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.5, 14, 2] as never } },
    {
      id: 'ofm-road-minor', type: 'line', source: SRC, 'source-layer': 'transportation', minzoom: 9,
      filter: ['in', ['get', 'class'], ['literal', ['minor', 'service', 'tertiary', 'secondary']]],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': P.road, 'line-width': roadW(0.3, 5), 'line-opacity': fade(9, 11) as never },
    },
    {
      id: 'ofm-road-major-case', type: 'line', source: SRC, 'source-layer': 'transportation', minzoom: 7,
      filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary']]],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': P.roadCase, 'line-width': roadW(1.2, 10), 'line-opacity': fade(7, 9) as never },
    },
    {
      id: 'ofm-road-major', type: 'line', source: SRC, 'source-layer': 'transportation', minzoom: 5,
      filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary']]],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': P.road, 'line-width': roadW(0.6, 8), 'line-opacity': fade(5, 7) as never },
    },
    {
      // Country borders from OpenStreetMap, taking over from the generalised Natural Earth ones.
      id: 'ofm-boundary', type: 'line', source: SRC, 'source-layer': 'boundary', minzoom: DETAIL_FROM,
      filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]],
      paint: { 'line-color': P.border, 'line-width': ['interpolate', ['linear'], ['zoom'], DETAIL_FROM, 0.6, 12, 1.4] as never, 'line-opacity': fade(DETAIL_FROM, DETAIL_AT) as never },
    },
    {
      id: 'ofm-road-name', type: 'symbol', source: SRC, 'source-layer': 'transportation_name', minzoom: 13,
      // main roads from 13, small streets and lanes only from 15.5
      filter: ['any', ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary', 'tertiary']]],
        ['all', ['>=', ['zoom'], 15.5], ['==', ['get', 'class'], 'minor']]],
      layout: { ...text, 'symbol-placement': 'line', 'text-size': ['interpolate', ['linear'], ['zoom'], 13, 10.5, 17, 13] as never, 'text-max-angle': 30, 'text-padding': 2 },
      paint: { 'text-color': P.tx2, 'text-halo-color': P.land, 'text-halo-width': 1.2, 'text-opacity': fade(13, 13.6) as never },
    },
    {
      id: 'ofm-park-name', type: 'symbol', source: SRC, 'source-layer': 'park', minzoom: 12.5,
      filter: ['==', ['geometry-type'], 'Point'],
      layout: { ...text, 'text-size': 11.5 },
      paint: { 'text-color': P.placeText, 'text-halo-color': P.land, 'text-halo-width': 1, 'text-opacity': fade(12.5, 13.2) as never },
    },
    {
      // oceans from the whole-world view, seas and lakes from zoom 3
      id: 'ofm-water-name', type: 'symbol', source: SRC, 'source-layer': 'water_name',
      filter: ['any', ['==', ['get', 'class'], 'ocean'], ['>=', ['zoom'], 3]],
      layout: { ...text, 'text-size': 11, 'text-letter-spacing': 0.06 },
      paint: { 'text-color': P.waterText, 'text-halo-color': P.sea, 'text-halo-width': 1 },
    },
    {
      id: 'ofm-place-city', type: 'symbol', source: SRC, 'source-layer': 'place', minzoom: 4,
      filter: ['in', ['get', 'class'], ['literal', ['city']]],
      layout: { ...text, 'text-font': [FONT_SEMIBOLD], 'text-size': ['interpolate', ['linear'], ['zoom'], 4, 10.5, 8, 15] as never },
      paint: { 'text-color': P.ink, 'text-halo-color': P.halo, 'text-halo-width': 1.4, 'text-opacity': fade(4, 4.8) as never },
    },
    {
      id: 'ofm-place-town', type: 'symbol', source: SRC, 'source-layer': 'place', minzoom: 6,
      filter: ['any', ['==', ['get', 'class'], 'town'], ['all', ['>=', ['zoom'], 10], ['in', ['get', 'class'], ['literal', ['suburb', 'island']]]],
        ['all', ['>=', ['zoom'], 12.5], ['in', ['get', 'class'], ['literal', ['village', 'neighbourhood', 'hamlet', 'quarter']]]]],
      layout: { ...text, 'text-size': ['interpolate', ['linear'], ['zoom'], 6, 10.5, 12, 13] as never },
      paint: { 'text-color': P.tx2, 'text-halo-color': P.halo, 'text-halo-width': 1.2, 'text-opacity': fade(6, 7) as never },
    },
  ];
}

/** Paint that follows the theme: [layer, property, value]. */
export function tilePaint(P: Palette): [string, string, unknown][] {
  return [
    ['ofm-landcover', 'fill-color', P.green],
    ['ofm-ice', 'fill-color', P.halo],
    ['ofm-water', 'fill-color', P.sea],
    ['ofm-park', 'fill-color', P.green],
    ['ofm-residential', 'fill-color', P.border],
    ['ofm-building', 'fill-color', P.border],
    ['ofm-waterway', 'line-color', P.sea],
    ['ofm-road-minor', 'line-color', P.road],
    ['ofm-road-major-case', 'line-color', P.roadCase],
    ['ofm-road-major', 'line-color', P.road],
    ['ofm-boundary', 'line-color', P.border],
    ['ofm-road-name', 'text-color', P.tx2],
    ['ofm-road-name', 'text-halo-color', P.land],
    ['ofm-park-name', 'text-color', P.placeText],
    ['ofm-park-name', 'text-halo-color', P.land],
    ['onames', 'text-color', P.waterText],
    ['ofm-water-name', 'text-color', P.waterText],
    ['ofm-water-name', 'text-halo-color', P.sea],
    ['ofm-place-city', 'text-color', P.ink],
    ['ofm-place-city', 'text-halo-color', P.halo],
    ['ofm-place-town', 'text-color', P.tx2],
    ['ofm-place-town', 'text-halo-color', P.halo],
  ];
}

/** The oceans' names for the zoomed-out map, placed by hand (the tiles carry no ocean labels). */
export const OCEANS: FeatureCollection<Point> = {
  type: 'FeatureCollection',
  features: ([
    ['Atlantic Ocean', -38, 26], ['Atlantic Ocean', -18, -22], ['Pacific Ocean', -142, 8],
    ['Pacific Ocean', -118, -28], ['Indian Ocean', 78, -18], ['Southern Ocean', 30, -58], ['Arctic Ocean', 10, 80],
  ] as const).map(([name, lon, lat]) => ({ type: 'Feature', properties: { name }, geometry: { type: 'Point', coordinates: [lon, lat] } })),
};

/** The ocean names: up to zoom 4, then the tiles' seas and bays take over. */
export function oceanLayer(P: Palette): LayerSpecification {
  return {
    id: 'onames', type: 'symbol', source: 'oceans', maxzoom: 4.5,
    layout: { 'text-field': ['get', 'name'], 'text-font': [FONT], 'text-size': ['interpolate', ['linear'], ['zoom'], 1, 10.5, 4, 13] as never, 'text-letter-spacing': 0.04, 'text-max-width': 6 },
    paint: { 'text-color': P.waterText, 'text-opacity': ['interpolate', ['linear'], ['zoom'], 3.6, 1, 4.4, 0] as never },
  };
}
