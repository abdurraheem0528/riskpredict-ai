// Opens a PDF with pdf.js (loaded only when there is one to show, as lib/pages.ts does) and
// draws its pages one at a time, so the person sees the document itself and not a picture of it.
export type Pdf = {
  pages: number;
  /** A page's height for a width of 1. */
  ratio: (n: number) => Promise<number>;
  /** Draws page `n` to `canvas`, `width` CSS pixels wide, sharp on this screen. */
  draw: (n: number, canvas: HTMLCanvasElement, width: number) => Promise<void>;
  /** The words on page `n`, for people who listen to it. */
  text: (n: number) => Promise<string>;
  close: () => void;
};

/** iOS refuses a canvas of more than about 16 million pixels; half of that is still sharp. */
const MOST_PIXELS = 8_000_000;

export async function openPdf(file: Blob): Promise<Pdf> {
  const [pdfjs, worker] = await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.min.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const doc = await task.promise;
  return {
    pages: doc.numPages,
    ratio: async (n) => {
      const v = (await doc.getPage(n)).getViewport({ scale: 1 });
      return v.height / v.width;
    },
    draw: async (n, canvas, width) => {
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const sharp = Math.min(Math.max(window.devicePixelRatio || 1, 1), 3);
      const scale = Math.min((width * sharp) / base.width, Math.sqrt(MOST_PIXELS / (base.width * base.height)));
      const viewport = page.getViewport({ scale });
      // Drawn aside, then shown at once: a page never flashes while it is drawn again.
      const sheet = document.createElement('canvas');
      sheet.width = Math.round(viewport.width);
      sheet.height = Math.round(viewport.height);
      const ctx = sheet.getContext('2d');
      if (!ctx) throw new Error('This browser cannot draw the page.');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, sheet.width, sheet.height);
      await page.render({ canvas: sheet, canvasContext: ctx, viewport }).promise;
      canvas.width = sheet.width;
      canvas.height = sheet.height;
      canvas.getContext('2d')?.drawImage(sheet, 0, 0);
      page.cleanup();
    },
    text: async (n) => {
      const { items } = await (await doc.getPage(n)).getTextContent();
      return items.map((i) => ('str' in i ? i.str + (i.hasEOL ? '\n' : ' ') : '')).join('').replace(/[ \t]+/g, ' ').trim();
    },
    close: () => void task.destroy(),
  };
}
