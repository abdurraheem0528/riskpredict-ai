// The one MapLibre map, full bleed under every screen. Screens add their layers as
// children (see layers.tsx). The base style is a globe (or flat, map controls) of Natural
// Earth countries served from /map/: sea, graticule, land, borders and coast, coloured
// from the theme's tokens and recoloured in place when the theme changes (no style
// reload). Street detail comes from OpenFreeMap tiles (see ./tiles); no keys or glyphs.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { FeatureCollection, MultiPolygon, Polygon } from 'geojson';
import type { GeoJSONSource, Map as MlMap, StyleSpecification } from 'maplibre-gl';
import { D2, reducedMotion } from '../lib/motion';
import { canonical, DASHBOARD_PATH } from '../lib/router';
import { onThemeChange, palette } from '../lib/theme';
import { allCentroids, loadGazetteer } from './geo';
import { FONT, addLabelImages, loadMapFonts } from './labels';
import { SLOTS, slotId } from './slots';
import { OCEANS, TILES_ATTRIBUTION, TILES_URL, oceanLayer, tileLayers, tilePaint } from './tiles';
import { IMAGERY_CREDIT, IMAGERY_LABEL_PAINT, basePaint, countryLabelPoints, graticule, imageryBase, seaPaint, skyFor, splitBorders, worldOnly } from './basemap';
import type { ImageryState } from './imagery';
import { getProjection, projectionSpec, subscribeProjection, type Projection } from './projection';
import { WORLD, fullDisc, getRamps, markLoaded, noteInput, projectionApplied, setSwitching, subscribeRamps, updateRamps } from './camera';

export { reducedMotion } from '../lib/motion';
export { moveTo, fitTo, sheetPadding } from './camera';

type Lib = typeof import('maplibre-gl');
type Ctx = { map: MlMap | null; lib: Lib | null; status: 'loading' | 'ready' | 'failed' };
const MapContext = createContext<Ctx>({ map: null, lib: null, status: 'loading' });
export const useMap = () => useContext(MapContext);

const EMPTY: FeatureCollection = { type: 'FeatureCollection', features: [] };

function style(proj: Projection): StyleSpecification {
  const P = palette();
  return {
    version: 8,
    projection: projectionSpec(proj),
    sky: skyFor(P),
    sources: {
      countries: { type: 'geojson', data: EMPTY, attribution: 'Natural Earth' },
      grat: { type: 'geojson', data: graticule() },
      ofm: { type: 'vector', url: TILES_URL, attribution: TILES_ATTRIBUTION },
      oceans: { type: 'geojson', data: OCEANS },
      borders: { type: 'geojson', data: EMPTY },
      coast: { type: 'geojson', data: EMPTY },
      // Country labels start at zoom 1.6; the imagery credit is independent of label visibility.
      clabels: { type: 'geojson', data: EMPTY },
    },
    layers: [
      { id: 'sea', type: 'background', paint: { 'background-color': seaPaint(P) as never } },
      {
        id: 'grat', type: 'line', source: 'grat',
        layout: { visibility: proj === 'globe' ? 'visible' : 'none' },
        paint: { 'line-color': P.grat, 'line-width': 0.6, 'line-opacity': ['interpolate', ['linear'], ['zoom'], 2.4, 1, 3.4, 0] },
      },
      { id: 'land', type: 'fill', source: 'countries', paint: { 'fill-color': P.land, 'fill-antialias': true } },
      ...tileLayers(P),
      oceanLayer(P),
      { id: 'borders', type: 'line', source: 'borders', paint: { 'line-color': P.border, 'line-width': 0.5, 'line-opacity': worldOnly(1) as never } },
      { id: 'coast', type: 'line', source: 'coast', paint: { 'line-color': P.coast, 'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.6, 5, 1], 'line-opacity': worldOnly(1) as never } },
      {
        id: 'clabels', type: 'symbol', source: 'clabels', minzoom: 1.6,
        layout: {
          visibility: 'none', 'text-field': ['get', 'name'], 'text-font': [FONT], 'text-max-width': 7, 'text-padding': 8,
          'text-size': ['interpolate', ['linear'], ['zoom'], 1.6, 9, 4, 11, 6, 13],
        },
        paint: { ...IMAGERY_LABEL_PAINT, 'text-opacity': worldOnly(1) as never },
      },
      {
        // Country names on the vector map, from the tiles: small spaced capitals, the largest
        // countries first (rank 1–2 when the whole world shows), giving way to city names.
        id: 'cnames', type: 'symbol', source: 'ofm', 'source-layer': 'place', maxzoom: 5.5,
        filter: ['all', ['==', ['get', 'class'], 'country'], ['<=', ['coalesce', ['get', 'rank'], 9], ['step', ['zoom'], 2, 2.3, 3, 3.3, 4, 4.3, 6]]],
        layout: {
          'text-field': ['coalesce', ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']], 'text-font': [FONT], 'text-transform': 'uppercase', 'text-letter-spacing': 0.1,
          'text-max-width': 8, 'text-padding': 10, 'text-size': ['interpolate', ['linear'], ['zoom'], 1, 9, 4, 11.5],
        },
        paint: {
          'text-color': P.placeText, 'text-halo-color': P.land, 'text-halo-width': 1,
          'text-opacity': ['interpolate', ['linear'], ['zoom'], 4.2, 1, 5, 0],
        },
      },
      // Empty marker layers that order everything added later (see SLOTS in ./slots).
      ...SLOTS.map((s) => ({ id: slotId(s), type: 'background' as const, layout: { visibility: 'none' as const } })),
    ],
  };
}

/** The view the overview's opening move starts from: the globe far out, turned a little west. */
export const WIDE_START = { center: [20, 22] as [number, number], zoom: 0.8 };
export { WORLD } from './camera';

/** The overview (signed in, on /dashboard or /register) opens wide, for the opening move. */
function opensOnOverview() {
  try {
    const p = canonical(window.location.pathname);
    return (p === DASHBOARD_PATH || p === '/register') && !!localStorage.getItem('rp.refresh');
  } catch {
    return false;
  }
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** True when WebGL runs on the CPU (SwiftShader, llvmpipe): no GPU to spend on MSAA. */
function softwareGl(): boolean {
  if (typeof WebGLRenderingContext === 'undefined') return false;
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    const name = gl && ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return /swiftshader|llvmpipe|softpipe|software/i.test(name);
  } catch {
    return false;
  }
}

/**
 * The map is the light vector map (OpenStreetMap detail from ./tiles) by default. The satellite
 * imagery is drawn only when asked for: `rp.imagery` = `on` in localStorage, or `?imagery=on`.
 */
function imageryOff(): boolean {
  try {
    const q = new URLSearchParams(window.location.search).get('imagery');
    if (q) return q !== 'on';
    return localStorage.getItem('rp.imagery') !== 'on';
  } catch {
    return false;
  }
}

/** Paint the last frame of the map into the snapshot canvas (drawn right after a render). */
function snapshot(map: MlMap, snap: HTMLCanvasElement): Promise<boolean> {
  return new Promise((res) => {
    let done = false;
    const t = setTimeout(() => {
      if (!done) {
        done = true;
        res(false);
      }
    }, 300);
    map.once('render', () => {
      if (done) return;
      done = true;
      clearTimeout(t);
      try {
        const c = map.getCanvas();
        snap.width = c.width;
        snap.height = c.height;
        const g = snap.getContext('2d');
        if (!g) return res(false);
        g.fillStyle = palette().space;
        g.fillRect(0, 0, c.width, c.height);
        g.drawImage(c, 0, 0);
        snap.classList.remove('out');
        snap.classList.add('on');
        res(true);
      } catch {
        res(false);
      }
    });
    map.triggerRepaint();
  });
}

export function MapRoot({ children, veil = false }: { children?: ReactNode; veil?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const snapRef = useRef<HTMLCanvasElement>(null);
  const [ctx, setCtx] = useState<Ctx>({ map: null, lib: null, status: 'loading' });

  useEffect(() => {
    let map: MlMap | null = null;
    let cancelled = false;
    const offs: (() => void)[] = [];
    void loadGazetteer().catch(() => undefined);
    import('maplibre-gl')
      .then((lib) => {
        if (cancelled || !ref.current) return;
        const el = ref.current;
        const proj = getProjection();
        const start = opensOnOverview() ? WIDE_START : proj === 'globe' ? fullDisc(el.clientWidth, el.clientHeight) : null;
        try {
          map = new lib.Map({
            container: el,
            style: style(proj),
            ...(start ? { center: start.center, zoom: start.zoom } : { bounds: WORLD, fitBoundsOptions: { padding: 0 } }),
            minZoom: 0.4,
            maxZoom: 17, // street level: the OpenFreeMap tiles (./tiles) carry the detail
            attributionControl: false,
            dragRotate: false,
            pitchWithRotate: false,
            touchPitch: false,
            renderWorldCopies: true,
            fadeDuration: 0,
            // Smooth globe edges where pixels are large; on high-density screens the edge is fine
            // without MSAA, and a software renderer cannot afford it.
            canvasContextAttributes: { antialias: (window.devicePixelRatio || 1) < 2 && !softwareGl() },
          });
        } catch {
          setCtx({ map: null, lib, status: 'failed' });
          return;
        }
        map.touchZoomRotate.disableRotation();
        map.keyboard.disableRotation();
        const m = map;
        // Imagery is a custom WebGL layer, not a MapLibre source. Tie its credit
        // to the layer state, even below the zoom where country labels appear.
        let credit = new lib.AttributionControl({ compact: false });
        let creditedImagery = false;
        m.addControl(credit);
        const updateImageryCredit = (on: boolean) => {
          if (creditedImagery === on || cancelled) return;
          creditedImagery = on;
          m.removeControl(credit);
          credit = new lib.AttributionControl({ compact: false, customAttribution: on ? IMAGERY_CREDIT : undefined });
          m.addControl(credit);
        };

        // Base geometry: land, and borders and coastlines split out of the same polygons.
        const countries = fetch('/map/countries.geojson').then((r) => (r.ok ? (r.json() as Promise<FeatureCollection<Polygon | MultiPolygon>>) : null)).catch(() => null);
        m.once('load', () => {
          void countries.then((fc) => {
            if (cancelled || !fc) return;
            const { borders, coast } = splitBorders(fc);
            (m.getSource('countries') as GeoJSONSource | undefined)?.setData(fc);
            (m.getSource('borders') as GeoJSONSource | undefined)?.setData(borders);
            (m.getSource('coast') as GeoJSONSource | undefined)?.setData(coast);
          });
        });

        // Labels are drawn by MapLibre from the Inter faces: wait for them (≤ 2.5 s).
        Promise.all([new Promise<void>((r) => m.once('load', () => r())), loadMapFonts()]).then(() => {
          if (cancelled) return;
          markLoaded(m);
          addLabelImages(m);
          updateRamps(m);
          zoomClasses();
          setCtx({ map: m, lib, status: 'ready' });
          startImagery();
        }, () => undefined);

        // Satellite imagery: its module and textures load once the vector globe has painted
        // (the first idle, or 1.5 s if the map is moving), so the first load is unchanged.
        let imagery: ImageryState | 'off' = imageryOff() ? 'off' : 'loading';
        el.setAttribute('data-imagery', imagery);
        const applyBase = () => {
          const on = imagery === 'on';
          for (const [layer, kind, prop, value] of imageryBase(on, palette(), have === 'globe')) {
            if (!m.getLayer(layer)) continue;
            if (kind === 'paint') m.setPaintProperty(layer, prop, value);
            else m.setLayoutProperty(layer, prop, value);
          }
        };
        const startImagery = () => {
          // The vector map's own label and border settings (the satellite view swaps them).
          applyBase();
          if (imagery === 'off') return;
          let started = false;
          const go = () => {
            if (started || cancelled) return;
            started = true;
            import('./imagery').then(({ createImagery }) => {
              if (cancelled) return;
              const im = createImagery(m, (s) => {
                imagery = s;
                updateImageryCredit(s === 'on');
                el.setAttribute('data-imagery', s);
                if (s !== 'on') return;
                const c = allCentroids();
                if (c) (m.getSource('clabels') as GeoJSONSource | undefined)?.setData(countryLabelPoints(c));
                applyBase();
              });
              m.addLayer(im.layer, m.getLayer('borders') ? 'borders' : undefined);
            }, () => {
              imagery = 'failed';
              el.setAttribute('data-imagery', 'failed');
            });
          };
          m.once('idle', go);
          setTimeout(go, 1500);
        };
        m.on('idle', () => el.setAttribute('data-map', 'idle'));
        // Idle rotation moves every frame and never lets the map idle: it does not count as moving.
        m.on('movestart', (e) => {
          if (!(e as { rpSpin?: boolean }).rpSpin) el.setAttribute('data-map', 'moving');
        });

        // Zoom bands for the HTML markers (pills and site labels, chokepoints, city labels).
        let zkey = '';
        const zoomClasses = () => {
          const z = m.getZoom(), T = getRamps();
          const k = `${z >= T.pill}${z >= T.dia}${z > T.label}`;
          if (k === zkey) return;
          zkey = k;
          el.classList.toggle('zp', z >= T.pill);
          el.classList.toggle('zd', z >= T.dia);
          el.classList.toggle('zl', z > T.label);
        };
        m.on('zoom', zoomClasses);
        offs.push(subscribeRamps(() => {
          zkey = '';
          zoomClasses();
        }));
        // The flat map never zooms out past the world filling the window's height (as Felt's does):
        // no empty bands above the Arctic or below Antarctica. The globe keeps the old floor.
        const floor = () => {
          const flat = m.getProjection()?.type !== 'globe';
          m.setMinZoom(flat ? Math.max(0.4, Math.log2(Math.max(el.clientHeight, 1) / 512) + 0.35) : 0.4);
        };
        floor();
        const onResize = () => {
          updateRamps(m);
          floor();
        };
        m.on('resize', onResize);

        // The street map's tiles: if they fail, the background stays the sea when zoomed in (it
        // turns to land only for the tiles' water to draw the sea on).
        let tilesOk = true;
        const onError = (e: { sourceId?: string }) => {
          if (e.sourceId !== 'ofm' || !tilesOk) return;
          tilesOk = false;
          if (m.getLayer('sea')) m.setPaintProperty('sea', 'background-color', seaPaint(palette(), false));
        };
        m.on('error', onError);
        offs.push(() => m.off('error', onError));

        // Theme: recolour the base layers and the sky in place.
        offs.push(onThemeChange(() => {
          const P = palette();
          for (const [layer, prop, value] of [...basePaint(P, tilesOk), ...tilePaint(P)]) if (m.getLayer(layer)) m.setPaintProperty(layer, prop, value);
          applyBase();
          m.setSky(skyFor(P));
          addLabelImages(m, true);
        }));

        // Any pointer, wheel, touch or key: stops idle rotation and cancels the opening move.
        const down = () => noteInput('down');
        const move = () => noteInput('move');
        for (const ev of ['pointerdown', 'wheel', 'touchstart'] as const) el.addEventListener(ev, down, { passive: true });
        el.addEventListener('pointermove', move, { passive: true });
        window.addEventListener('keydown', down);
        offs.push(() => {
          for (const ev of ['pointerdown', 'wheel', 'touchstart'] as const) el.removeEventListener(ev, down);
          el.removeEventListener('pointermove', move);
          window.removeEventListener('keydown', down);
        });

        // Globe ⇄ flat: a crossfade from a snapshot of the last frame.
        let busy = false;
        let want: Projection = proj;
        let have: Projection = proj;
        const apply = async () => {
          if (busy) return;
          busy = true;
          try {
            while (want !== have) {
              const next = want;
              setSwitching(true);
              const snap = snapRef.current;
              let shown = false;
              if (!reducedMotion() && !document.hidden && snap) {
                el.classList.add('zx'); // markers out first, so the snapshot has none
                await wait(60);
                shown = await snapshot(m, snap);
              }
              if (cancelled) return;
              m.setProjection(projectionSpec(next));
              if (m.getLayer('grat')) m.setLayoutProperty('grat', 'visibility', next === 'globe' && imagery !== 'on' ? 'visible' : 'none');
              have = next;
              updateRamps(m, next);
              projectionApplied(next);
              floor();
              if (shown && snap) {
                await new Promise<void>((r) => {
                  const t = setTimeout(r, 1200);
                  m.once('idle', () => {
                    clearTimeout(t);
                    r();
                  });
                });
                el.classList.remove('zx');
                snap.classList.add('out');
                await wait(D2 + 40);
                snap.classList.remove('on', 'out');
              }
              el.classList.remove('zx');
              setSwitching(false);
            }
          } finally {
            busy = false;
          }
        };
        offs.push(subscribeProjection(() => {
          want = getProjection();
          void apply();
        }));
      })
      .catch(() => setCtx((c) => ({ ...c, status: 'failed' })));
    return () => {
      cancelled = true;
      offs.forEach((f) => f());
      map?.remove();
    };
  }, []);

  return (
    <MapContext.Provider value={ctx}>
      <div ref={ref} className="mapbox" data-map="loading" aria-hidden="true" />
      <canvas ref={snapRef} className="mapsnap" aria-hidden="true" />
      {veil && <div className="veil" aria-hidden="true" />}
      {children}
    </MapContext.Provider>
  );
}
