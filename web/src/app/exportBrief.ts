// "Export brief" in the top bar: today's briefing as a plain-text file the person can attach,
// print or paste. Built from the briefing the assistant shows (GET /v1/assistant/briefing):
// its headline and text, then the top stories with the engine's scores. Nothing is sent anywhere.
import type { QueryClient } from '@tanstack/react-query';
import { api, unwrap } from '../api/client';
import { wsh } from '../api/workspace';
import { scoreText } from '../lib/format';

type Briefing = Awaited<ReturnType<typeof fetchBriefing>>;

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

/** Fetch (or reuse) the briefing and download it as a .txt file. */
export async function exportBrief(qc: QueryClient, ws: string, workspace: string): Promise<void> {
  const b = await qc.fetchQuery({ queryKey: [ws, 'briefing'], queryFn: () => fetchBriefing(ws), staleTime: 5 * 60_000 });
  const blob = new Blob([briefText(workspace, b)], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const day = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `${workspace.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'RiskPredict'} risk brief ${day}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
