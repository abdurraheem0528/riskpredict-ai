// "Export brief" in the top bar: today's briefing as a plain-text file the person can attach,
// print or paste. Built from the briefing the assistant shows (GET /v1/assistant/briefing):
// its headline and text, then the top stories with the engine's scores. Nothing is sent anywhere.
import type { QueryClient } from '@tanstack/react-query';
import { api, unwrap } from '../api/client';
import { wsh } from '../api/workspace';
import { scoreText } from '../lib/format';

type Briefing = Awaited<ReturnType<typeof fetchBriefing>>;
export type ManagerExportFormat = 'pdf' | 'csv' | 'slides';

function fetchBriefing(ws: string) {
  return unwrap(api.GET('/v1/assistant/briefing', { params: { header: wsh(ws) } }));
}

/** The brief's text: headline, summary, then one line per top story. */
export function briefText(workspace: string, b: Briefing, now = new Date()): string {
  const day = now.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const lines = [`${workspace}: risk brief, ${day}`, '', b.headline, '', b.text.trim()];
  const stories = b.cards.flatMap((c) => (c.kind === 'risks' ? c.items : []));
  if (stories.length) {
    lines.push('', 'Top risks');
    for (const s of stories) {
      const where = s.place ? ` in ${s.place}` : '';
      lines.push(`- ${s.title}${where}: ${scoreText(s.score)} of 100 (${s.level}), ${s.category_name}`);
    }
  }
  lines.push('', 'Scores come from RiskPredict. Generated ' + new Date(b.generated_at).toUTCString() + '.');
  return lines.join('\n') + '\n';
}

/** A CSV is only data, even when a workspace field begins with a spreadsheet formula. */
function csvCell(raw: string | number) {
  const s = String(raw);
  const safe = typeof raw === 'string' && /^[\s\uFEFF]*[=+@-]|^[\t\r]/.test(s) ? "'" + s : s;
  return '"' + safe.replace(/"/g, '""') + '"';
}

export function briefCsv(b: Briefing): string {
  const rows: (string | number)[][] = [['Risk', 'Place', 'Score out of 100', 'Level', 'Category']];
  for (const card of b.cards) {
    if (card.kind !== 'risks') continue;
    for (const risk of card.items) rows.push([risk.title, risk.place ?? '', risk.score ?? '', risk.level, risk.category_name]);
  }
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** A standalone, script-free HTML slide deck, with no remote assets or user-supplied markup. */
export function briefSlides(workspace: string, b: Briefing): string {
  const deck = document.implementation.createHTMLDocument(`${workspace} risk brief`);
  deck.documentElement.lang = 'en';
  const style = deck.createElement('style');
  style.textContent = 'body{margin:0;background:#17181b;color:#fff;font:1.15rem/1.5 system-ui,sans-serif;scroll-snap-type:y mandatory}section{min-height:100vh;padding:clamp(1.5rem,8vw,7rem);box-sizing:border-box;display:grid;align-content:center;scroll-snap-align:start}h1{font-size:clamp(2rem,6vw,5rem);line-height:1.15;margin:0 0 .5em}p,li{max-width:68ch;white-space:pre-wrap}@media print{@page{size:landscape;margin:1cm}section{color:#000;background:#fff;min-height:0;break-after:page}section:last-child{break-after:auto}}';
  deck.head.append(style);
  const slide = (title: string) => {
    const section = deck.createElement('section');
    const h = deck.createElement('h1');
    h.textContent = title;
    section.append(h);
    deck.body.append(section);
    return section;
  };
  const cover = slide(workspace);
  const intro = deck.createElement('p');
  intro.textContent = b.headline + '\n\n' + b.text.trim();
  cover.append(intro);
  for (const card of b.cards) {
    if (card.kind !== 'risks' || !card.items.length) continue;
    const page = slide('Top risks');
    const list = deck.createElement('ul');
    for (const risk of card.items) {
      const row = deck.createElement('li');
      row.textContent = `${risk.title}: ${scoreText(risk.score)} of 100 (${risk.level})`;
      list.append(row);
    }
    page.append(list);
  }
  return '<!doctype html>\n' + deck.documentElement.outerHTML;
}

function saveBrief(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function briefName(workspace: string) {
  const day = new Date().toISOString().slice(0, 10);
  return `${workspace.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'RiskPredict'} risk brief ${day}`;
}

export async function exportManagerBrief(qc: QueryClient, ws: string, workspace: string, format: ManagerExportFormat): Promise<void> {
  const b = await qc.fetchQuery({ queryKey: [ws, 'briefing'], queryFn: () => fetchBriefing(ws), staleTime: 5 * 60_000 });
  const name = briefName(workspace);
  if (format === 'csv') {
    saveBrief(new Blob([briefCsv(b)], { type: 'text/csv;charset=utf-8' }), name + '.csv');
  } else if (format === 'slides') {
    saveBrief(new Blob([briefSlides(workspace, b)], { type: 'text/html;charset=utf-8' }), name + ' slides.html');
  } else {
    const print = document.createElement('article');
    print.className = 'rm-brief-print';
    print.textContent = briefText(workspace, b);
    document.body.append(print);
    try { window.print(); } finally { print.remove(); }
  }
}

/** Fetch (or reuse) the briefing and download it as a .txt file. */
export async function exportBrief(qc: QueryClient, ws: string, workspace: string): Promise<void> {
  const b = await qc.fetchQuery({ queryKey: [ws, 'briefing'], queryFn: () => fetchBriefing(ws), staleTime: 5 * 60_000 });
  saveBrief(new Blob([briefText(workspace, b)], { type: 'text/plain;charset=utf-8' }), briefName(workspace) + '.txt');
}
