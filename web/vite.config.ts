/// <reference types="vitest/config" />
import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { API_ORIGIN_TOKEN, apiOrigin, headersFor, parseHeaders, renderHeaders } from './scripts/pages-headers';

/**
 * dist/_headers with the API origin of this build in its Content-Security-Policy, and the
 * same headers on `vite preview` (the server the Playwright run uses), so the e2e runs
 * under the policy Cloudflare Pages serves.
 */
function pagesHeaders(): Plugin {
  let outDir = 'dist';
  let origin = '';
  return {
    name: 'rp-pages-headers',
    configResolved(c) {
      outDir = resolve(c.root, c.build.outDir);
      const env = loadEnv(c.mode, c.envDir || c.root, 'VITE_');
      origin = apiOrigin(process.env.VITE_API_URL || env.VITE_API_URL || process.env.VITE_API_BASE_URL || env.VITE_API_BASE_URL);
    },
    closeBundle() {
      const file = resolve(outDir, '_headers');
      if (!existsSync(file)) return;
      const out = renderHeaders(readFileSync(file, 'utf8'), origin);
      if (out.includes(API_ORIGIN_TOKEN)) throw new Error('dist/_headers still has the API origin placeholder');
      writeFileSync(file, out);
    },
    configurePreviewServer(server) {
      const file = resolve(server.config.root, server.config.build.outDir, '_headers');
      if (!existsSync(file)) return;
      const rules = parseHeaders(readFileSync(file, 'utf8'));
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '/').split('?')[0];
        for (const [k, v] of Object.entries(headersFor(rules, path))) res.setHeader(k, v);
        next();
      });
    },
  };
}

// The gazetteer's and the sea lanes' URLs carry a hash of their files (src/map/geo.ts,
// src/map/lanes.ts), so a release with new port names, positions or lanes is never masked by
// a copy cached under the same URL.
const mapDataVersion = createHash('sha256')
  .update(['centroids.json', 'ports.json', 'lanes.json'].map((f) => readFileSync(new URL(`./public/map/${f}`, import.meta.url))).join('\n'))
  .digest('hex')
  .slice(0, 12);

// Cloudflare Pages serves static files before _redirects, so the public landing pages must
// occupy dist/index.html and dist/es/index.html directly while the React SPA shell lives at
// dist/app.html (and each static app route's .html file for Pretty URLs).
const APP_ROUTES = ['app', '404', 'sign-in', 'sign-up', 'dashboard', 'connect', 'register', 'risks', 'scenarios', 'executive'];

function landingPages(): Plugin {
  let outDir = 'dist';
  const devPages = new Map([
    ['/', '/landing/index.html'],
    ['/es', '/landing/es/index.html'],
    ['/es/', '/landing/es/index.html'],
  ]);
  return {
    name: 'rp-landing-pages',
    configResolved(c) {
      outDir = resolve(c.root, c.build.outDir);
    },
    closeBundle() {
      const indexFile = resolve(outDir, 'index.html');
      const landingEn = resolve(outDir, 'landing/index.html');
      const landingEs = resolve(outDir, 'landing/es/index.html');
      if (!existsSync(indexFile) || !existsSync(landingEn)) return;
      const appHtml = readFileSync(indexFile, 'utf8');
      for (const route of APP_ROUTES) writeFileSync(resolve(outDir, `${route}.html`), appHtml);
      renameSync(landingEn, indexFile);
      if (existsSync(landingEs)) {
        mkdirSync(resolve(outDir, 'es'), { recursive: true });
        renameSync(landingEs, resolve(outDir, 'es/index.html'));
        rmSync(resolve(outDir, 'landing/es'), { recursive: true, force: true });
      }
    },
    configureServer(server) {
      server.middlewares.use((req: IncomingMessage, _res: ServerResponse, next: () => void) => {
        const url = new URL(req.url ?? '/', 'http://localhost');
        const page = devPages.get(url.pathname);
        if (page) req.url = page + url.search;
        next();
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use((req: IncomingMessage, _res: ServerResponse, next: () => void) => {
        const url = new URL(req.url ?? '/', 'http://localhost');
        const p = url.pathname;
        if (p === '/es') {
          req.url = '/es/index.html' + url.search;
        } else if (p !== '/' && p !== '/es/' && !/\.[^/]+$/.test(p)) {
          req.url = '/app.html' + url.search;
        }
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), landingPages(), pagesHeaders()],
  define: { __MAP_DATA_VERSION__: JSON.stringify(mapDataVersion) },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 1100,
    rollupOptions: {
      output: {
        // MapLibre is most of the bytes and changes rarely: keep it in its own chunk so
        // app releases don't invalidate it in the browser cache.
        manualChunks: (id) => (id.includes('node_modules/maplibre-gl') ? 'maplibre' : undefined),
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/unit/**/*.test.{ts,tsx}'],
    css: false,
    env: { VITE_API_URL: 'http://api.test' },
  },
});
