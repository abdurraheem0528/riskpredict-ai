// design/project/Empty.dc.html — a new workspace. The grey dots are real feed events
// (GET /v1/map/events), and the legend's feed count comes from GET /v1/feeds/health.
import { useFeedHealth, useMapEvents, useProviders, type Source } from '../api/queries';
import { useSession, canEdit, isReadOnlyRole } from '../app/Session';
import { navigate } from '../lib/router';
import { feedSummary } from '../lib/feeds';
import { fmtInt } from '../lib/format';
import { FeedDots } from '../live/FeedDots';
import { FeedStatus } from '../ui/parts';
import { usePlaced } from '../map/data';
import { useMap } from '../map/MapRoot';
import { useWorldView } from '../map/camera';
import './home/rm-empty.css';

export function Empty({ pending, hasConnection }: { pending: Source | null; hasConnection: boolean }) {
  const { workspace, role, portalRole } = useSession();
  const events = useMapEvents();
  const health = useFeedHealth();
  const providers = useProviders();
  const placed = usePlaced(events.data);
  const feeds = feedSummary(health.data);
  const usable = (providers.data?.items ?? []).filter((p) => p.available);
  // The first three tools by name, so the line stays one line however many the server offers.
  const all = usable.filter((p) => p.kind !== 'upload').map((p) => p.name);
  const named = all.length > 3 ? [`${all.slice(0, 3).join(', ')} and ${all.length - 3} more tools`] : all;
  const tools = usable.some((p) => p.kind === 'upload') ? [named.length ? `${named.join(', ')}${all.length > 3 ? ',' : ''} or upload a file` : 'Upload a file'] : named;
  const step = pending ? 2 : 1;
  const editor = canEdit(role) && !isReadOnlyRole(role, portalRole);
  // the whole globe behind the card
  useWorldView(useMap().map);

  const intro = health.isSuccess && feeds.total > 0
    ? `The grey dots show recent reports from ${fmtInt(feeds.total)} global feeds.`
    : 'The grey dots show recent reports from global feeds.';
  const signalNote =
    events.isSuccess && events.data.features.length === 0 ? ' No signals in the last 7 days yet.' : events.isError ? ' The signals did not load.' : '';

  return (
    <>
      <FeedDots data={placed?.fc ?? null} />
      <section className="card glass rm-empty-setup" aria-label="Set up your workspace">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <span className="lbl">{workspace.name} · new workspace</span>
          <h1 className="h1">Nothing on this map is yours yet</h1>
          <span className="body15">
            {intro}
            {signalNote}{editor && ' Connect a supplier list, shipments or invoices to see which reports affect you.'}
          </span>
        </div>
        {editor && <ol className="rm-empty-steps">
          <li className="st" aria-current={step === 1 ? 'step' : undefined}>
            <span className={`stn${step === 1 ? ' on' : ''}`}>1</span>
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              <span className={step === 1 ? undefined : 'muted'} style={{ fontSize: 15, lineHeight: '20px', fontWeight: step === 1 ? 600 : 500, letterSpacing: '-0.006em' }}>
                {hasConnection ? 'Source connected' : 'Connect a source'}
              </span>
              <span className="t13">{tools.length ? tools.join(' or ') : providers.isPending ? ' ' : 'No tools are set up on this server yet'}</span>
            </div>
          </li>
          <li className="st" aria-current={step === 2 ? 'step' : undefined}>
            <span className={`stn${step === 2 ? ' on' : ''}`}>2</span>
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              <span className={step === 2 ? undefined : 'muted'} style={{ fontSize: 15, lineHeight: '20px', fontWeight: step === 2 ? 600 : 500 }}>Check how we read it</span>
              <span className="t13">{pending ? pending.name : 'About two minutes'}</span>
            </div>
          </li>
          <li className="st">
            <span className="stn">3</span>
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              <span className="muted" style={{ fontSize: 15, lineHeight: '20px', fontWeight: 500 }}>See your map</span>
              <span className="t13">Risks appear the moment something matches</span>
            </div>
          </li>
        </ol>}
        {editor ? (
          <button type="button" className="b pri rm-empty-action" onClick={() => navigate(pending ? `/sources/${pending.id}/confirm` : '/connect')}>
            {pending ? 'Check how we read it' : 'Connect a source'}
          </button>
        ) : (
          <div className="note info">
            {role === 'owner' && portalRole === 'executive'
              ? 'You can view this workspace. To add your own data, open the workspace menu and choose New workspace. This workspace will stay read-only.'
              : 'You can view this workspace. Ask an editor or admin to connect a supplier list.'}
          </div>
        )}
        {editor && <span className="t12 rm-empty-footnote">You’ll review the columns before any rows appear on your map.</span>}
      </section>
      <div className="legend left glass rm-empty-signals" aria-label="Global signals">
        <span className="k"><span className="sw signal" />Global signals</span>
        <span className="vr" />
        <FeedStatus health={health.data} pending={health.isPending} failed={health.isError} />
        {health.isSuccess && feeds.names.length > 0 && <span className="fill">{feeds.names.join(' · ')}</span>}
      </div>
    </>
  );
}
