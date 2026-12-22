// A document as it will be printed or shown: its PDF, drawn page by page as you scroll. Used
// beside the list of documents, and over a channel for one that was shared there.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { fetchFile } from '../api';
import { IconBtn, Spin, Trouble, scrollerOf } from './kit';
import { openPdf, type Pdf } from './pdf';
import './preview.css';

/** A version never changes, so its file is fetched once. */
const useFile = (ws: string, path: string | null) => useQuery<Blob>({
  queryKey: [ws, 'agent-file', path], enabled: !!path, staleTime: Infinity, gcTime: 10 * 60_000,
  // The pages that were there stay until the new version's arrive.
  placeholderData: keepPreviousData,
  queryFn: ({ signal }) => fetchFile(ws, path!, signal).then((f) => f.blob),
});

const ZOOMS = [1, 1.5, 2, 3];
/**
 * The pages at `path` (a PDF). `wait` is what to say while it is being made or fetched, `off`
 * the download to offer when it cannot be shown. `path` null means there is no PDF of it.
 */
export function Preview({ ws, path, title, wait, busy, off, instead }: { ws: string; path: string | null; title: string; wait: string; busy?: boolean; off?: ReactNode; instead?: ReactNode }) {
  const file = useFile(ws, path);
  const [pdf, setPdf] = useState<{ of: Blob; doc: Pdf; ratio: number } | null>(null);
  const [bad, setBad] = useState<{ of: Blob; error: unknown } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [page, setPage] = useState(1);
  const area = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);

  useEffect(() => {
    const of = file.data;
    if (!of) return;
    let doc: Pdf | null = null;
    let left = false;
    openPdf(of).then(async (d) => {
      doc = d;
      const ratio = await d.ratio(1);
      if (left) return d.close();
      setPdf({ of, doc: d, ratio });
      setPage(1);
    }).catch((error: unknown) => { if (!left) setBad({ of, error }); });
    return () => {
      left = true;
      doc?.close();
      setPdf((p) => (p?.of === of ? null : p));
    };
  }, [file.data]);

  // The room for a page: measured, then again a moment after the window stops changing.
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const measure = () => setRoom(el.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    let t: ReturnType<typeof setTimeout>;
    const seen = new ResizeObserver(() => { clearTimeout(t); t = setTimeout(measure, 120); });
    seen.observe(el);
    return () => { clearTimeout(t); seen.disconnect(); };
  }, []);

  const shown = pdf && pdf.of === file.data ? pdf : null;
  const failed = file.error ?? (bad && bad.of === file.data ? bad.error : null);
  const pad = room < 600 ? 12 : 28;
  const most = shown && shown.ratio < 1 ? 1120 : 820;
  const width = Math.round(Math.max(200, Math.min(room - pad * 2, most)) * zoom);
  // The page in the middle of what is seen. On a phone the whole screen scrolls, not the preview.
  const onScroll = useCallback(() => {
    const el = area.current;
    if (!el) return;
    const seen = el.getBoundingClientRect();
    const middle = (Math.max(seen.top, 0) + Math.min(seen.bottom, window.innerHeight)) / 2;
    const pages = [...el.querySelectorAll('.pv-page')];
    const at = pages.findIndex((p) => p.getBoundingClientRect().bottom > middle);
    setPage(at < 0 ? pages.length : at + 1);
  }, []);
  useEffect(() => {
    const outer = scrollerOf(area.current);
    outer?.addEventListener('scroll', onScroll, { passive: true });
    return () => outer?.removeEventListener('scroll', onScroll);
  }, [onScroll]);
  const step = (by: number) => {
    const el = area.current;
    const next = ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, ZOOMS.indexOf(zoom) + by))];
    if (!el || next === zoom) return;
    const [x, y] = [(el.scrollLeft + el.clientWidth / 2) / zoom, (el.scrollTop + el.clientHeight / 2) / zoom];
    setZoom(next);
    // Keep the middle of what was shown in the middle.
    requestAnimationFrame(() => el.scrollTo?.(x * next - el.clientWidth / 2, y * next - el.clientHeight / 2));
  };

  return (
    <div className="pv">
      <div className="pv-area" ref={area} onScroll={onScroll} tabIndex={0} role="region" aria-label={`Preview of ${title}`}>
        {shown && !busy ? (
          <div className="pv-pages" style={{ padding: pad, gap: pad === 12 ? 12 : 20 }}>
            {Array.from({ length: shown.doc.pages }, (_, i) => <Page key={i} pdf={shown.doc} n={i + 1} width={width} first={shown.ratio} />)}
          </div>
        ) : failed && !busy ? (
          <Trouble error={path && file.isError ? failed : new Error()} title="The preview did not load" retry={() => { setBad(null); void file.refetch(); }} />
        ) : !path && !busy && instead ? (
          instead
        ) : !path && !busy ? (
          <div className="pv-none"><p>There is no preview of this one.</p>{off}</div>
        ) : (
          <div className="pv-pages" style={{ padding: pad }}>
            <div className="pv-page bone" style={{ width: Math.min(room - pad * 2, 820) || undefined }} role="status"><Spin size={18} /><p>{wait}</p></div>
          </div>
        )}
      </div>
      {shown && !busy && (
        <div className="pv-bar" role="group" aria-label="Page and zoom">
          <IconBtn name="minus" size={16} label="Smaller" disabled={zoom === 1} onClick={() => step(-1)} />
          <span>{page} of {shown.doc.pages}</span>
          <IconBtn name="plus" size={16} label="Larger" disabled={zoom === ZOOMS[ZOOMS.length - 1]} onClick={() => step(1)} />
        </div>
      )}
    </div>
  );
}

/** One page, drawn when it is about to be seen. Its room is kept, so the scroll never jumps. */
function Page({ pdf, n, width, first }: { pdf: Pdf; n: number; width: number; first: number }) {
  const box = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(n === 1);
  const [ratio, setRatio] = useState(first);
  const [text, setText] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (near || !box.current) return;
    if (typeof IntersectionObserver === 'undefined') return setNear(true);
    const seen = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) setNear(true); }, { rootMargin: '800px 0px' });
    seen.observe(box.current);
    return () => seen.disconnect();
  }, [near]);
  const draw = useCallback(async () => {
    try {
      setRatio(await pdf.ratio(n));
      if (canvas.current) await pdf.draw(n, canvas.current, width);
      setFailed(false);
    } catch {
      setFailed(true); // closed while drawing, or a page that cannot be drawn
    }
  }, [pdf, n, width]);
  useEffect(() => { if (near) void draw(); }, [near, draw]);
  useEffect(() => { if (near) pdf.text(n).then(setText, () => undefined); }, [near, pdf, n]);
  return (
    <section ref={box} className="pv-page" style={{ width, height: Math.round(width * ratio) }} aria-label={`Page ${n} of ${pdf.pages}`}>
      <canvas ref={canvas} aria-hidden="true" />
      {failed && !text && <p className="pv-bad">This page could not be drawn.</p>}
      <p className="vh">{text}</p>
    </section>
  );
}
