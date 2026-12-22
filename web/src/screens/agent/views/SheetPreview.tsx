// A workbook has no pages to draw: its first sheets as tables, as the server reads them out of
// the file. Everything else is one download away.
import { useQuery } from '@tanstack/react-query';
import { api, unwrap } from '../../../api/client';
import { Spin, Trouble } from './kit';
import './sheet-preview.css';

const isNumber = (t?: string) => !!t && /^[-–]?[$€£¥]?[\d,.]+ ?[%KMB]?$/.test(t);

export function SheetPreview({ ws, id, version }: { ws: string; id: string; version: number }) {
  const found = useQuery({
    queryKey: [ws, 'agent-sheets', id, version], staleTime: Infinity, gcTime: 10 * 60_000,
    queryFn: () => unwrap(api.GET('/v1/agent/documents/{document_id}/sheets', { params: { header: { 'X-Workspace-Id': ws }, path: { document_id: id }, query: { version } } })),
  });
  if (found.isError) return <Trouble error={found.error} retry={() => void found.refetch()} title="The preview did not load" />;
  if (!found.data) return <p className="shp-wait" role="status"><Spin size={16} /> Opening the workbook</p>;
  const { sheets, more_sheets: more } = found.data;
  return (
    <div className="shp">
      {sheets.map((s) => {
        // A sheet starts with a few lines of words; its table begins at the first row with more than one cell.
        const at = s.rows.findIndex((r) => r.length > 1);
        const words = (at < 0 ? s.rows : s.rows.slice(0, at)).map((r) => r[0]).filter((t) => t && t !== s.name);
        const [head, ...rows] = at < 0 ? [] : s.rows.slice(at);
        const columns = Math.max(1, ...s.rows.map((r) => r.length));
        return (
          <section key={s.name} aria-label={s.name}>
            <h3>{s.name}</h3>
            {words.map((t, i) => <p key={i} className="shp-say">{t}</p>)}
            {head && (
              <div className="shp-scroll" tabIndex={0} role="group" aria-label={`Table of ${s.name}`}>
                <table>
                  <thead><tr>{Array.from({ length: columns }, (_, j) => <th key={j} scope="col" className={rows.some((r) => isNumber(r[j])) ? 'shp-n' : undefined}>{head[j] ?? ''}</th>)}</tr></thead>
                  <tbody>
                    {rows.map((r, i) => (
                      <tr key={i}>{r.length === 1 && columns > 1 ? <td colSpan={columns} className="shp-line">{r[0]}</td>
                        : Array.from({ length: columns }, (_, j) => <td key={j} className={isNumber(r[j]) ? 'shp-n' : undefined}>{r[j] ?? ''}</td>)}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {s.more_rows > 0 && <p className="shp-more">{s.more_rows} more {s.more_rows === 1 ? 'row' : 'rows'} in the file</p>}
          </section>
        );
      })}
      {more.length > 0 && <p className="shp-more">Also in the file: {more.join(', ')}</p>}
    </div>
  );
}
