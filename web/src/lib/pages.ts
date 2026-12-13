// Turns an uploaded invoice or purchase order into page images the API's vision model can
// read: a PDF's pages are drawn with pdf.js (loaded only when a PDF is picked, so the rest of
// the app never downloads it), a photo is shrunk. Every page becomes a JPEG data URL, at most
// 1600 px on its long side and under the API's 1.5 MB per image.

export const MAX_PAGES_PER_FILE = 6;
const LONG_SIDE = 1600;
const MAX_IMAGE_BYTES = 1_500_000;

export type RenderedFile = {
  name: string;
  /** JPEG data URLs, first page first. */
  pages: string[];
  /** Pages in the file; more than `pages.length` when only the first ones were drawn. */
  total: number;
};

export class UnreadableFile extends Error {}

export const isPdf = (f: File) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
export const isImage = (f: File) => /^image\/(jpeg|png|webp|heic|heif)$/.test(f.type) || /\.(jpe?g|png|webp)$/i.test(f.name);

/** Bytes a base64 data URL decodes to. */
export const dataUrlBytes = (url: string) => Math.floor(((url.length - url.indexOf(',') - 1) * 3) / 4);

function toJpeg(canvas: HTMLCanvasElement): string {
  for (const q of [0.82, 0.7, 0.55, 0.4]) {
    const url = canvas.toDataURL('image/jpeg', q);
    if (dataUrlBytes(url) <= MAX_IMAGE_BYTES) return url;
  }
  throw new UnreadableFile('This page is too detailed to send. Try a smaller scan.');
}

function canvasFor(w: number, h: number) {
  const k = Math.min(1, LONG_SIDE / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * k));
  c.height = Math.max(1, Math.round(h * k));
  const ctx = c.getContext('2d');
  if (!ctx) throw new UnreadableFile('This browser cannot draw the page.');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, c.width, c.height);
  return { c, ctx, k };
}

async function renderImage(file: File): Promise<RenderedFile> {
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file);
  } catch {
    throw new UnreadableFile('This photo could not be opened. Use a JPEG or PNG.');
  }
  const { c, ctx } = canvasFor(bmp.width, bmp.height);
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return { name: file.name, pages: [toJpeg(c)], total: 1 };
}

async function renderPdf(file: File, maxPages: number): Promise<RenderedFile> {
  const [pdfjs, worker] = await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.min.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  let doc;
  try {
    doc = await task.promise;
  } catch (e) {
    const locked = e instanceof Error && e.name === 'PasswordException';
    throw new UnreadableFile(locked ? 'This PDF has a password. Save it without one and add it again.' : 'This PDF could not be opened.');
  }
  try {
    const pages: string[] = [];
    const n = Math.min(doc.numPages, maxPages);
    for (let i = 1; i <= n; i++) {
      const page = await doc.getPage(i);
      const base = page.getViewport({ scale: 1 });
      const { c, ctx, k } = canvasFor(base.width * 2, base.height * 2);
      await page.render({ canvas: c, canvasContext: ctx, viewport: page.getViewport({ scale: 2 * k }) }).promise;
      pages.push(toJpeg(c));
      page.cleanup();
    }
    return { name: file.name, pages, total: doc.numPages };
  } finally {
    void task.destroy();
  }
}

/** The file's pages as JPEG data URLs, or `UnreadableFile` with a sentence to show. */
export async function renderFile(file: File, maxPages = MAX_PAGES_PER_FILE): Promise<RenderedFile> {
  if (isPdf(file)) return renderPdf(file, maxPages);
  if (isImage(file)) return renderImage(file);
  throw new UnreadableFile('Add a PDF or a photo here. Spreadsheets go under Supplier list.');
}
