// A document beside the conversation: its pages, and what can be done with it. It fills the box it is put in.
import { useSession } from '../../../app/Session';
import { documentPath, useDocument } from '../api';
import { DownloadButton } from '../../../assistant/agent-cards';
import { Spin, Trouble } from './kit';
import { Preview } from './Preview';
import { SheetPreview } from './SheetPreview';

export function DocumentPane({ id }: { id: string }) {
  const { workspace } = useSession();
  const detail = useDocument(workspace.id, id);
  const d = detail.data;
  if (!d) return detail.isError ? <Trouble error={detail.error} retry={() => void detail.refetch()} title="This document did not load" /> : <p role="status"><Spin size={16} /> Opening the document</p>;
  return (
    <section className="ak-panel doc" aria-label={d.title}>
      <header className="dhd"><div className="what"><h2>{d.title}</h2><p>{d.summary}</p></div>
        <div className="ak-acts"><DownloadButton formats={d.formats} path={(f) => documentPath(id, f, d.version)} /></div></header>
      <Preview ws={workspace.id} path={d.formats.includes('pdf') ? documentPath(id, 'pdf', d.version) : null} title={d.title} wait="Opening the document"
        instead={d.formats.includes('xlsx') ? <SheetPreview ws={workspace.id} id={id} version={d.version} /> : undefined} />
    </section>
  );
}
