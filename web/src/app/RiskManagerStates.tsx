import { useEffect, useId, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useFeedHealth } from '../api/queries';
import { feedSummary } from '../lib/feeds';
import { feedName } from '../lib/format';
import { DASHBOARD_PATH, Link } from '../lib/router';
import { Icon } from '../ui/Icon';
import './rm-workspace-states.css';

const FEEDS = '/connect?panel=feeds';

export function RiskManagerNotice({ showLate }: { showLate: boolean }) {
  const client = useQueryClient();
  const health = useFeedHealth();
  const [online, setOnline] = useState(() => navigator.onLine);
  const [dismissedFeed, setDismissedFeed] = useState<string | null>(null);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('offline', update);
    window.addEventListener('online', update);
    return () => {
      window.removeEventListener('offline', update);
      window.removeEventListener('online', update);
    };
  }, []);
  const feeds = feedSummary(health.data);
  const feedStatus = feeds.down.map((feed) => `${feed.source}:${feed.status}:${feed.last_success_at ?? ''}`).sort().join('|');
  const stale = showLate && !health.isError && feedStatus && dismissedFeed !== feedStatus;
  useEffect(() => { if (!feedStatus) setDismissedFeed(null); }, [feedStatus]);
  if (!online) return (
    <div className="rm-state-notice rm-offline" role="status">
      <Icon name="warning" />
      <p><strong>You’re offline.</strong> Showing data that already loaded, if available. Changes won’t save until you reconnect.</p>
      <button type="button" className="rm-state-button" onClick={() => { setOnline(navigator.onLine); void client.refetchQueries({ type: 'active' }); }}>Retry now</button>
    </div>
  );
  return stale ? (
    <div className="rm-state-notice" role="status">
      <Icon name="clock" />
      <p><strong>{feeds.down.length === 1 ? `${feedName(feeds.down[0].source)} isn’t reporting.` : `${feeds.down.length} feeds aren’t reporting.`}</strong>{' '}
        Related data may be out of date. {feeds.live} of {feeds.total} feeds reported at the last check.</p>
      <Link className="rm-state-button" to={FEEDS}>View feeds</Link>
      <button type="button" className="rm-state-button rm-dismiss-late" aria-label="Dismiss feed notice"
        onClick={() => setDismissedFeed(feedStatus)}><Icon name="close" /></button>
    </div>
  ) : null;
}

export function PageNotFound() {
  return <section className="rm-state-page" aria-label="Unknown address">
    <div><Icon name="search" size={28} /><h1>This page does not exist</h1>
      <p>This address is not part of RiskPredict. It may have moved, or the link may be mistyped.</p>
      <div className="rm-state-actions">
        <Link className="rm-state-button primary" to={DASHBOARD_PATH}>Go to the map</Link>
        <Link className="rm-state-button" to="/register">Open Risks</Link>
      </div>
    </div>
  </section>;
}

export function AdminDenied({ role, executive }: { role: string; executive: boolean }) {
  return <section className="rm-state-page" aria-label="403 Access Restricted">
    <div><Icon name="warning" size={28} /><p>403 Forbidden · {role}</p><h1>You don’t have access to Admin</h1>
      <p>{executive ? 'Executive accounts have read-only access. Switching views keeps the same permissions.' : 'Ask your workspace administrator if you need access.'}</p>
      <Link className="rm-state-button primary" to={DASHBOARD_PATH}>Back to the map</Link>
    </div>
  </section>;
}

export function RisksUnavailable({ onRetry }: { onRetry: () => void }) {
  return <section className="rm-risk-unavailable" role="alert">
    <Icon name="warning" size={22} />
    <h2>Your risks did not load</h2>
    <p>We couldn’t load the risk list. Check your connection, try again, or see whether a data feed is not reporting.</p>
    <div className="rm-state-actions">
      <button type="button" className="rm-state-button primary" onClick={onRetry}>Try again</button>
      <Link className="rm-state-button" to={FEEDS}>Check data feeds</Link>
    </div>
  </section>;
}

export function SessionExpired({ onContinue }: { onContinue: () => void }) {
  const id = useId();
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  return <div className="rm-state-scrim">
    <section className="rm-state-dialog rm-session-ended" role="alertdialog" aria-modal="true" aria-labelledby={id}
      onKeyDown={(e) => {
        if (e.key === 'Tab') { e.preventDefault(); ref.current?.focus(); }
      }}>
      <Icon name="clock" size={24} />
      <h1 id={id}>Your session has expired</h1>
      <p>You’re signed out. Sign in again to pick up where you left off.</p>
      <button ref={ref} type="button" className="rm-state-button primary" onClick={onContinue}>Sign in again</button>
    </section>
  </div>;
}
