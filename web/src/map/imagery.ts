// Satellite imagery under the map's vector layers: NASA's Blue Marble by day and Black Marble
// by night (public/globe/, scripts/build-globe-data.mjs), lit per pixel from where the sun is
// now (lib/sun.ts). A MapLibre custom layer at the bottom of the layer bands, under the
// borders: a lon/lat sphere mesh projected with MapLibre's own shader prelude, so it follows
// the globe, the flat map and the switch between them.
//
// Loaded on demand (MapRoot imports this module after the map has painted), so the first
// load is unchanged. WebGL2 only: without it, or if the day texture fails, the layer draws
// nothing and the vector globe stays, with no error. No animation loop of its own: the
// layer draws when the map draws, and the sun's position is refreshed at most once a minute.
import type { CustomLayerInterface, CustomRenderMethodInput, Map as MlMap } from 'maplibre-gl';
import { subsolar, unit } from '../lib/sun';
import { tween, type Tween } from '../lib/motion';
import { worldShare } from './basemap';

export type ImageryState = 'loading' | 'on' | 'failed' | 'unsupported';

export const IMAGERY_ID = 'imagery';
const COLS = 128;
const ROWS = 64;
const FADE = 300;
const SUN_EVERY = 60_000;
const v = `?v=${__MAP_DATA_VERSION__}`;
const FILES = { day: `/globe/day.jpg${v}`, night: `/globe/night.jpg${v}`, water: `/globe/water.png${v}` };

const VERT = `
in vec2 a_lonlat;
uniform float u_wrap;
out vec2 v_lonlat;
vec2 merc(vec2 ll) {
  float s = sin(radians(clamp(ll.y, -85.0511, 85.0511)));
  return vec2((ll.x + 180.0) / 360.0 + u_wrap, 0.5 - log((1.0 + s) / (1.0 - s)) / (4.0 * PI));
}
void main() {
  v_lonlat = a_lonlat;
  vec2 m = merc(a_lonlat);
#ifdef GLOBE
  float lo = radians(a_lonlat.x), la = radians(a_lonlat.y);
  gl_Position = interpolateProjection(m, vec3(sin(lo) * cos(la), sin(la), cos(lo) * cos(la)), 0.0);
#else
  gl_Position = projectTile(m);
#endif
}`;

const FRAG = `#version 300 es
precision highp float;
in vec2 v_lonlat;
uniform sampler2D u_day;
uniform sampler2D u_night;
uniform sampler2D u_water;
uniform vec3 u_sun;
uniform vec4 u_cam;
uniform float u_opacity;
uniform float u_has_night;
uniform float u_has_water;
out vec4 frag;
void main() {
  float lo = radians(v_lonlat.x), la = radians(v_lonlat.y);
  vec3 n = vec3(cos(la) * cos(lo), cos(la) * sin(lo), sin(la));
  vec2 uv = vec2(v_lonlat.x / 360.0 + 0.5, 0.5 - v_lonlat.y / 180.0);
  // No seam at the antimeridian: take the smaller of the two u derivatives.
  float u2 = fract(uv.x + 0.5) - 0.5;
  vec2 dx = vec2(dFdx(uv.x), dFdx(uv.y)), dy = vec2(dFdy(uv.x), dFdy(uv.y));
  float dx2 = dFdx(u2), dy2 = dFdy(u2);
  if (abs(dx2) < abs(dx.x)) dx.x = dx2;
  if (abs(dy2) < abs(dy.x)) dy.x = dy2;
  vec3 day = textureGrad(u_day, uv, dx, dy).rgb;
  vec3 nit = textureGrad(u_night, uv, dx, dy).rgb * u_has_night;
  float wat = textureGrad(u_water, uv, dx, dy).r * u_has_water;

  bool globe = u_cam.w > 0.0;
  vec3 view = globe ? normalize(u_cam.xyz * u_cam.w - n) : n;
  vec3 h = normalize(u_sun + view);
  float mu = dot(n, u_sun);
  float dk = smoothstep(-0.09, 0.14, mu);
  day = pow(day, vec3(1.06));
  vec3 lit = day * (0.80 + 0.28 * clamp(mu, 0.0, 1.0));
  vec3 night = nit * 1.18 + day * vec3(0.05, 0.06, 0.085);
  vec3 col = mix(night, lit, dk);
  col += vec3(1.0, 0.97, 0.92) * pow(max(dot(n, h), 0.0), 400.0) * wat * dk * 0.12;
  col += vec3(0.20, 0.09, 0.03) * exp(-pow(mu / 0.07, 2.0)) * 0.22;
  if (globe) {
    float z = clamp(dot(n, view), 0.0, 1.0);
    float r = sqrt(1.0 - z * z);
    col = mix(col, vec3(0.42, 0.64, 1.0), pow(1.0 - z, 2.6) * 0.6 * mix(0.35, 1.0, dk));
    col *= 1.0 - 0.18 * pow(r, 6.0);
  }
  frag = vec4(col * u_opacity, u_opacity);
}`;

type Prog = { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> };
const UNIFORMS = [
  'u_projection_matrix', 'u_projection_tile_mercator_coords', 'u_projection_clipping_plane', 'u_projection_transition',
  'u_projection_fallback_matrix', 'u_wrap', 'u_day', 'u_night', 'u_water', 'u_sun', 'u_cam', 'u_opacity', 'u_has_night', 'u_has_water',
];

function compile(gl: WebGL2RenderingContext, prelude: string, define: string): Prog | null {
  const sh = (type: number, src: string) => {
    const s = gl.createShader(type);
    if (!s) return null;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
  };
  const vs = sh(gl.VERTEX_SHADER, `#version 300 es\nprecision highp float;\n${define}\n${prelude}\n${VERT}`);
  const fs = sh(gl.FRAGMENT_SHADER, FRAG);
  const p = gl.createProgram();
  if (!vs || !fs || !p) return null;
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.bindAttribLocation(p, 0, 'a_lonlat');
  gl.linkProgram(p);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return null;
  const u: Prog['u'] = {};
  for (const name of UNIFORMS) u[name] = gl.getUniformLocation(p, name);
  return { p, u };
}

/** The lon/lat grid: (COLS + 1) × (ROWS + 1) vertices, two triangles a quad. */
export function sphereMesh(cols = COLS, rows = ROWS): { pos: Float32Array; idx: Uint16Array } {
  const pos = new Float32Array((cols + 1) * (rows + 1) * 2);
  let k = 0;
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= cols; i++) {
      pos[k++] = -180 + (360 * i) / cols;
      pos[k++] = 90 - (180 * j) / rows;
    }
  }
  const idx = new Uint16Array(cols * rows * 6);
  k = 0;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const a = j * (cols + 1) + i, b = a + 1, c = a + cols + 1, d = c + 1;
      idx.set([a, c, b, b, c, d], k);
      k += 6;
    }
  }
  return { pos, idx };
}

async function bitmap(url: string, max: number, signal: AbortSignal): Promise<ImageBitmap> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const blob = await res.blob();
  // A GPU whose textures stop short of 4096 gets a smaller copy.
  const opts: ImageBitmapOptions = { imageOrientation: 'none', premultiplyAlpha: 'none', colorSpaceConversion: 'none' };
  return max >= 4096 ? createImageBitmap(blob, opts) : createImageBitmap(blob, { ...opts, resizeWidth: max, resizeHeight: max / 2, resizeQuality: 'high' });
}

export type Imagery = { layer: CustomLayerInterface; state: () => ImageryState; remove: () => void };

/**
 * The imagery layer for a map. `onState` hears 'loading', then 'on' once the day texture is up
 * (the crossfade starts then), or 'failed' / 'unsupported' (nothing is drawn).
 */
export function createImagery(map: MlMap, onState: (s: ImageryState) => void): Imagery {
  let gl: WebGL2RenderingContext | null = null;
  let state: ImageryState = 'loading';
  const progs = new Map<string, Prog | null>();
  let vao: WebGLVertexArrayObject | null = null;
  let count = 0;
  const tex: { day: WebGLTexture | null; night: WebGLTexture | null; water: WebGLTexture | null } = { day: null, night: null, water: null };
  let blank: WebGLTexture | null = null;
  let opacity = 0;
  let fade: Tween | null = null;
  let sun = unit(subsolar());
  let sunAt = Date.now();
  const abort = new AbortController();

  const set = (s: ImageryState) => {
    if (state === s) return;
    state = s;
    onState(s);
  };

  const upload = (img: ImageBitmap, kind: 'rgb' | 'red'): WebGLTexture | null => {
    if (!gl) return null;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    if (kind === 'rgb') gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, gl.RGB, gl.UNSIGNED_BYTE, img);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, img);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number));
    gl.bindTexture(gl.TEXTURE_2D, null);
    img.close();
    return t;
  };

  async function load() {
    if (!gl) return;
    const max = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE) as number);
    try {
      const day = await bitmap(FILES.day, max, abort.signal);
      if (abort.signal.aborted || !gl) return day.close();
      tex.day = upload(day, 'rgb');
      if (!tex.day || gl.getError() === gl.OUT_OF_MEMORY) throw new Error('texture');
    } catch {
      if (!abort.signal.aborted) set('failed');
      return;
    }
    set('on');
    // Crossfade from the vector globe (at once under reduced motion: `tween` jumps to the end).
    fade = tween(FADE, (p) => {
      opacity = p;
      map.triggerRepaint();
    });
    // Night lights and the water mask may come later; until then the night side is the dimmed day.
    for (const [k, kind] of [['night', 'rgb'], ['water', 'red']] as const) {
      bitmap(FILES[k], max, abort.signal).then(
        (img) => {
          if (abort.signal.aborted || !gl) return img.close();
          tex[k] = upload(img, kind);
          map.triggerRepaint();
        },
        () => undefined,
      );
    }
  }

  const layer: CustomLayerInterface = {
    id: IMAGERY_ID,
    type: 'custom',
    renderingMode: '2d',
    onAdd(_m, context) {
      if (typeof WebGL2RenderingContext === 'undefined' || !(context instanceof WebGL2RenderingContext)) {
        set('unsupported');
        return;
      }
      gl = context;
      const { pos, idx } = sphereMesh();
      count = idx.length;
      vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      const vb = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vb);
      gl.bufferData(gl.ARRAY_BUFFER, pos, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      const ib = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      blank = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, blank);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
      gl.bindTexture(gl.TEXTURE_2D, null);
      void load();
    },
    render(context, args: CustomRenderMethodInput) {
      // At 4096 px for the world (about 10 km a pixel) the imagery is blurred and its coasts sit
      // kilometres off when zoomed in: it fades out there and the street map shows instead.
      const shown = opacity * worldShare(map.getZoom());
      if (!gl || context !== gl || !tex.day || shown <= 0 || !vao) return;
      const key = args.shaderData.variantName;
      if (!progs.has(key)) progs.set(key, compile(gl, args.shaderData.vertexShaderPrelude, args.shaderData.define));
      const prog = progs.get(key);
      if (!prog) return;
      const now = Date.now();
      if (now - sunAt >= SUN_EVERY) {
        sun = unit(subsolar(now));
        sunAt = now;
      }
      const P = args.defaultProjectionData;
      const globe = args.shaderData.define.includes('GLOBE');
      const u = prog.u;
      gl.useProgram(prog.p);
      gl.uniformMatrix4fv(u.u_projection_matrix, false, P.mainMatrix as Float32Array);
      gl.uniform4f(u.u_projection_tile_mercator_coords, ...(P.tileMercatorCoords as [number, number, number, number]));
      gl.uniform4f(u.u_projection_clipping_plane, ...(P.clippingPlane as [number, number, number, number]));
      gl.uniform1f(u.u_projection_transition, P.projectionTransition);
      gl.uniformMatrix4fv(u.u_projection_fallback_matrix, false, P.fallbackMatrix as Float32Array);
      gl.uniform3f(u.u_sun, sun[0], sun[1], sun[2]);
      gl.uniform4fv(u.u_cam, camera(map, globe));
      gl.uniform1f(u.u_opacity, shown);
      gl.uniform1f(u.u_has_night, tex.night ? 1 : 0);
      gl.uniform1f(u.u_has_water, tex.water ? 1 : 0);
      const bind = (unitNo: number, t: WebGLTexture | null, name: string) => {
        gl!.activeTexture(gl!.TEXTURE0 + unitNo);
        gl!.bindTexture(gl!.TEXTURE_2D, t ?? blank);
        gl!.uniform1i(u[name], unitNo);
      };
      bind(0, tex.day, 'u_day');
      bind(1, tex.night, 'u_night');
      bind(2, tex.water, 'u_water');
      gl.bindVertexArray(vao);
      for (const w of globe ? [0] : wraps(map)) {
        gl.uniform1f(u.u_wrap, w);
        gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, 0);
      }
      gl.bindVertexArray(null);
      for (const i of [2, 1, 0]) {
        gl.activeTexture(gl.TEXTURE0 + i);
        gl.bindTexture(gl.TEXTURE_2D, null);
      }
    },
    onRemove() {
      abort.abort();
      fade?.cancel();
      if (gl) {
        for (const t of [tex.day, tex.night, tex.water, blank]) if (t) gl.deleteTexture(t);
        for (const p of progs.values()) if (p) gl.deleteProgram(p.p);
        if (vao) gl.deleteVertexArray(vao);
      }
      gl = null;
    },
  };

  return {
    layer,
    state: () => state,
    remove: () => {
      if (map.getLayer(IMAGERY_ID)) map.removeLayer(IMAGERY_ID);
    },
  };
}

/** The flat map's world copies on screen, as mercator x offsets. */
function wraps(map: MlMap): number[] {
  const b = map.getBounds();
  const from = Math.floor((b.getWest() + 180) / 360);
  const to = Math.floor((b.getEast() + 180) / 360);
  const out: number[] = [];
  for (let w = Math.max(from, -3); w <= Math.min(to, 3); w++) out.push(w);
  return out;
}

/**
 * Where the camera is, for the globe's view vector: the unit vector of the map's centre and
 * the camera's distance from the globe's centre in globe radii (the map has no pitch).
 * `w` is 0 for the flat map.
 */
function camera(map: MlMap, globe: boolean): [number, number, number, number] {
  if (!globe) return [0, 0, 1, 0];
  const c = map.getCenter();
  const tr = (map as unknown as { transform: { cameraToCenterDistance: number; worldSize: number } }).transform;
  const radiusPx = tr.worldSize / (2 * Math.PI) / Math.cos((c.lat * Math.PI) / 180);
  const d = 1 + tr.cameraToCenterDistance / radiusPx;
  const [x, y, z] = unit([c.lng, c.lat]);
  return [x, y, z, d];
}
