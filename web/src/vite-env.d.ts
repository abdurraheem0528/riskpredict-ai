/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_API_URL?: string;
  readonly VITE_API_BASE_URL?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
/** Hash of public/map/{centroids,ports}.json, set by vite.config.ts. */
declare const __MAP_DATA_VERSION__: string;
/** pdf.js's legacy build, minified; its types are the unminified module's. */
declare module 'pdfjs-dist/legacy/build/pdf.min.mjs' {
  export * from 'pdfjs-dist/legacy/build/pdf.mjs';
}
