/// <reference types="vitest/config" />
import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

// Static HTML entrypoints emitted for Cloudflare Pages so `/` and `/es/` serve the static
// marketing pages directly while extensionless SPA routes serve the React dashboard bundle.
const APP_ROUTES = [
  'app',
  '404',
  'sign-in',
  'sign-up',
  'forgot-password',
  'dashboard',
  'agent',
  'connect',
  'register',
  'risks',
  'scenarios',
  'executive',
  'compliance',
  'admin',
] as const;

function landingPages(): Plugin {
  let outDir = 'dist';
  const devPages = new Map([
    ['/', '/landing/index.html'],
    ['/es', '/landing/es/index.html'],
    ['/es/', '/landing/es/index.html'],
  ]);
  function devRewrite(req: IncomingMessage, _res: ServerResponse, next: () => void) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const page = devPages.get(url.pathname);
    if (page) req.url = page + url.search;
    next();
  }
  function previewRewrite(req: IncomingMessage, _res: ServerResponse, next: () => void) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const p = url.pathname;
    if (p === '/' || p === '/index.html') {
      req.url = '/index.html' + url.search;
    } else if (p === '/es' || p === '/es/') {
      req.url = '/es/index.html' + url.search;
    } else if (!/\.[^/]+$/.test(p)) {
      req.url = '/app.html' + url.search;
    }
    next();
  }
  return {
    name: 'rp-landing-pages',
    configResolved(c) {
      outDir = resolve(c.root, c.build.outDir);
    },
    closeBundle() {
      const builtIndex = resolve(outDir, 'index.html');
      if (!existsSync(builtIndex)) return;
      const spaHtml = readFileSync(builtIndex, 'utf8');
      for (const route of APP_ROUTES) {
        writeFileSync(resolve(outDir, `${route}.html`), spaHtml);
      }
      const enLanding = resolve(outDir, 'landing/index.html');
      if (existsSync(enLanding)) {
        copyFileSync(enLanding, builtIndex);
      }
      const esLanding = resolve(outDir, 'landing/es/index.html');
      if (existsSync(esLanding)) {
        mkdirSync(resolve(outDir, 'es'), { recursive: true });
        copyFileSync(esLanding, resolve(outDir, 'es/index.html'));
      }
    },
    configureServer(server) {
      server.middlewares.use(devRewrite);
    },
    configurePreviewServer(server) {
      server.middlewares.use(previewRewrite);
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
