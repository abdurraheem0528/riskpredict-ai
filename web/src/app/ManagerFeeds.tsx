import { useCallback, useEffect, useRef, useState } from 'react';
import { useFeedHealth, type S } from '../api/queries';
import { feedSummary, isLive } from '../lib/feeds';
import { ago, feedName, fmtDate, fmtTime } from '../lib/format';
import { Link, useLocation } from '../lib/router';
import { Icon } from '../ui/Icon';
import { ErrorState } from '../ui/parts';
import { useDismiss } from './TopBar';
import './rm-mobile-feeds.css';

const statusText: Record<S['SourceHealth']['status'], string> = {
  ok: 'Updated', empty: 'No new records', partial: 'Partial update',
  throttled: 'Rate limited', error: 'Update failed', skipped: 'Skipped',
};

export function ManagerFeeds({ broken }: { broken: string[] }) {
  const health = useFeedHealth();
  const { href } = useLocation();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const box = useDismiss(open, close);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => setOpen(false), [href]);
  useEffect(() => { if (open) closeButton.current?.focus(); }, [open]);
  const finish = () => { close(); trigger.current?.focus(); };
  const feeds = feedSummary(health.data);
  const rows = [...(health.data?.sources ?? [])].sort((a, b) =>
    Number(isLive(a)) - Number(isLive(b)) || feedName(a.source).localeCompare(feedName(b.source)),
  );
  const tone = broken.length ? 'stopped' : health.isError || feeds.tone === 'warn' ? 'warn' : feeds.tone;
  const short = broken.length ? 'Fix a source' : health.isPending ? 'Checking feeds' : !health.data ? 'Feeds unavailable'
    : feeds.total ? `${feeds.live} of ${feeds.total} feeds` : 'No feeds yet';
  return (
    <div className="rm-feed-wrap" ref={box}>
      <button type="button" ref={trigger} className={`feedc rm-feed-${tone}`} aria-label={`Data feeds: ${short}`}
        aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? 'rm-live-feeds' : undefined} onClick={() => setOpen(!open)}>
        <span className={`fd${tone === 'live' ? ' ok' : ''}`} aria-hidden="true" /><span className="ft">{short}</span>
      </button>
      {open && <section className="rm-feed-popup" id="rm-live-feeds" role="dialog" aria-labelledby="rm-feed-title"
        onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); finish(); } }}>
        <header><h2 id="rm-feed-title">Data feeds</h2><button ref={closeButton} className="hib" type="button" aria-label="Close data feeds" onClick={finish}><Icon name="close" /></button></header>
        {broken.length > 0 && <p>{broken.join(', ')} {broken.length === 1 ? 'has' : 'have'} stopped syncing.</p>}
        {health.isPending ? <p role="status">Checking feeds</p> : !health.data ? <ErrorState title="Could not check feeds" error={health.error} retry={() => void health.refetch()} /> : <>
          <p>{feeds.text}</p>
          {health.isRefetchError && <p>Showing the last available check. The latest refresh failed.</p>}
          {!!rows.length && <ul aria-label="Feed updates">{rows.map((r) => <li key={r.source}>
            <span className={`rm-feed-dot${isLive(r) ? ' good' : ' warn'}`} aria-hidden="true" />
            <span><strong>{feedName(r.source)}</strong><small>{statusText[r.status]} · {fmtDate(r.last_run_at)} {fmtTime(r.last_run_at)}</small>
              {!isLive(r) && <small>{r.last_success_at ? `Last successful update ${ago(r.last_success_at)}` : 'No successful update yet'}</small>}
            </span>
          </li>)}</ul>}
        </>}
        <Link to="/connect" className="b sec2" onClick={close}>Workspace sources</Link>
      </section>}
    </div>
  );
}
