#!/usr/bin/env node
// Builds the satellite imagery for the globe in public/globe/ from NASA Earth Observatory.
// The output is committed, so CI and the site never fetch these at run time.
//
//   Blue Marble Next Generation, December 2004, topography and bathymetry, 5400×2700
//     → day.jpg (4096×2048, JPEG quality about 82, at most 1.6 MB)
//   Black Marble 2016, 0.1° (3600×1800) → night.jpg (4096×2048, at most 0.8 MB)
//   public/map/countries.geojson (Natural Earth land, already in the repo) → water.png
//     (4096×2048, 1-bit grey: white is water), so nothing more is downloaded for it
//
// Usage: node scripts/build-globe-data.mjs [--day path/to/world.topo.bathy.200412.3x5400x2700.jpg]
//                                          [--night path/to/BlackMarble_2016_01deg.jpg]
// Without the flags it downloads them from the URLs below, retrying a few times: NASA's servers
// can be slow. It never falls back to another copy of the images. Resizing and JPEG encoding
// run in Playwright's Chromium (already a dev dependency), so the script needs no image
// library; the PNG is written here with node:zlib.
/* global createImageBitmap, OffscreenCanvas -- these run in the browser page (page.evaluate) */
import { chromium } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, crc32 } from 'node:zlib';

// NASA moved Earth Observatory to science.nasa.gov in 2025; these are the image records' files.
export const DAY_URL =
  'https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-topography-bathymetry/december/world.topo.bathy.200412.3x5400x2700.jpg';
export const NIGHT_URL =
  'https://assets.science.nasa.gov/content/dam/science/esd/eo/images/imagerecords/144000/144898/BlackMarble_2016_01deg.jpg';

const W = 4096;
const H = 2048;
const LIMITS = { 'day.jpg': 1.6e6, 'night.jpg': 0.8e6, 'water.png': 150e3 };

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const out = join(root, 'globe');
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};

async function download(url, tries = 5) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (i >= tries) throw new Error(`${url}: ${e.message} after ${tries} tries. Not using another copy.`);
      const wait = 2000 * 2 ** (i - 1);
      console.warn(`${url}: ${e.message}; retrying in ${wait / 1000}s`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

async function source(flag, url) {
  const path = arg(flag);
  return path ? readFileSync(path) : download(url);
}

// A 1-bit greyscale PNG: one bit a pixel, rows padded to a byte, filter 0.
function png1(bits, w, h) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 1; // bit depth
  ihdr[9] = 0; // greyscale
  const stride = Math.ceil(w / 8);
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    const o = y * (stride + 1);
    for (let x = 0; x < w; x++) if (bits[y * w + x]) raw[o + 1 + (x >> 3)] |= 0x80 >> (x & 7);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const day = await source('--day', DAY_URL);
const night = await source('--night', NIGHT_URL);
const countries = JSON.parse(readFileSync(join(root, 'map', 'countries.geojson'), 'utf8'));

const browser = await chromium.launch();
const page = await browser.newPage();

// Resize with the browser's high-quality smoothing, then encode as JPEG at the highest quality
// from 0.82 down that fits the size limit.
async function jpeg(bytes, limit) {
  return page.evaluate(
    async ({ b64, w, h, limit }) => {
      const blob = await (await fetch(`data:image/jpeg;base64,${b64}`)).blob();
      const img = await createImageBitmap(blob);
      const c = new OffscreenCanvas(w, h);
      const g = c.getContext('2d');
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, 0, 0, w, h);
      for (let q = 0.82; ; q -= 0.02) {
        const out = await c.convertToBlob({ type: 'image/jpeg', quality: q });
        if (out.size <= limit || q < 0.6) {
          const buf = new Uint8Array(await out.arrayBuffer());
          let s = '';
          for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
          return { b64: btoa(s), q: Math.round(q * 100), src: [img.width, img.height] };
        }
      }
    },
    { b64: bytes.toString('base64'), w: W, h: H, limit },
  );
}

// Land filled in an equirectangular raster, each polygon on its own (even-odd, so a hole such
// as Lesotho in South Africa is cut and then filled by Lesotho's own polygon).
async function water() {
  const bits = await page.evaluate(
    ({ fc, w, h }) => {
      const c = new OffscreenCanvas(w, h);
      const g = c.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, w, h);
      g.fillStyle = '#000';
      const X = (lon) => ((lon + 180) / 360) * w;
      const Y = (lat) => ((90 - lat) / 180) * h;
      for (const f of fc.features) {
        const geom = f.geometry;
        if (!geom) continue;
        const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : [];
        for (const poly of polys) {
          g.beginPath();
          for (const ring of poly) {
            ring.forEach(([lon, lat], i) => (i ? g.lineTo(X(lon), Y(lat)) : g.moveTo(X(lon), Y(lat))));
            g.closePath();
          }
          g.fill('evenodd');
        }
      }
      const d = g.getImageData(0, 0, w, h).data;
      const bits = new Array(w * h);
      for (let i = 0; i < w * h; i++) bits[i] = d[i * 4] >= 128 ? 1 : 0;
      return bits;
    },
    { fc: countries, w: W, h: H },
  );
  return png1(bits, W, H);
}

mkdirSync(out, { recursive: true });
const files = {};
const d = await jpeg(day, LIMITS['day.jpg']);
files['day.jpg'] = { buf: Buffer.from(d.b64, 'base64'), note: `JPEG quality ${d.q}, from ${d.src.join('×')}` };
const n = await jpeg(night, LIMITS['night.jpg']);
files['night.jpg'] = { buf: Buffer.from(n.b64, 'base64'), note: `JPEG quality ${n.q}, from ${n.src.join('×')}` };
files['water.png'] = { buf: await water(), note: '1-bit grey PNG' };
await browser.close();

let bad = false;
for (const [name, { buf, note }] of Object.entries(files)) {
  writeFileSync(join(out, name), buf);
  const over = buf.length > LIMITS[name];
  bad ||= over;
  console.log(`${name.padEnd(10)} ${W}×${H}  ${(buf.length / 1024).toFixed(1).padStart(7)} KiB  ${note}${over ? '  OVER THE LIMIT' : ''}`);
}
const sha = (b) => createHash('sha256').update(b).digest('hex');
console.log(`sources: day ${day.length} bytes sha256 ${sha(day)}; night ${night.length} bytes sha256 ${sha(night)}`);
if (bad) process.exit(1);
