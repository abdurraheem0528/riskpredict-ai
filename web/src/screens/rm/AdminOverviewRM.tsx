import { useQuery } from '@tanstack/react-query';
import { fetchAdminAuditLogs, fetchAdminOverview, fetchAdminUsers } from '../../api/portal';
import { useConnections, useFeedHealth, useSources } from '../../api/queries';
import { feedSummary } from '../../lib/feeds';
import { fmtInt, fmtUtcTimestamp } from '../../lib/format';
import { Link } from '../../lib/router';
import { Icon } from '../../ui/Icon';
import { ErrorState, SkeletonRows } from '../../ui/parts';
import './rm-admin.css';

const count = (n: number | null | undefined) => typeof n === 'number' && Number.isFinite(n) ? fmtInt(n) : 'Unavailable';

function HealthBadge({ status }: { status: 'Healthy' | 'Degraded' | 'Down' | 'Unknown' }) {
  return <span className="p-st rm-admin-health" data-health={status}><i aria-hidden="true" />{status}</span>;
}

export function AdminOverviewRM({ ws, onAudit }: { ws: string; onAudit: () => void }) {
  const overview = useQuery({ queryKey: [ws, 'admin', 'overview'], queryFn: () => fetchAdminOverview(ws) });
  const users = useQuery({ queryKey: [ws, 'admin', 'users'], queryFn: () => fetchAdminUsers(ws) });
  const audit = useQuery({ queryKey: [ws, 'admin', 'audit', 'recent'], queryFn: () => fetchAdminAuditLogs(ws, { limit: 4 }) });
  const sources = useSources(ws);
  const connections = useConnections(ws);
  const feedHealth = useFeedHealth();
  if (overview.isPending) return <SkeletonRows n={5} h={52} />;
  if (overview.isError) return <ErrorState error={overview.error} title="System overview did not load" retry={() => void overview.refetch()} />;

  const d = overview.data;
  const active = users.data?.items.filter((u) => u.status === 'active' && !u.disabled).length;
  const feeds = feedSummary(feedHealth.data);
  const feedCount = feedHealth.data ? `${feeds.live} of ${feeds.total}` : feedHealth.isPending ? 'Loading…' : 'Unavailable';
  const feedStatus = !feeds.total ? 'Unknown' : feeds.tone === 'warn' ? 'Degraded' : 'Healthy';
  const sourceCount = sources.data?.items.length ?? d.sources_count;
  const reconnect = connections.data?.items.filter((c) => c.status === 'error' || c.status === 'needs_reauth').length;
  const apiStatus = d.api_status === 'healthy' ? 'Healthy' : d.api_status === 'down' ? 'Down' : d.api_status === 'degraded' ? 'Degraded' : 'Unknown';

  return (
    <>
      <header className="p-phead">
        <div><h1>Overview and system health</h1><p>Who has access, whether feeds are live, and what changed lately.</p></div>
        <Link to="/connect" className="p-btn pri"><Icon name="sources" size={16} />Manage data sources</Link>
      </header>
      <dl className="p-grp rm-admin-kpis">
        {[
          ['active users', users.isPending ? 'Loading…' : count(active)],
          ['feeds reporting at last check', feedCount],
          ['sources', sources.isPending && sourceCount == null ? 'Loading…' : count(sourceCount)],
          ['audit events in the last 24 hours', count(d.audit_events_24h)],
        ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd className="num">{value}</dd></div>)}
      </dl>

      <div className="rm-admin-two">
        <section className="p-grp" aria-labelledby="rm-admin-security-overview">
          <header className="p-cardh"><h2 id="rm-admin-security-overview">API and security controls</h2><HealthBadge status={apiStatus} /></header>
          <dl className="rm-admin-kv">
            <div><dt>Tenant isolation</dt><dd>Row-level security enforced</dd></div>
            <div><dt>Session timeout</dt><dd>{d.security_policy ? count(d.security_policy.session_timeout_minutes) + ' minutes' : 'Unavailable'}</dd></div>
            <div><dt>Audit logging</dt><dd>Append-only, on</dd></div>
          </dl>
        </section>
        <section className="p-grp" aria-labelledby="rm-admin-ingestion-overview">
          <header className="p-cardh"><h2 id="rm-admin-ingestion-overview">Data ingestion and feeds</h2><HealthBadge status={feedStatus} /></header>
          <dl className="rm-admin-kv">
            <div><dt>Feeds reporting at last check</dt><dd>{feedCount}</dd></div>
            <div><dt>Active sources</dt><dd>{count(sources.data?.items.filter((s) => s.status === 'active').length)}{reconnect ? ', ' + count(reconnect) + ' connections need attention' : ''}</dd></div>
          </dl>
          <div className="p-pad16"><Link className="p-btn" to="/connect">Open source connections<Icon name="chev" size={14} /></Link></div>
        </section>
      </div>

      <section className="p-grp" aria-labelledby="rm-admin-recent">
        <header className="p-cardh"><h2 id="rm-admin-recent">Recent admin activity</h2><button className="p-btn" type="button" onClick={onAudit}>Open audit<Icon name="chev" size={14} /></button></header>
        {audit.isPending ? <SkeletonRows n={4} h={44} /> : audit.isError ?
          <ErrorState error={audit.error} title="Recent activity did not load" retry={() => void audit.refetch()} /> :
          audit.data.items.length ? <div className="p-tblw rm-admin-table"><table className="p-tbl" aria-label="Recent admin activity">
            <thead><tr><th scope="col">Timestamp (UTC)</th><th scope="col">Actor</th><th scope="col">Action</th><th scope="col">Details</th></tr></thead>
            <tbody>{audit.data.items.slice(0, 4).map((e) => {
              const detail = e.details?.summary;
              return <tr key={e.id}>
                <td className="num"><time dateTime={e.created_at}>{fmtUtcTimestamp(e.created_at)}</time></td>
                <td>{e.actor_name || e.actor_email || 'System'}</td>
                <td><code className="p-code">{e.action}</code></td>
                <td>{typeof detail === 'string' ? detail : e.target_type?.replaceAll('_', ' ') || '—'}</td>
              </tr>;
            })}</tbody>
          </table></div> : <p className="p-empty">No admin events yet.</p>}
      </section>
    </>
  );
}
