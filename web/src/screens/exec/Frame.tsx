import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AccountMenu, MfaDialog, WorkspaceMenu, useWorkspaceState } from '../../app/TopBar';
import { canAdmin, useSession } from '../../app/Session';
import { PORTAL_META } from '../../api/portal';
import { initials } from '../../lib/format';
import { Link, navigate, useLocation } from '../../lib/router';
import { useThemeChoice, setThemeChoice } from '../../lib/theme';
import './workspace.css';

const icons = {
  overview: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  brief: 'M4 20v-6m5 6V9m5 11V4m5 16V11',
  risks: 'M10.2 4.4a2 2 0 0 1 3.6 0l8 14A1.8 1.8 0 0 1 20 21H4a1.8 1.8 0 0 1-1.8-2.6zM12 9v5m0 3v.1',
  scenarios: 'M9 5a3 3 0 1 0 6 0 3 3 0 0 0-6 0M2 18a3 3 0 1 0 6 0 3 3 0 0 0-6 0M16 18a3 3 0 1 0 6 0 3 3 0 0 0-6 0M10.5 8l-4 7m7-7 4 7M8 18h8',
  sources: 'm2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  compliance: 'M4 6l8-4 8 4v6q0 6-8 10-8-4-8-10zM9 12l2 2 4-5',
  admin: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6M10 2h4l.7 2.6 2 .9 2.6-1 2 3.5-2 2 .1 3.5 2 2-2.1 3.7-2.8-.9-2 1-.5 2.7h-4l-.7-2.7-2-1-2.6.9-2.1-3.7 2-2V10l-2-2 2-3.5 2.7 1 2-.9z',
  sun: 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  moon: 'M20 15A9 9 0 0 1 9 3a9 9 0 1 0 11 12Z',
  globe: 'M2 12a10 10 0 1 0 20 0 10 10 0 0 0-20 0M7 12a5 10 0 1 0 10 0 5 10 0 0 0-10 0M3 9h18M3 15h18',
  search: 'M3 10a7 7 0 1 0 14 0 7 7 0 1 0-14 0m12 5 6 6',
  key: 'M11 6a6 6 0 1 1 1 7L6 19H3v-3l7-7zM16 7h.1',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 15v2',
  arrow: 'M9 5l7 7-7 7',
  menu: 'M3 6h18M3 12h18M3 18h18',
  play: 'M6 3l14 9-14 9z',
  circle: 'M4 12a8 8 0 1 0 16 0 8 8 0 0 0-16 0',
};

export function Glyph({ name }: { name: keyof typeof icons }) {
  return <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" fill="none"><path d={icons[name]} /></svg>;
}

const sections = [
  ['overview','Overview','/executive'], ['brief','Executive brief','/executive?panel=brief'],
  ['risks','Risks','/register'], ['scenarios','Scenarios','/scenarios'],
  ['sources','Sources','/connect'], ['compliance','Compliance','/compliance'], ['admin','Admin','/admin'],
] as const;

export function ExecutiveFrame({ children, onJump }: { children: ReactNode; onJump: () => void }) {
  const { path, query } = useLocation();
  const { role, user, workspace, portalRole } = useSession();
  const { ready } = useWorkspaceState();
  const showAdmin = canAdmin(role, portalRole);
  const active = path === '/executive' ? (query.get('panel') === 'brief' ? 'brief' : 'overview')
    : path.startsWith('/risks') || path === '/register' ? 'risks'
    : path.startsWith('/sources') || path === '/connect' ? 'sources' : path.slice(1);
  const [open, setOpen] = useState<'ws' | 'acct' | 'mfa' | null>(null);
  const [drawer, setDrawer] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const rail = useRef<HTMLElement>(null);
  const light = useThemeChoice() === 'light';
  const close = () => setOpen(null);
  useEffect(() => {
    setDrawer(false);
    setOpen(null);
  }, [path, active, workspace.id]);
  useEffect(() => {
    if (!drawer) return;
    const desktop = window.matchMedia('(min-width: 861px)');
    const resize = () => { if (desktop.matches) setDrawer(false); };
    rail.current?.querySelector<HTMLElement>('nav a[aria-current="page"], nav a')?.focus();
    desktop.addEventListener('change', resize);
    return () => desktop.removeEventListener('change', resize);
  }, [drawer]);
  useEffect(() => {
    if (!drawer || open) return;
    const dismiss = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDrawer(false);
        trigger.current?.focus();
      }
    };
    window.addEventListener('keydown', dismiss);
    return () => window.removeEventListener('keydown', dismiss);
  }, [drawer, open]);

  return <div className={'ed' + (light ? ' ed-light' : '')}>
    <header className="ed-bar">
      <button ref={trigger} className="ed-menu" aria-controls="ed-navigation" aria-label="Sections" aria-expanded={drawer} onClick={() => setDrawer(!drawer)}><Glyph name="menu" /></button>
      <Link className="ed-brand" to="/executive" aria-label="RiskPredict AI"><Glyph name="globe" /><span>RISKPREDICT AI</span></Link>
      <div className="ed-switch" role="group" aria-label="View">
        <button aria-pressed="false" onClick={() => navigate('/dashboard')}>Risk manager</button>
        <button aria-pressed="true" onClick={() => navigate('/executive')}>Executive</button>
      </div>
      <button aria-label={light ? 'Dark mode' : 'Light mode'} onClick={() => setThemeChoice(light ? 'dark' : 'light')}><Glyph name={light ? 'moon' : 'sun'} /></button>
    </header>
    {drawer && <button className="ed-shade" aria-label="Close navigation" onClick={() => setDrawer(false)} />}
    <aside id="ed-navigation" ref={rail} className={'ed-rail' + (drawer ? ' ed-open' : '')}>
      <WorkspaceMenu expanded open={open === 'ws'} onToggle={() => setOpen(open === 'ws' ? null : 'ws')} onClose={close} />
      <nav aria-label="Main">
        {sections.map(([key, label, to]) => {
          if (key === 'admin' && !showAdmin) return null;
          const blocked = !ready && ['risks','scenarios','brief'].includes(key);
          return <div key={key}>
            {(key === 'overview' || key === 'sources') && <div className="ed-label">{key === 'overview' ? 'Review' : 'Workspace'}</div>}
            {blocked ? <span className="ed-disabled" title="Connect a source first"><Glyph name={key} />{label}</span> :
              <Link to={to} aria-current={active === key ? 'page' : undefined} onClick={() => setDrawer(false)}><Glyph name={key} />{label}</Link>}
          </div>;
        })}
      </nav>
      <footer>
        <AccountMenu open={open === 'acct'} onToggle={() => setOpen(open === 'acct' ? null : 'acct')} onClose={close}
          onOpenMfa={() => setOpen('mfa')} showAdmin={showAdmin} label={initials(user.display_name, user.email)} />
        <span><small>Portal</small>{PORTAL_META[portalRole].shortLabel}</span>
        <button aria-label="Jump to" title="Jump to (⌘K)" onClick={() => { setDrawer(false); onJump(); }}><Glyph name="search" /></button>
      </footer>
    </aside>
    <div inert={drawer} className={'ed-view ed-' + active} key={path + active + workspace.id}>{children}</div>
    {open === 'mfa' && <MfaDialog onClose={close} />}
  </div>;
}
