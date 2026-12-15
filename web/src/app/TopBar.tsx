// The top bar: one slim bar across the window. Left, a breadcrumb (the RiskPredict menu with the
// workspaces, the workspace, the page); centre, the data-feed status; right, the account, the
// sections as icons (Risks, Scenarios, Sources, Compliance, Admin) and Jump to, the view switch,
// Share and Export brief. ≤1100 the view switch and Share go; ≤900 the sections fold into one menu
// and the status goes; ≤760 Jump to moves into that menu. Risks and Scenarios stay greyed out until
// a source is live.
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { openInterests } from '../assistant/interests';
import { Icon } from '../ui/Icon';
import { Link, navigate, useLocation } from '../lib/router';
import { useAlerts, useConnections, useFeedHealth, useRiskSummary, useSources } from '../api/queries';
import { feedSummary } from '../lib/feeds';
import { exportBrief } from './exportBrief';
import { api, unwrap } from '../api/client';
import { signOut } from '../api/auth';
import { disableMfa, PORTAL_META, setupMfa, verifyMfa, type MfaSetupResponse } from '../api/portal';
import { wsh, setWorkspaceId } from '../api/workspace';
import { errorText } from '../api/errors';
import { ago, fmtInt, initials } from '../lib/format';
import { canAdmin, useSession } from './Session';
import { useNow } from '../live/LiveDot';
import { motionOff } from '../lib/motion';
import { setThemeChoice, useThemeChoice, type ThemeChoice } from '../lib/theme';

export type Section = 'overview' | 'register' | 'scenarios' | 'sources' | 'compliance' | 'admin';

export function sectionOf(path: string): Section {
  if (path.startsWith('/register') || path.startsWith('/risks')) return 'register';
  if (path.startsWith('/scenarios')) return 'scenarios';
  if (path.startsWith('/connect') || path.startsWith('/sources')) return 'sources';
  if (path.startsWith('/compliance')) return 'compliance';
  if (path.startsWith('/admin')) return 'admin';
  return 'overview';
}

/** Close on a click outside or Esc (System-Nav: menus). */
export function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);
  return ref;
}

export function useWorkspaceState() {
  const { workspace } = useSession();
  const sources = useSources(workspace.id);
  const connections = useConnections(workspace.id);
  const items = sources.data?.items ?? [];
  const ready = items.some((s) => s.status === 'active' || s.status === 'paused' || (s.status === 'error' && s.entity_count > 0));
  const broken =
    (connections.data?.items ?? []).filter((c) => c.status === 'error' || c.status === 'needs_reauth').map((c) => c.display_name)
      .concat(items.filter((s) => s.status === 'error').map((s) => s.name));
  return { ready, broken, sources, connections };
}

/** The Risks count is of stories, one per category and place (RiskSummary.story_count). */
const risksText = (n: number) => `${fmtInt(n)} ${n === 1 ? 'risk' : 'risks'}`;

function SectionGlyph({ id }: { id: Section }) {
  if (id === 'compliance') {
    return (
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <path d="M12 3.5 5 6.5v5.5c0 4.5 3 7.8 7 9.5 4-1.7 7-5 7-9.5V6.5z" />
        <path d="m9 12.2 2 2 4-4.2" />
      </svg>
    );
  }
  if (id === 'admin') {
    return (
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <path d="M4 7h10M18 7h2M4 17h4M12 17h8M4 12h6M14 12h6" />
        <circle cx="16" cy="7" r="2" />
        <circle cx="12" cy="12" r="2" />
        <circle cx="10" cy="17" r="2" />
      </svg>
    );
  }
  return <Icon name={id} size={18} stroke={1.75} />;
}

/** The sections as icon buttons in the bar (Overview is the breadcrumb's workspace link). */
function IconLinks({
  section,
  ready,
  count,
  broken,
  showAdmin,
}: {
  section: Section;
  ready: boolean;
  count: number | null;
  broken: boolean;
  showAdmin: boolean;
}) {
  const links: { id: Section; label: string; to: string; extra?: ReactNode; off?: boolean }[] = [
    { id: 'register', label: 'Risks', to: '/register', off: !ready, extra: ready && count != null && count > 0 ? <small className="ib-n" title={risksText(count)}>{fmtInt(count)}</small> : null },
    { id: 'scenarios', label: 'Scenarios', to: '/scenarios', off: !ready },
    { id: 'sources', label: 'Sources', to: '/connect', extra: broken ? <span className="rdot ib-d" role="img" aria-label="needs attention" /> : null },
    { id: 'compliance', label: 'Compliance', to: '/compliance' },
    ...(showAdmin ? [{ id: 'admin' as const, label: 'Admin', to: '/admin' }] : []),
  ];
  return (
    <>
      {links.map((l) =>
        l.off ? (
          <span key={l.id} className="ib off" aria-disabled="true" title={`${l.label}: connect a source first`}>
            <SectionGlyph id={l.id} />
            <span className="vh">{l.label}</span>
          </span>
        ) : (
          <Link key={l.id} to={l.to} className={`ib${section === l.id ? ' on' : ''}`} aria-current={section === l.id ? 'page' : undefined} title={l.label}>
            <SectionGlyph id={l.id} />
            <span className="vh">{l.label}</span>
            {l.extra}
          </Link>
        ),
      )}
    </>
  );
}

/** The newest feed run, so the pill can say how fresh the data is. */
function lastRun(sources: { last_run_at: string }[] | undefined): string | null {
  let best: string | null = null;
  for (const s of sources ?? []) if (!best || s.last_run_at > best) best = s.last_run_at;
  return best;
}

/** The data feeds in one line, centred in the bar: a source that stopped syncing, else the feeds. */
function FeedPill({ broken }: { broken: string[] }) {
  const health = useFeedHealth();
  const ran = lastRun(health.data?.sources);
  const now = useNow(ran);
  // One ring from the dot when a poll brings a newer run than the one on screen (not on load).
  const seen = useRef<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!ran) return;
    if (seen.current && ran > seen.current && !motionOff()) setTick((t) => t + 1);
    seen.current = ran;
  }, [ran]);
  if (!health.isSuccess && !broken.length) return null;
  const f = feedSummary(health.data);
  const warn = broken.length > 0 || f.tone === 'warn';
  const text = broken.length
    ? `${broken[0]} stopped syncing`
    : !f.total ? 'No feeds have run yet' : f.down.length ? `${f.live} of ${f.total} feeds reported` : `All ${f.total} feeds reported`;
  return (
    <div className={`fpill${warn ? ' warn' : ''}`} title={f.downText.join('\n') || undefined}>
      <span className={`sdot${f.tone === 'none' ? '' : warn ? ' warn' : ' live'}`} aria-hidden="true">
        {tick > 0 && <i key={tick} className="sdot-ring" />}
      </span>
      <span className="fpt">{text}</span>
      {ran && !broken.length && <span className="fpwhen">{`checked ${ago(ran, now)}`}</span>}
      <Link to={broken.length ? '/connect' : '/connect?panel=feeds'} className="fpgo">{broken.length ? 'Fix' : 'See feeds'}</Link>
    </div>
  );
}

/** Two ways to read the same workspace: the Risk manager (every screen) and the Executive brief. */
function ViewSwitch() {
  const { path } = useLocation();
  const exec = path === '/executive';
  return (
    <div className="vsw" role="group" aria-label="View">
      <button type="button" className={exec ? undefined : 'on'} aria-pressed={!exec} onClick={() => exec && navigate('/')}>Risk manager</button>
      <button type="button" className={exec ? 'on' : undefined} aria-pressed={exec} onClick={() => !exec && navigate('/executive')}>Executive</button>
    </div>
  );
}

export function ShareButton() {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  const share = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
    } catch {
      window.prompt('Copy this link', window.location.href);
    }
  };
  return (
    <button type="button" className="tb share" onClick={() => void share()} aria-live="polite">
      {copied ? 'Link copied' : 'Share'}
    </button>
  );
}

export function ExportButton() {
  const { workspace } = useSession();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const run = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await exportBrief(qc, workspace.id, workspace.name);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className="tbp" onClick={() => void run()} disabled={busy} title={failed ? 'The brief did not load. Try again.' : 'Download today’s brief as a text file'}>
      {busy && <span className="spin" />}
      {failed ? 'Try again' : 'Export brief'}
    </button>
  );
}

function NavLinks({
  section,
  ready,
  count,
  broken,
  showAdmin,
  item,
  onPick,
}: {
  section: Section;
  ready: boolean;
  count: number | null;
  broken: boolean;
  showAdmin: boolean;
  item: 'navl' | 'mi';
  onPick?: () => void;
}) {
  const links: { id: Section; label: string; to: string; extra?: ReactNode; off?: boolean }[] = [
    { id: 'overview', label: 'Overview', to: '/' },
    { id: 'register', label: 'Risks', to: '/register', off: !ready, extra: ready && count != null && count > 0 ? <small title={risksText(count)}>{fmtInt(count)}</small> : null },
    { id: 'scenarios', label: 'Scenarios', to: '/scenarios', off: !ready },
    { id: 'sources', label: 'Sources', to: '/connect', extra: broken ? <span className="rdot" role="img" aria-label="needs attention" /> : null },
    { id: 'compliance', label: 'Compliance', to: '/compliance' },
    ...(showAdmin ? [{ id: 'admin' as const, label: 'Admin', to: '/admin' }] : []),
  ];
  return (
    <>
      {links.map((l) =>
        l.off ? (
          <span key={l.id} className={`${item} off`} aria-disabled="true" title="Connect a source first">
            {l.label}
          </span>
        ) : (
          <Link key={l.id} to={l.to} className={`${item}${section === l.id ? ' on' : ''}`} aria-current={section === l.id ? 'page' : undefined} onClick={onPick}>
            {l.label}
            {l.extra}
          </Link>
        ),
      )}
    </>
  );
}

export function TopBar({ onJump }: { onJump: () => void }) {
  const { workspace, user, role, portalRole } = useSession();
  const { path } = useLocation();
  const section = sectionOf(path);
  const summary = useRiskSummary(workspace.id);
  const { ready, broken } = useWorkspaceState();
  const [open, setOpen] = useState<null | 'ws' | 'nav' | 'acct'>(null);
  const [mfaOpen, setMfaOpen] = useState(false);
  const close = () => setOpen(null);
  const count = summary.data?.story_count ?? null;
  const showAdmin = canAdmin(role, portalRole);
  const toggle = (m: 'ws' | 'nav' | 'acct') => setOpen((o) => (o === m ? null : m));

  const sectionName =
    path === '/executive'
      ? 'Executive'
      : { overview: 'Overview', register: 'Risks', scenarios: 'Scenarios', sources: 'Sources', compliance: 'Compliance', admin: 'Admin' }[section];

  const pageName =
    path === '/executive'
      ? 'Executive brief'
      : { overview: 'Risk map', register: 'Risks', scenarios: 'Scenarios', sources: 'Sources', compliance: 'Compliance', admin: 'Admin panel' }[section];

  return (
    <>
      <div className="top">
        <nav className="crumb" aria-label="Breadcrumb">
          <WorkspaceMenu open={open === 'ws'} onToggle={() => toggle('ws')} onClose={close} />
          <span className="csep" aria-hidden="true">›</span>
          <Link to="/" className="cws">{workspace.name}</Link>
          <span className="csep cpg" aria-hidden="true">›</span>
          <span className="cpg" aria-current="page">{pageName}</span>
        </nav>
        <FeedPill broken={broken} />
        <div className="tend">
          <AccountMenu
            open={open === 'acct'}
            onToggle={() => toggle('acct')}
            onClose={close}
            onOpenMfa={() => {
              close();
              setMfaOpen(true);
            }}
            showAdmin={showAdmin}
            label={initials(user.display_name, user.email)}
          />
          <span className="tvr" aria-hidden="true" />
          <div className="navc">
            <nav aria-label="Main" className="inav">
              <IconLinks section={section} ready={ready} count={count} broken={broken.length > 0} showAdmin={showAdmin} />
            </nav>
          </div>
          <button type="button" className="ib jump" aria-label="Jump to" title="Jump to (⌘K)" aria-keyshortcuts="Meta+K Control+K" onClick={onJump}>
            <Icon name="search" size={18} stroke={1.75} />
          </button>
          <span className="tvr wide" aria-hidden="true" />
          <ViewSwitch />
          <span className="tvr wide" aria-hidden="true" />
          <ShareButton />
          <ExportButton />
        </div>
        <NavMenu open={open === 'nav'} onToggle={() => toggle('nav')} onClose={close} label={sectionName} count={section === 'register' ? count : null}>
          <NavLinks section={section} ready={ready} count={count} broken={broken.length > 0} showAdmin={showAdmin} item="mi" onPick={close} />
          {ready && (
            <Link to="/executive" className={`mi${path === '/executive' ? ' on' : ''}`} aria-current={path === '/executive' ? 'page' : undefined} onClick={close}>
              Executive
            </Link>
          )}
          <span className="mdiv mjump" />
          <button type="button" className="mi mjump" style={{ justifyContent: 'flex-start', gap: 10 }} onClick={() => { close(); onJump(); }}>
            <Icon name="search" />
            Jump to
          </button>
        </NavMenu>
      </div>
      {mfaOpen && <MfaDialog onClose={() => setMfaOpen(false)} />}
    </>
  );
}

function NavMenu({ open, onToggle, onClose, label, count, children }: { open: boolean; onToggle: () => void; onClose: () => void; label: string; count: number | null; children: ReactNode }) {
  const ref = useDismiss(open, onClose);
  return (
    <div className="navs">
      <div className="navm" ref={ref}>
        <button type="button" className="cap glass navsum" aria-expanded={open} aria-haspopup="true" onClick={onToggle}>
          {label}
          {count != null && count > 0 && <small className="t12 tnum" style={{ fontWeight: 500 }} title={risksText(count)}>{fmtInt(count)}</small>}
          <Icon name="expand" size={14} stroke={1.75} className="chv" />
        </button>
        {open && (
          <nav aria-label="Sections" className="menu c">
            {children}
          </nav>
        )}
      </div>
    </div>
  );
}

export function WorkspaceMenu({ open, onToggle, onClose, expanded }: { expanded?: boolean; open: boolean; onToggle: () => void; onClose: () => void }) {
  const { workspace, memberships, switchWorkspace, role, portalRole } = useSession();
  const access = portalRole === 'executive' ? 'Read only' : role;
  const ref = useDismiss(open, onClose);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const qc = useQueryClient();
  const create = useMutation({
    mutationFn: (n: string) => unwrap(api.POST('/v1/workspaces', { body: { name: n } })),
    onSuccess: async (w) => {
      await qc.invalidateQueries({ queryKey: ['me'] });
      setWorkspaceId(w.id);
      setAdding(false);
      setName('');
      onClose();
      navigate('/');
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) create.mutate(name.trim());
  };
  return (
    <div style={{ position: 'relative' }} ref={ref}>
      <button type="button" className="cap capbtn" aria-expanded={open} aria-haspopup="true" aria-label={`Workspace: ${workspace.name}`} onClick={onToggle}>
        {expanded ? <><span className="ed-initials">{initials(workspace.name, workspace.name)}</span><span className="ed-name"><strong>{workspace.name}</strong><small>{access}</small></span></> : <><span className="wsmark"><Icon name="signals" size={16} stroke={2} /></span>
        <span className="wsn">RiskPredict</span></>}
        <Icon name="expand" size={12} stroke={1.75} className="chv" />
      </button>
      {open && (
        <div className="menu l" role="menu" aria-label="Workspaces">
          <span className="mh">Workspaces</span>
          {memberships.map((m) => (
            <button
              key={m.workspace.id}
              type="button"
              role="menuitemradio"
              aria-checked={m.workspace.id === workspace.id}
              className={`mi${m.workspace.id === workspace.id ? ' on' : ''}`}
              onClick={() => {
                switchWorkspace(m.workspace.id);
                onClose();
                navigate('/');
              }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.workspace.name}</span>
              <small>{m.workspace.id === workspace.id ? access : m.role}</small>
            </button>
          ))}
          <span className="mdiv" />
          {adding ? (
            <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '4px 12px 8px' }}>
              <label className="vh" htmlFor="ws-new">Workspace name</label>
              <input id="ws-new" className="inp" autoFocus placeholder="Company name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
              {create.isError && <span className="err">{errorText(create.error)}</span>}
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="b sec2" style={{ flex: 1 }} onClick={() => setAdding(false)}>Cancel</button>
                <button type="submit" className="b sec2" style={{ flex: 1 }} disabled={!name.trim() || create.isPending}>
                  {create.isPending && <span className="spin" />}Create
                </button>
              </div>
            </form>
          ) : (
            <button type="button" role="menuitem" className="mi" style={{ justifyContent: 'flex-start', gap: 10 }} onClick={() => setAdding(true)}>
              <Icon name="add" />
              New workspace
            </button>
          )}
          <span className="mh" style={{ paddingBottom: 8 }}>{portalRole === 'executive' ? 'Executive · Read only' : 'Your role here: ' + role}</span>
        </div>
      )}
    </div>
  );
}

export function AccountMenu({
  open,
  onToggle,
  onClose,
  onOpenMfa,
  showAdmin,
  label,
}: {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onOpenMfa: () => void;
  showAdmin: boolean;
  label: string;
}) {
  const { user, workspace, portalRole, mfaEnabled } = useSession();
  const ref = useDismiss(open, onClose);
  const alerts = useAlerts(workspace.id);
  const qc = useQueryClient();
  const unread = alerts.data?.pages[0]?.unread_count ?? 0;
  const readAll = useMutation({
    mutationFn: () => unwrap(api.POST('/v1/alerts/read-all', { params: { header: wsh(workspace.id) } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: [workspace.id, 'alerts'] }),
  });
  // Five at first; "Show all" lists every alert in a scrolling list, loading further pages.
  const [all, setAll] = useState(false);
  useEffect(() => { if (!open) setAll(false); }, [open]);
  const loaded = alerts.data?.pages.flatMap((p) => p.items) ?? [];
  const items = all ? loaded : loaded.slice(0, 5);
  const more = !all && (loaded.length > 5 || alerts.hasNextPage);
  return (
    <div style={{ position: 'relative' }} ref={ref}>
      <button type="button" className="cap glass acct" aria-label={unread ? `Account, ${unread} unread alerts` : 'Account'} aria-expanded={open} aria-haspopup="true" onClick={onToggle} style={{ position: 'relative' }}>
        {label}
        {unread > 0 && <span className="rdot" style={{ position: 'absolute', top: 0, right: 0, boxShadow: '0 0 0 2px var(--bar)' }} aria-hidden="true" />}
      </button>
      {open && (
        <div className="menu r" role="menu" aria-label="Account">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '8px 18px 8px' }}>
            <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis' }}>{user.display_name ?? user.email}</span>
            {user.display_name && <span className="t12" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{user.email}</span>}
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginTop: 2 }}>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  height: 20,
                  padding: '0 8px',
                  borderRadius: 999,
                  background: 'var(--fill-2)',
                  color: 'var(--ink)',
                  fontSize: 11,
                  fontWeight: 600,
                }}
              >
                {PORTAL_META[portalRole].label}
              </span>
              {mfaEnabled && (
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    height: 20,
                    padding: '0 7px',
                    borderRadius: 999,
                    background: 'var(--fill)',
                    color: 'var(--live-text)',
                    fontSize: 11,
                    fontWeight: 600,
                  }}
                >
                  MFA on
                </span>
              )}
            </span>
          </div>
          <Appearance />
          <span className="mdiv" />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 6px 0 18px' }}>
            <span className="lbl">Alerts{unread ? ` · ${fmtInt(unread)} unread` : ''}</span>
            {unread > 0 && (
              <button type="button" className="b plain" style={{ height: 44, padding: '0 12px', fontSize: 13 }} onClick={() => readAll.mutate()}>
                Mark all read
              </button>
            )}
          </div>
          {alerts.isPending && <div className="sk" style={{ height: 36, margin: '6px 18px' }} />}
          {alerts.isError && <span className="t12" style={{ padding: '6px 18px' }}>{errorText(alerts.error)}</span>}
          {alerts.isSuccess && items.length === 0 && <span className="t12" style={{ padding: '6px 18px 10px' }}>No alerts yet.</span>}
          <div style={all ? { maxHeight: 'min(360px, 50vh)', overflowY: 'auto', display: 'flex', flexDirection: 'column' } : { display: 'contents' }}>
            {items.map((a) => {
              const done = a.risk_status === 'resolved' || a.risk_status === 'dismissed';
              return (
                <button
                  key={a.id}
                  type="button"
                  role="menuitem"
                  className="mi"
                  style={{ alignItems: 'flex-start', padding: '8px 12px', flexDirection: 'column', gap: 2, justifyContent: 'center', flex: 'none' }}
                  onClick={() => {
                    onClose();
                    if (a.risk_id) navigate(`/risks/${a.risk_id}`);
                    else if (a.connection_id) navigate('/connect');
                  }}
                >
                  <span style={{ display: 'flex', gap: 8, alignItems: 'center', width: '100%' }}>
                    {!a.read_at && !done && <span className={a.severity === 'critical' ? 'rdot' : `gdot${a.severity === 'info' ? ' dot-info' : a.severity === 'warning' ? ' dot-warn' : ''}`} aria-hidden="true" />}
                    <span className={done ? 'muted' : undefined} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>{a.title}</span>
                  </span>
                  <small>{done ? `${a.risk_status === 'resolved' ? 'Resolved' : 'Dismissed'} · ` : ''}{ago(a.created_at)}</small>
                </button>
              );
            })}
            {all && alerts.hasNextPage && (
              <button type="button" className="b plain" style={{ height: 40, margin: '2px 6px', fontSize: 13, flex: 'none' }} disabled={alerts.isFetchingNextPage} onClick={() => void alerts.fetchNextPage()}>
                {alerts.isFetchingNextPage && <span className="spin" />}
                Load more
              </button>
            )}
          </div>
          {more && (
            <button type="button" className="b plain" style={{ height: 40, margin: '2px 6px', fontSize: 13 }} onClick={() => setAll(true)}>
              Show all
            </button>
          )}
          <span className="mdiv" />
          <button type="button" role="menuitem" className="mi" onClick={onOpenMfa}>
            <span>Two-factor auth</span>
            <small>{mfaEnabled ? 'Enabled' : 'Set up'}</small>
          </button>
          {showAdmin && (
            <button type="button" role="menuitem" className="mi" onClick={() => { onClose(); navigate('/admin'); }}>
              Admin panel
            </button>
          )}
          <button type="button" role="menuitem" className="mi" onClick={() => { onClose(); openInterests(); }}>
            What I watch
          </button>
          <button type="button" role="menuitem" className="mi" onClick={() => void signOut().then(() => { qc.clear(); navigate('/sign-in'); })}>
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}

export function MfaDialog({ onClose }: { onClose: () => void }) {
  const { mfaEnabled } = useSession();
  const qc = useQueryClient();
  const [setupData, setSetupData] = useState<MfaSetupResponse | null>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [doneMsg, setDoneMsg] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const startSetup = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await setupMfa();
      setSetupData(r);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };

  const confirmVerify = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await verifyMfa(code.trim());
      await qc.invalidateQueries({ queryKey: ['portal-profile'] });
      setDoneMsg('Two-factor authentication is now enabled.');
      setSetupData(null);
      setCode('');
    } catch (ex) {
      setErr(ex);
    } finally {
      setBusy(false);
    }
  };

  const confirmDisable = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await disableMfa(password);
      await qc.invalidateQueries({ queryKey: ['portal-profile'] });
      setDoneMsg('Two-factor authentication has been disabled.');
      setPassword('');
    } catch (ex) {
      setErr(ex);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="scrim" onClick={onClose} aria-hidden="true" />
      <div className="card solid" role="dialog" aria-modal="true" aria-label="Two-factor authentication" style={{ zIndex: 25 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <h2 className="h2">Two-factor authentication</h2>
          <button type="button" className="ib" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={18} />
          </button>
        </div>

        {doneMsg && (
          <div className="note info" role="status">
            <span>{doneMsg}</span>
          </div>
        )}

        {err != null && (
          <div className="note" role="alert">
            <Icon name="warning" style={{ flex: 'none', marginTop: 1 }} />
            {errorText(err)}
          </div>
        )}

        {!mfaEnabled && !setupData && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <span className="body15">Protect your RiskPredict AI account with a time-based 6-digit authenticator code (TOTP).</span>
            <button type="button" className="b pri" disabled={busy} onClick={() => void startSetup()}>
              {busy && <span className="spin" />}
              Generate authenticator key
            </button>
          </div>
        )}

        {!mfaEnabled && setupData && (
          <form onSubmit={confirmVerify} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <span className="t13">Add this key to your authenticator app (1Password, Authy, Google Authenticator), then enter the 6-digit code below.</span>
            <div style={{ padding: '10px 12px', borderRadius: 8, background: 'var(--fill)', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 13, wordBreak: 'break-all' }}>
              {setupData.secret}
            </div>
            <div className="field">
              <label htmlFor="mfa-verify-code">6-digit verification code</label>
              <input
                id="mfa-verify-code"
                className="inp"
                type="text"
                inputMode="numeric"
                maxLength={8}
                placeholder="000000"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </div>
            <button type="submit" className="b pri" disabled={busy || code.trim().length < 6}>
              {busy && <span className="spin" />}
              Verify and enable MFA
            </button>
          </form>
        )}

        {mfaEnabled && (
          <form onSubmit={confirmDisable} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <span className="body15">Two-factor authentication is currently active on your account. Enter your password to disable it.</span>
            <div className="field">
              <label htmlFor="mfa-disable-pw">Current password</label>
              <input
                id="mfa-disable-pw"
                className="inp"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            <button type="submit" className="b dest" disabled={busy || !password}>
              {busy && <span className="spin" />}
              Disable MFA
            </button>
          </form>
        )}
      </div>
    </>
  );
}

const THEMES: { id: ThemeChoice; label: string }[] = [
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
  { id: 'system', label: 'System' },
];

/** Light / Dark / System (src/lib/theme.ts): kept on this device, applied before first paint. */
function Appearance() {
  const choice = useThemeChoice();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  // Three menu radio items in a group: arrows move the choice, as in any segmented control.
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const i = THEMES.findIndex((t) => t.id === choice);
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (i + step + THEMES.length) % THEMES.length;
    setThemeChoice(THEMES[next].id);
    refs.current[next]?.focus();
  };
  return (
    <div className="appear">
      <span className="lbl" id="appear-l">Appearance</span>
      <div className="segw" role="group" aria-labelledby="appear-l" onKeyDown={onKey}>
        {THEMES.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="menuitemradio"
            aria-checked={choice === t.id}
            tabIndex={choice === t.id ? 0 : -1}
            className={`sg${choice === t.id ? ' on' : ''}`}
            onClick={() => setThemeChoice(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
    </div>
  );
}
