// The Executive workspace shell (DESIGN.md, "The Quiet Instrument"): a dark sidebar with the
// sections, a toolbar with search, share and export, and the page. On a phone the sidebar
// becomes a bottom tab bar; "More" opens the full list as a drawer.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AccountMenu, MfaDialog, WorkspaceMenu, useWorkspaceState } from '../../app/TopBar';
import { canAdmin, useSession } from '../../app/Session';
import { useRiskSummary } from '../../api/queries';
import { PORTAL_META } from '../../api/portal';
import { exportBrief } from '../../app/exportBrief';
import { fmtInt, initials } from '../../lib/format';
import { Link, navigate, useLocation } from '../../lib/router';
import './workspace.css';
import './hig.css';

const icons = {
  overview: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  brief: 'M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h5',
  risks: 'M10.2 4.4a2 2 0 0 1 3.6 0l8 14A1.8 1.8 0 0 1 20 21H4a1.8 1.8 0 0 1-1.8-2.6zM12 9v5m0 3v.1',
  scenarios: 'M6 3v12M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6M18 9c0 6-12 3-12 6',
  sources: 'M12 3c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6',
  compliance: 'M12 2.5l8 3.5v6c0 5-3.4 8.6-8 10-4.6-1.4-8-5-8-10V6zM8.5 12l2.5 2.5 4.5-5',
  admin: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6M10 2h4l.7 2.6 2 .9 2.6-1 2 3.5-2 2 .1 3.5 2 2-2.1 3.7-2.8-.9-2 1-.5 2.7h-4l-.7-2.7-2-1-2.6.9-2.1-3.7 2-2V10l-2-2 2-3.5 2.7 1 2-.9z',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  sidebar: 'M3 5h18v14H3zM9 5v14',
  share: 'M12 15V3m0 0L8 7m4-4 4 4M5 11v9h14v-9',
  search: 'M3 10a7 7 0 1 0 14 0 7 7 0 1 0-14 0m12 5 6 6',
  key: 'M11 6a6 6 0 1 1 1 7L6 19H3v-3l7-7zM16 7h.1',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 15v2',
  arrow: 'M9 5l7 7-7 7',
  chevron: 'M9 6l6 6-6 6',
  menu: 'M3 6h18M3 12h18M3 18h18',
  play: 'M6 3l14 9-14 9z',
  circle: 'M4 12a8 8 0 1 0 16 0 8 8 0 0 0-16 0',
  globe: 'M2 12a10 10 0 1 0 20 0 10 10 0 0 0-20 0M7 12a5 10 0 1 0 10 0 5 10 0 0 0-10 0M3 9h18M3 15h18',
  sun: 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  moon: 'M20 15A9 9 0 0 1 9 3a9 9 0 1 0 11 12Z',
};

export function Glyph({ name, size = 18 }: { name: keyof typeof icons; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" fill="none"><path d={icons[name]} /></svg>;
}

type Key = 'overview' | 'brief' | 'risks' | 'scenarios' | 'sources' | 'compliance' | 'admin';
const SECTIONS: { key: Key; label: string; to: string; group?: string }[] = [
  { key: 'overview', label: 'Overview', to: '/executive' },
  { key: 'brief', label: 'Executive brief', to: '/executive?panel=brief' },
  { key: 'risks', label: 'Risks', to: '/register' },
  { key: 'scenarios', label: 'Scenarios', to: '/scenarios' },
  { key: 'sources', label: 'Sources', to: '/connect', group: 'Workspace' },
  { key: 'compliance', label: 'Compliance', to: '/compliance' },
  { key: 'admin', label: 'Admin', to: '/admin' },
];
const LOCK_HINT = 'Unlocks after your first source';
const TABS: Key[] = ['overview', 'brief', 'risks', 'scenarios'];
const TAB_LABEL: Partial<Record<Key, string>> = { brief: 'Brief' };

/** Export is the toolbar's main action unless the page has its own (a decision waiting). */
function ExportAction() {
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
    <button type="button" className="btn pri exp" onClick={() => void run()} disabled={busy} aria-busy={busy}
      title={failed ? 'The brief did not download. Try again.' : 'Download today’s brief'}>
      {busy && <span className="spin" />}{failed ? 'Try again' : 'Export…'}
    </button>
  );
}

function ShareAction() {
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
  return <>
    <button type="button" className="hib" title="Copy a link to this page" aria-label="Copy a link to this page" onClick={() => void share()}><Glyph name="share" /></button>
    <span className="vh" role="status">{copied ? 'Link copied' : ''}</span>
  </>;
}

export function ExecutiveFrame({ children, onJump }: { children: ReactNode; onJump: () => void }) {
  const { path, query } = useLocation();
  const { role, user, workspace, portalRole } = useSession();
  const { ready, broken } = useWorkspaceState();
  const summary = useRiskSummary(workspace.id);
  const showAdmin = canAdmin(role, portalRole);
  const active: Key | string = path === '/executive' ? (query.get('panel') === 'brief' ? 'brief' : 'overview')
    : path.startsWith('/risks') || path === '/register' ? 'risks'
    : path.startsWith('/sources') || path === '/connect' ? 'sources' : path.slice(1);
  const [open, setOpen] = useState<'ws' | 'acct' | 'mfa' | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const rail = useRef<HTMLElement>(null);
  const close = () => setOpen(null);
  // People with only the executive role never see the switch to the Risk manager.
  const switcher = portalRole !== 'executive';
  const access = portalRole === 'executive' ? 'Executive, view only' : PORTAL_META[portalRole].label;
  const stories = summary.data?.story_count;

  useEffect(() => {
    setDrawer(false);
    setOpen(null);
  }, [path, active, workspace.id]);
  useEffect(() => {
    if (!drawer) return;
    rail.current?.querySelector<HTMLElement>('nav a[aria-current="page"], nav a')?.focus();
    const desktop = window.matchMedia('(min-width: 761px)');
    const resize = () => { if (desktop.matches) setDrawer(false); };
    desktop.addEventListener('change', resize);
    return () => desktop.removeEventListener('change', resize);
  }, [drawer]);
  useEffect(() => {
    if (!drawer || open) return;
    const dismiss = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDrawer(false);
        more.current?.focus();
      }
    };
    window.addEventListener('keydown', dismiss);
    return () => window.removeEventListener('keydown', dismiss);
  }, [drawer, open]);

  const blockedKey = (key: Key) => !ready && (key === 'risks' || key === 'scenarios' || key === 'brief');
  const lastBlocked = SECTIONS.filter(({ key }) => blockedKey(key)).map(({ key }) => key).pop();
  const badge = (key: Key) => key === 'risks' && stories != null ? <span className="bdg">{fmtInt(stories)}</span>
    : key === 'sources' && broken.length ? <span className="bdg warn">{broken.length === 1 ? '1 issue' : `${broken.length} issues`}</span> : null;

  return <div className={'ed hx win' + (collapsed ? ' collapsed' : '') + (drawer ? ' drawer' : '')}>
    <a className="skip" href="#hx-main">Skip to content</a>
    {drawer && <button className="shade" aria-label="Close sections" onClick={() => setDrawer(false)} />}
    <aside id="hx-sections" ref={rail} className="hside" aria-label="Sections">
      <div className="wsm"><WorkspaceMenu expanded open={open === 'ws'} onToggle={() => setOpen(open === 'ws' ? null : 'ws')} onClose={close} /></div>
      <nav aria-label="Main">
        {SECTIONS.map(({ key, label, to, group }) => {
          if (key === 'admin' && !showAdmin) return null;
          return <div key={key}>
            {group && <p className="hsg">{group}</p>}
            {blockedKey(key)
              ? <span className="si off" title={LOCK_HINT} aria-disabled="true" aria-describedby="hx-lock-hint"><Glyph name={key} /><span>{label}</span><Glyph name="lock" size={14} /></span>
              : <Link className="si" to={to} title={label} aria-current={active === key ? 'page' : undefined} onClick={() => setDrawer(false)}>
                <Glyph name={key} /><span>{label}</span>{badge(key)}
              </Link>}
            {key === lastBlocked && <p id="hx-lock-hint" className="lockhint">{LOCK_HINT}</p>}
          </div>;
        })}
        {switcher && <button type="button" className="si swr" onClick={() => navigate('/dashboard')}><Glyph name="globe" /><span>Open Risk manager</span></button>}
      </nav>
      <footer className="uacct">
        <AccountMenu open={open === 'acct'} onToggle={() => setOpen(open === 'acct' ? null : 'acct')} onClose={close}
          onOpenMfa={() => setOpen('mfa')} showAdmin={showAdmin} label={initials(user.display_name, user.email)} />
        <span className="hat"><b>{user.display_name || user.email}</b><small>{access}</small></span>
      </footer>
    </aside>
    <div className="hmain" inert={drawer}>
      <header className="htb">
        <div className="tg1">
          <button type="button" className="hib sbt" aria-controls="hx-sections" aria-expanded={!collapsed}
            title={collapsed ? 'Show sidebar' : 'Hide sidebar'} aria-label={collapsed ? 'Show sidebar' : 'Hide sidebar'} onClick={() => setCollapsed(!collapsed)}>
            <Glyph name="sidebar" />
          </button>
          <span className="tws">{workspace.name}</span>
        </div>
        <div className="tg2">
          {switcher && <div className="segc" role="group" aria-label="View">
            <button type="button" aria-pressed="false" onClick={() => navigate('/dashboard')}>Risk manager</button>
            <button type="button" aria-pressed="true">Executive</button>
          </div>}
        </div>
        <div className="tg3">
          <button type="button" className="srch" onClick={onJump} aria-keyshortcuts="Meta+K Control+K">
            <Glyph name="search" size={15} /><span>Ask or search</span><kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K'}</kbd>
          </button>
          <button type="button" className="hib srch-ic" aria-label="Ask or search" onClick={onJump}><Glyph name="search" /></button>
          <ShareAction />
          <ExportAction />
        </div>
      </header>
      <div id="hx-main" tabIndex={-1} className={'ed-view ed-' + active} key={path + active + workspace.id}>{children}</div>
    </div>
    <nav className="tabbar" aria-label="Sections">
      {TABS.map((key) => {
        const s = SECTIONS.find((x) => x.key === key)!;
        return blockedKey(key)
          ? <span key={key} className="off" aria-disabled="true" aria-describedby="hx-lock-hint" title={LOCK_HINT}><Glyph name={key} size={22} />{TAB_LABEL[key] ?? s.label}</span>
          : <Link key={key} to={s.to} aria-current={active === key ? 'page' : undefined}><Glyph name={key} size={22} />{TAB_LABEL[key] ?? s.label}</Link>;
      })}
      <button ref={more} type="button" aria-controls="hx-sections" aria-expanded={drawer}
        className={['sources', 'compliance', 'admin'].includes(active) ? 'on' : undefined} onClick={() => setDrawer(true)}><Glyph name="more" size={22} />More</button>
    </nav>
    {open === 'mfa' && <MfaDialog onClose={close} />}
  </div>;
}
