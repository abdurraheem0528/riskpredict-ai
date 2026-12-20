// System Admin Panel: overview & system health, workspace user & role management,
// RBAC matrix, alert thresholds & notification templates, security/MFA policies, and immutable audit trail.
import { useEffect, useMemo, useState, type CSSProperties, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  PORTAL_META,
  disableMfa,
  fetchAdminAuditLogs,
  fetchAdminOverview,
  fetchAdminUsers,
  fetchPortalProfile,
  fetchSecurityPolicy,
  fetchTemplates,
  fetchThresholds,
  saveTemplate,
  setupMfa,
  updateSecurityPolicy,
  updateThresholds,
  updateUserRole,
  updateUserStatus,
  verifyMfa,
  type AdminAuditLog,
  type NotificationTemplate,
  type PortalRole,
  type WorkspaceRole,
} from '../api/portal';
import { api, unwrap } from '../api/client';
import { errorText } from '../api/errors';
import { useFeedHealth } from '../api/queries';
import { canAdmin, useSession } from '../app/Session';
import { useToast } from '../app/Toast';
import { feedSummary } from '../lib/feeds';
import { fmtDate, fmtHm, fmtInt, fmtUtcTimestamp } from '../lib/format';
import { Link, navigate } from '../lib/router';
import { Icon, type IconName } from '../ui/Icon';
import { ErrorState, SkeletonRows } from '../ui/parts';
import './admin.css';
import './rm/rm-pages.css';
import { AdminOverviewRM } from './rm/AdminOverviewRM';
import { Layer, RowMenu, initials } from './rm/parts';

type AdminTab = 'overview' | 'users' | 'rbac' | 'alerts' | 'security' | 'audit';
type Channel = NotificationTemplate['channel'];

const ALL_PORTAL_ROLES: PortalRole[] = ['system_admin', 'risk_manager', 'compliance_officer', 'executive', 'analyst'];

const SECTIONS: { id: AdminTab; label: string; icon: IconName }[] = [
  { id: 'overview', label: 'Overview & Health', icon: 'overview' },
  { id: 'users', label: 'Users & Roles', icon: 'register' },
  { id: 'rbac', label: 'RBAC Matrix', icon: 'cyber' },
  { id: 'alerts', label: 'Thresholds & Templates', icon: 'alerts' },
  { id: 'security', label: 'Security & MFA', icon: 'cyber' },
  { id: 'audit', label: 'Audit Trail', icon: 'clock' },
];

const MANAGER_SECTIONS: { id: AdminTab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'users', label: 'Users' },
  { id: 'rbac', label: 'Roles and permissions' },
  { id: 'alerts', label: 'Alerts' },
  { id: 'security', label: 'Security' },
  { id: 'audit', label: 'Audit' },
];

type AccessLevel = 'Full Access' | 'Read / Write' | 'Read-Only' | 'No Access';

const RBAC_MODULES: { module: string; perms: Record<PortalRole, AccessLevel> }[] = [
  {
    module: 'Risk Dashboard',
    perms: {
      system_admin: 'Full Access',
      risk_manager: 'Read / Write',
      compliance_officer: 'Read-Only',
      executive: 'Read-Only',
      analyst: 'Read / Write',
    },
  },
  {
    module: 'Risk Register & Tasks',
    perms: {
      system_admin: 'Full Access',
      risk_manager: 'Read / Write',
      compliance_officer: 'Read / Write',
      executive: 'Read-Only',
      analyst: 'Read / Write',
    },
  },
  {
    module: 'Scenarios',
    perms: {
      system_admin: 'Full Access',
      risk_manager: 'Read / Write',
      compliance_officer: 'Read-Only',
      executive: 'Read-Only',
      analyst: 'Read / Write',
    },
  },
  {
    module: 'Compliance',
    perms: {
      system_admin: 'Full Access',
      risk_manager: 'Read-Only',
      compliance_officer: 'Full Access',
      executive: 'Read-Only',
      analyst: 'Read-Only',
    },
  },
  {
    module: 'Executive Brief',
    perms: {
      system_admin: 'Full Access',
      risk_manager: 'Read-Only',
      compliance_officer: 'Read-Only',
      executive: 'Read-Only',
      analyst: 'Read-Only',
    },
  },
  {
    module: 'Admin & Audit',
    perms: {
      system_admin: 'Full Access',
      risk_manager: 'No Access',
      compliance_officer: 'No Access',
      executive: 'No Access',
      analyst: 'No Access',
    },
  },
];

function portalRoleLabel(role: PortalRole): string {
  return PORTAL_META[role]?.label ?? role;
}

function badgeClassForAccess(level: AccessLevel): string {
  if (level === 'Full Access' || level === 'Read / Write') return 'abadge ok';
  if (level === 'Read-Only') return 'abadge ro';
  return 'abadge neutral';
}

function formatTs(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${fmtDate(d)}, ${fmtHm(d)}`;
}

function renderTemplateTokens(text: string, userName: string): string {
  return text
    .replace(/\{\{\s*risk_name\s*\}\}/g, 'Port of Rotterdam Shipping Congestion')
    .replace(/\{\{\s*score\s*\}\}/g, '78')
    .replace(/\{\{\s*user_name\s*\}\}/g, userName);
}

function csvCell(value: unknown): string {
  const s = value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  return `"${s.replace(/"/g, '""')}"`;
}

import { useLocation } from '../lib/router';

export function Admin() {
  const executive = useLocation().query.get('view') === 'executive';
  const { user, workspace, role, portalRole, mfaEnabled } = useSession();
  const [tab, setTab] = useState<AdminTab>(executive ? 'users' : 'overview');
  const allowed = canAdmin(role, portalRole);

  if (!allowed) {
    return (
      <div className="adenied-wrap">
        <section className="adenied" role="region" aria-label="403 Access Restricted">
          <span className="adenied-code">403 Forbidden</span>
          <h1 className="h2">403 Access Restricted</h1>
          <p className="body15" style={{ margin: 0 }}>
            {portalRole === 'executive'
              ? 'Executive accounts have read-only access, even if you own this workspace. Switching views keeps the same permissions.'
              : 'Only workspace owners and admins can manage users, security policies, thresholds and audit logs.'}
          </p>
          <p className="t13" style={{ margin: 0 }}>
            Current workspace role: <strong className="ink">{role}</strong> ({portalRoleLabel(portalRole)}). Contact a
            System Administrator if you need elevated permissions.
          </p>
          <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
            <button type="button" className="b pri" onClick={() => navigate('/dashboard')}>
              Return to dashboard
            </button>
          </div>
        </section>
      </div>
    );
  }

  if (!executive) {
    return (
      <div className="apage rmp rm-admin" role="main" aria-label="Admin">
        <div className="p-page">
          <nav className="rm-admin-tabs" aria-label="Admin sections">
            {MANAGER_SECTIONS.map(({ id, label }) => <button key={id} type="button" aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>{label}</button>)}
          </nav>
          {tab === 'overview' && <AdminOverviewRM ws={workspace.id} onAudit={() => setTab('audit')} />}
          {tab === 'users' && <UsersSection ws={workspace.id} currentUserId={user.id} manager />}
          {tab === 'rbac' && <RbacSectionRM ws={workspace.id} />}
          {tab === 'alerts' && <AlertsSection ws={workspace.id} userName={user.display_name || user.email} manager />}
          {tab === 'security' && <SecuritySection ws={workspace.id} initialMfaEnabled={mfaEnabled} manager />}
          {tab === 'audit' && <AuditSection ws={workspace.id} manager />}
        </div>
      </div>
    );
  }

  return (
    <div className="apage">
      <aside className="aside" aria-label="Admin sections">
        <div className="aside-head">
          <span className="aside-eyebrow">System Administration</span>
          <h1 className="aside-title">{executive ? 'Admin' : workspace.name}</h1>
        </div>
        <nav className="anav" aria-label="Admin navigation">
          {SECTIONS.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`anav-btn${tab === s.id ? ' on' : ''}`}
              aria-current={tab === s.id ? 'page' : undefined}
              onClick={() => setTab(s.id)}
            >
              <Icon name={s.icon} size={16} />
              <span>{s.label}</span>
            </button>
          ))}
        </nav>
      </aside>

      <main className="amain">
        {tab === 'overview' && <OverviewSection ws={workspace.id} />}
        {tab === 'users' && <UsersSection ws={workspace.id} currentUserId={user.id} />}
        {tab === 'rbac' && <RbacSection />}
        {tab === 'alerts' && <AlertsSection ws={workspace.id} userName={user.display_name || user.email} />}
        {tab === 'security' && <SecuritySection ws={workspace.id} initialMfaEnabled={mfaEnabled} />}
        {tab === 'audit' && <AuditSection ws={workspace.id} />}
      </main>
    </div>
  );
}

function OverviewSection({ ws }: { ws: string }) {
  const q = useQuery({
    queryKey: [ws, 'admin', 'overview'],
    queryFn: () => fetchAdminOverview(ws),
  });
  const feedHealth = useFeedHealth();

  if (q.isPending) return <SkeletonRows n={5} h={52} />;
  if (q.isError) return <ErrorState error={q.error} title="System overview did not load" retry={() => void q.refetch()} />;

  const d = q.data;
  const feeds = feedSummary(feedHealth.data);
  const audit24h = d.audit_events_24h ?? 0;
  const feedCount = feedHealth.data ? `${feeds.live} of ${feeds.total}` : '—';
  const feedStatus = feedHealth.isPending ? 'Checking feeds' : !feedHealth.data ? 'Feeds unavailable' :
    !feeds.total ? 'No feeds have run yet' : 'Feeds reporting at last check';

  return (
    <>
      <div className="aheader">
        <div className="aheader-text">
          <h2>Overview &amp; System Health</h2>
          <span className="t13">Workspace telemetry, global data feed ingestion status, and recent security activity.</span>
        </div>
        <div className="aheader-actions">
          <Link to="/connect" className="abtn pri">
            <Icon name="sources" size={14} />
            Manage data sources
          </Link>
        </div>
      </div>

      <div className="akpis">
        <div className="akpi">
          <span className="akpi-label">Active users</span>
          <span className="akpi-val">{fmtInt(d.active_users ?? 0)}</span>
          <span className="akpi-sub">
            {fmtInt(d.total_users ?? d.active_users ?? 0)} total workspace accounts
          </span>
        </div>
        <div className="akpi">
          <span className="akpi-label">Feeds health</span>
          <span className="akpi-val">
            {feedCount}
          </span>
          <span className="akpi-sub">{feedStatus}</span>
        </div>
        <div className="akpi">
          <span className="akpi-label">Open risks</span>
          <span className="akpi-val">{fmtInt(d.open_risks ?? 0)}</span>
          <span className="akpi-sub">Active scored risks in workspace</span>
        </div>
        <div className="akpi">
          <span className="akpi-label">Audit events (24h)</span>
          <span className="akpi-val">{fmtInt(audit24h)}</span>
          <span className="akpi-sub">Recorded immutable governance logs</span>
        </div>
      </div>

      <div className="agrid2">
        <section className="acard" aria-label="API service status">
          <div className="acard-head">
            <h3>API &amp; Security Controls</h3>
            <span className={d.api_status === 'down' ? 'abadge bad' : d.api_status === 'degraded' ? 'abadge warn' : 'abadge ok'}>
              {d.api_status ?? 'healthy'}
            </span>
          </div>
          <div className="kv">
            <span>Tenant isolation</span>
            <span>PostgreSQL RLS Enforced</span>
          </div>
          <div className="kv">
            <span>Session timeout</span>
            <span>{d.security_policy?.session_timeout_minutes ?? 60} min</span>
          </div>
          <div className="kv">
            <span>Audit logging</span>
            <span>Append-only enabled</span>
          </div>
        </section>

        <section className="acard" aria-label="Ingestion pipeline status">
          <div className="acard-head">
            <h3>Data Ingestion &amp; Feeds</h3>
            {feeds.total > 0 && (
              <span className={feeds.tone === 'live' ? 'abadge ok' : 'abadge warn'}>
                {feeds.tone === 'live' ? 'Operational' : 'Degraded'}
              </span>
            )}
          </div>
          <div className="kv">
            <span>{feedStatus}</span>
            <span>{feedCount}</span>
          </div>
          <div className="kv">
            <span>Active sources</span>
            <span>{d.sources_count != null ? fmtInt(d.sources_count) : 'Active'}</span>
          </div>
          <div style={{ marginTop: 4 }}>
            <Link to="/connect" className="abtn">
              Open source connections
              <Icon name="chev" size={14} />
            </Link>
          </div>
        </section>
      </div>
    </>
  );
}

function AddMember({ ws }: { ws: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [email, setEmail] = useState('');
  const [portal, setPortal] = useState<PortalRole>('analyst');
  const tier = portal === 'executive' ? 'viewer' : portal === 'system_admin' ? 'admin' : 'editor';
  const add = useMutation({
    mutationFn: () => unwrap(api.POST('/v1/workspaces/{workspace_id}/members', {
      params: { path: { workspace_id: ws } },
      body: { email: email.trim(), role: tier, portal_role: portal },
    })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [ws, 'admin'] });
      setAdding(false);
      setEmail('');
      setPortal('analyst');
      toast({ text: 'Member added to this workspace.' });
    },
  });
  const cancel = () => { if (!add.isPending) setAdding(false); };
  return <>
    <button className="p-btn pri" type="button" onClick={() => { add.reset(); setAdding(true); }}>Add member</button>
    {adding && <Layer label="Add workspace member" onClose={cancel}>
      <form className="rm-admin-editor" onSubmit={(e) => { e.preventDefault(); if (!add.isPending) add.mutate(); }}>
        <h2>Add member</h2>
        <p>Use the email of an existing RiskPredict account. Access starts immediately.</p>
        <div className="p-fgrid">
          <label className="p-field full"><span>Account email</span>
            <input type="email" required maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} disabled={add.isPending} />
          </label>
          <label className="p-field full"><span>Portal role</span>
            <select value={portal} onChange={(e) => setPortal(e.target.value as PortalRole)} disabled={add.isPending}>
              {ALL_PORTAL_ROLES.map((role) => <option key={role} value={role}>{portalRoleLabel(role)}</option>)}
            </select>
            <small>Workspace access will be {tier}.</small>
          </label>
        </div>
        {add.isError && <p role="alert" className="err">{errorText(add.error)}</p>}
        <div className="p-dact">
          <button type="button" className="p-btn" disabled={add.isPending} onClick={cancel}>Cancel</button>
          <button type="submit" className="p-btn pri" disabled={!email.trim() || add.isPending}>{add.isPending ? 'Adding…' : 'Add to workspace'}</button>
        </div>
      </form>
    </Layer>}
  </>;
}

function UsersSection({ ws, currentUserId, manager = false }: { ws: string; currentUserId: string; manager?: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({
    queryKey: [ws, 'admin', 'users'],
    queryFn: () => fetchAdminUsers(ws),
  });

  const [statusId, setStatusId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [nextTier, setNextTier] = useState<WorkspaceRole>('editor');
  const [nextPortalRole, setNextPortalRole] = useState<PortalRole>('analyst');
  const [reason, setReason] = useState('');
  const [reasonErr, setReasonErr] = useState<string | null>(null);

  const roleMut = useMutation({
    mutationFn: (vars: { userId: string; role: WorkspaceRole; portal_role: PortalRole; reason: string }) =>
      updateUserRole(ws, vars.userId, {
        role: vars.role,
        portal_role: vars.portal_role,
        reason: vars.reason,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [ws, 'admin', 'users'] });
      void qc.invalidateQueries({ queryKey: [ws, 'admin', 'audit'] });
      setEditingId(null);
      setReason('');
      setReasonErr(null);
      toast({ text: 'User role updated and recorded in audit trail.' });
    },
    onError: (err) => toast({ text: errorText(err) }),
  });

  const statusMut = useMutation({
    mutationFn: (vars: { userId: string; status: 'active' | 'suspended' }) =>
      updateUserStatus(ws, vars.userId, vars.status),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries({ queryKey: [ws, 'admin', 'users'] });
      void qc.invalidateQueries({ queryKey: [ws, 'admin', 'audit'] });
      setStatusId(null);
      toast({ text: vars.status === 'suspended' ? 'User suspended.' : 'User reinstated.' });
    },
    onError: (err) => toast({ text: errorText(err) }),
  });

  if (q.isPending) return <SkeletonRows n={5} h={44} />;
  if (q.isError) return <ErrorState error={q.error} title="Workspace users did not load" retry={() => void q.refetch()} />;

  const users = q.data.items ?? [];
  const editingUser = users.find((u) => u.id === editingId) ?? null;

  const openEditor = (u: (typeof users)[number]) => {
    setEditingId(u.id);
    setNextTier(u.role);
    setNextPortalRole(u.portal_role);
    setReason('');
    setReasonErr(null);
  };

  const submitRole = (e: FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    const trimmed = reason.trim();
    if (trimmed.length < 10) {
      setReasonErr('Please provide an audit reason of at least 10 characters.');
      return;
    }
    setReasonErr(null);
    roleMut.mutate({ userId: editingUser.id, role: nextTier, portal_role: nextPortalRole, reason: trimmed });
  };

  if (manager) {
    const changing = users.find((u) => u.id === statusId);
    const active = users.filter((u) => u.status === 'active' && !u.disabled).length;
    return <>
      <header className="p-phead"><div>
        <h1>Users and roles</h1>
        <p>Assign workspace tiers and portal roles with an audit reason. You cannot change your own role.</p>
      </div><span className="p-ctr">{users.length} accounts · {active} active</span><AddMember ws={ws} /></header>
      <section className="p-grp" aria-label="Workspace users">
        {!users.length ? <p className="p-empty">No workspace users.</p> :
        <div className="p-tblw rm-admin-users"><table className="p-tbl" aria-label="Users and roles">
          <thead><tr><th scope="col">Name</th><th scope="col">Workspace tier</th><th scope="col">Portal role</th><th scope="col">Two-factor</th><th scope="col">Status</th><th scope="col">Actions</th></tr></thead>
          <tbody>{users.map((u) => {
            const self = u.id === currentUserId;
            const name = u.display_name || u.email;
            const suspended = u.status === 'suspended' || u.disabled;
            return <tr key={u.id}>
              <td><span className="p-who"><span className="p-av" aria-hidden="true">{initials(name)}</span><span className="rt"><b>{name}{self ? ' (You)' : ''}</b><small>{u.email}</small><small className="rm-admin-role-phone">{portalRoleLabel(u.portal_role)} · Two-factor {u.mfa_enabled ? 'on' : 'off'}{suspended ? ' · Suspended' : ''}</small></span></span></td>
              <td><span className="p-bd out">{u.role}</span></td>
              <td>{portalRoleLabel(u.portal_role)}</td>
              <td><span className={u.mfa_enabled ? 'p-st' : 'p-st mut'}>{u.mfa_enabled ? 'On' : 'Off'}</span></td>
              <td><span className={suspended ? 'p-st mut' : 'p-st'}>{suspended ? 'Suspended' : 'Active'}</span><small>{formatTs(u.last_sign_in_at ?? u.last_login_at)}</small></td>
              <td><RowMenu label={'Actions for ' + name} items={[
                { label: 'Change role', disabled: self, run: () => openEditor(u) },
                { label: suspended ? 'Reinstate' : 'Suspend', disabled: self || statusMut.isPending, run: () => setStatusId(u.id) },
              ]} /></td>
            </tr>;
          })}</tbody>
        </table></div>}
      </section>
      {editingUser && <Layer label={'Change role for ' + (editingUser.display_name || editingUser.email)} onClose={() => setEditingId(null)}>
        <form className="rm-admin-editor" onSubmit={submitRole}>
          <h2>Change role for {editingUser.display_name || editingUser.email}</h2>
          <p>{editingUser.role} tier. Currently {portalRoleLabel(editingUser.portal_role)}.</p>
          <div className="p-fgrid">
            <label className="p-field"><span>Workspace tier</span><select value={nextTier} onChange={(e) => setNextTier(e.target.value as WorkspaceRole)}>
              <option value="owner">Owner</option><option value="admin">Admin</option><option value="editor">Editor</option><option value="viewer">Viewer</option>
            </select></label>
            <fieldset className="rm-admin-role-field full"><legend>Portal role</legend>
              {ALL_PORTAL_ROLES.map((pr) => <label key={pr} className="p-chk"><input type="radio" name="rm-portal-role" value={pr} checked={pr === nextPortalRole} onChange={() => setNextPortalRole(pr)} />{portalRoleLabel(pr)}</label>)}
            </fieldset>
            <label className="p-field full"><span>Audit reason (10 characters minimum)</span><textarea value={reason} onChange={(e) => setReason(e.target.value)} required minLength={10} />
              {reasonErr && <small className="err">{reasonErr}</small>}</label>
          </div>
          <div className="p-dact"><button type="button" className="p-btn" onClick={() => setEditingId(null)}>Cancel</button>
            <button type="submit" className="p-btn pri" disabled={roleMut.isPending || reason.trim().length < 10}>{roleMut.isPending ? 'Saving…' : 'Save role change'}</button>
          </div>
        </form>
      </Layer>}
      {changing && <Layer kind="alertdialog" label={(changing.disabled || changing.status === 'suspended' ? 'Reinstate ' : 'Suspend ') + (changing.display_name || changing.email)} onClose={() => setStatusId(null)}>
        <h2>{changing.disabled || changing.status === 'suspended' ? 'Reinstate' : 'Suspend'} {changing.display_name || changing.email}?</h2>
        <p>This changes whether this account can sign in and is recorded in the audit trail.</p>
        <div className="p-dact"><button type="button" className="p-btn" onClick={() => setStatusId(null)}>Cancel</button>
          <button type="button" className="p-btn pri" disabled={statusMut.isPending} onClick={() => statusMut.mutate({userId: changing.id, status: changing.disabled || changing.status === 'suspended' ? 'active' : 'suspended'})}>
            {statusMut.isPending ? 'Saving…' : changing.disabled || changing.status === 'suspended' ? 'Reinstate account' : 'Suspend account'}
          </button></div>
      </Layer>}
    </>;
  }

  return (
    <>
      <div className="aheader">
        <div className="aheader-text">
          <h2>Users &amp; Role Assignment</h2>
          <span className="t13">
            Assign workspace tiers and portal roles with mandatory audit justification. Self-role modification is blocked.
          </span>
        </div>
        <AddMember ws={ws} />
      </div>

      {editingUser && (
        <form className="adrawer" onSubmit={submitRole} aria-label="Change user role">
          <div className="acard-head">
            <h3>Change role for {editingUser.display_name || editingUser.email}</h3>
            <button type="button" className="abtn" onClick={() => setEditingId(null)}>
              Cancel
            </button>
          </div>
          <div className="aform-row">
            <div className="field">
              <label htmlFor="admin-role-tier">Workspace tier</label>
              <select
                id="admin-role-tier"
                className="sel"
                value={nextTier}
                onChange={(e) => setNextTier(e.target.value as WorkspaceRole)}
              >
                <option value="owner">Owner</option>
                <option value="admin">Admin</option>
                <option value="editor">Editor</option>
                <option value="viewer">Viewer (Read-Only)</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="admin-portal-role">Portal role</label>
              <select
                id="admin-portal-role"
                className="sel"
                value={nextPortalRole}
                onChange={(e) => setNextPortalRole(e.target.value as PortalRole)}
              >
                {ALL_PORTAL_ROLES.map((pr) => (
                  <option key={pr} value={pr}>
                    {portalRoleLabel(pr)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="field">
            <label htmlFor="admin-role-reason">
              Audit reason <span className="t12">(required, minimum 10 characters)</span>
            </label>
            <textarea
              id="admin-role-reason"
              className="atextarea"
              required
              minLength={10}
              placeholder="Explain why this user's role is changing (recorded in the immutable audit log)..."
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                if (reasonErr && e.target.value.trim().length >= 10) setReasonErr(null);
              }}
            />
            <span className={reasonErr ? 'err' : 't12'}>
              {reasonErr ?? `${reason.trim().length} / 10 characters minimum`}
            </span>
          </div>
          <div className="aactions">
            <button type="submit" className="abtn pri" disabled={roleMut.isPending || reason.trim().length < 10}>
              {roleMut.isPending ? 'Saving...' : 'Save role change'}
            </button>
            <button type="button" className="abtn" onClick={() => setEditingId(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      <section className="acard" aria-label="Workspace users">
        <div className="atable-wrap">
          <table className="atable admin-users" role="table">
            <thead>
              <tr role="row">
                <th scope="col" role="columnheader">Email</th>
                <th scope="col" role="columnheader">Name</th>
                <th scope="col" role="columnheader">Workspace Tier</th>
                <th scope="col" role="columnheader">Portal Role</th>
                <th scope="col" role="columnheader">MFA</th>
                <th scope="col" role="columnheader">Status</th>
                <th scope="col" role="columnheader">Last Sign-In</th>
                <th scope="col" role="columnheader">Actions</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => {
                const isSelf = u.id === currentUserId;
                const suspended = u.status === 'suspended' || u.disabled;
                const lastSignIn = u.last_sign_in_at ?? u.last_login_at ?? null;
                return (
                  <tr key={u.id} role="row">
                    <td role="cell" data-label="Email">
                      <span className="ink" style={{ fontWeight: 500 }}>{u.email}</span>
                      {isSelf && <span className="t12" style={{ marginLeft: 6 }}>(You)</span>}
                    </td>
                    <td role="cell" data-label="Name">{u.display_name || '—'}</td>
                    <td role="cell" data-label="Workspace Tier">
                      <span className="abadge neutral">{u.role}</span>
                    </td>
                    <td role="cell" data-label="Portal Role">
                      <span className={u.portal_role === 'executive' ? 'abadge ro' : 'abadge neutral'}>
                        {portalRoleLabel(u.portal_role)}
                      </span>
                    </td>
                    <td role="cell" data-label="MFA">
                      <span className={u.mfa_enabled ? 'abadge ok' : 'abadge neutral'}>
                        {u.mfa_enabled ? 'MFA On' : 'MFA Off'}
                      </span>
                    </td>
                    <td role="cell" data-label="Status">
                      <span className={suspended ? 'abadge bad' : 'abadge ok'}>
                        {suspended ? 'Suspended' : 'Active'}
                      </span>
                    </td>
                    <td className="t12 tnum" role="cell" data-label="Last Sign-In">{formatTs(lastSignIn)}</td>
                    <td role="cell" data-label="Actions">
                      <div className="aactions">
                        <button
                          type="button"
                          className="abtn"
                          disabled={isSelf}
                          title={isSelf ? 'You cannot modify your own role' : `Change role for ${u.email}`}
                          onClick={() => openEditor(u)}
                        >
                          Change role
                        </button>
                        <button
                          type="button"
                          className={suspended ? 'abtn pri' : 'abtn danger'}
                          disabled={isSelf || statusMut.isPending}
                          title={isSelf ? 'You cannot suspend your own account' : undefined}
                          onClick={() => statusMut.mutate({ userId: u.id, status: suspended ? 'active' : 'suspended' })}
                        >
                          {suspended ? 'Reinstate' : 'Suspend'}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

const RBAC_LABELS: Record<string, string> = { dashboard: 'Risk dashboard', risks: 'Risk register and tasks', scenarios: 'Scenarios', compliance: 'Compliance', collaboration: 'Collaboration', admin: 'Admin and audit' };

function RbacSectionRM({ ws }: { ws: string }) {
  const overview = useQuery({ queryKey: [ws, 'admin', 'overview'], queryFn: () => fetchAdminOverview(ws) });
  const users = useQuery({ queryKey: [ws, 'admin', 'users'], queryFn: () => fetchAdminUsers(ws) });
  if (overview.isPending) return <SkeletonRows n={5} h={46} />;
  if (overview.isError) return <ErrorState error={overview.error} title="Roles and permissions did not load" retry={() => void overview.refetch()} />;
  const roles = ALL_PORTAL_ROLES.flatMap((role) => overview.data.rbac_matrix?.find((row) => row.portal_role === role) ?? []);
  const modules = Array.from(new Set(roles.flatMap((r) => Object.keys(r.modules))));
  const owner = users.data?.items.find((u) => u.role === 'owner');
  return <>
    <header className="p-phead"><div><h1>Roles and permissions</h1><p>What each portal role can do in each module. Roles are fixed and cannot be edited here.</p></div></header>
    <div className="p-note">Legend · Full access · Read and write · View only · No access</div>
    {!modules.length ? <p className="p-empty p-grp">The permission matrix is unavailable.</p> :
      <div className="p-grp p-tblw rm-admin-table"><table className="p-tbl" aria-label="Role permissions matrix">
        <thead><tr><th scope="col">Module</th>{roles.map((r) => { const n = users.data?.items.filter((u) => u.portal_role === r.portal_role).length; return <th scope="col" key={r.portal_role}>{r.label}{n != null && <small>{n} {n === 1 ? 'person' : 'people'}</small>}</th>; })}</tr></thead>
        <tbody>{modules.map((module) => <tr key={module}>
          <th scope="row">{RBAC_LABELS[module] ?? module}</th>
          {roles.map((r) => {
            const p = r.modules[module];
            const name = !p ? 'Unavailable' : !p.view ? 'No access' : p.create && p.edit && p.delete ? 'Full access' : p.create || p.edit || p.delete ? 'Read and write' : 'View only';
            return <td key={r.portal_role}><span className="p-bd out">{name}</span></td>;
          })}
        </tr>)}</tbody>
      </table></div>}
    <div className="p-note"><span><b>Workspace owners have admin access unless their portal role is Executive.</b>{owner && ' ' + (owner.display_name || owner.email) + ' owns this workspace.'}</span></div>
    <div className="p-note"><span><b>Executive is view only everywhere.</b> This is enforced by the server for write requests.</span></div>
  </>;
}

function RbacSection() {
  return (
    <>
      <div className="aheader">
        <div className="aheader-text">
          <h2>RBAC Permissions Matrix</h2>
          <span className="t13">Module-level permissions across all five RiskPredict enterprise roles.</span>
        </div>
      </div>

      <div className="note info" role="note">
        <Icon name="info" style={{ flex: 'none', marginTop: 1 }} />
        <span>
          <strong className="ink">Executive Read-Only Enforcement:</strong> The Executive portal role is strictly
          Read-Only and enforced server-side on all write endpoints. Any mutation attempt by an Executive session
          returns HTTP 403 Forbidden.
        </span>
      </div>

      <section className="acard" aria-label="Role permissions matrix">
        <div className="atable-wrap">
          <table className="atable">
            <thead>
              <tr>
                <th>Module</th>
                {ALL_PORTAL_ROLES.map((pr) => (
                  <th key={pr}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <span>{portalRoleLabel(pr)}</span>
                      {pr === 'executive' && <span className="abadge ro">Read-Only (Server-Enforced)</span>}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {RBAC_MODULES.map((row) => (
                <tr key={row.module}>
                  <td style={{ fontWeight: 600 }}>{row.module}</td>
                  {ALL_PORTAL_ROLES.map((pr) => {
                    const level = row.perms[pr];
                    return (
                      <td key={pr}>
                        <span className={badgeClassForAccess(level)}>{level}</span>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

const CHANNELS: { id: Channel; label: string }[] = [
  { id: 'email', label: 'Email' },
  { id: 'sms', label: 'SMS' },
  { id: 'in_app', label: 'In-App' },
];

const DEFAULT_TEMPLATE_NAMES: Record<Channel, string> = {
  email: 'High Risk Email Alert',
  sms: 'Critical SMS Alert',
  in_app: 'In-App Escalation',
};

function AlertsSection({ ws, userName, manager = false }: { ws: string; userName: string; manager?: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const templatesKey = [ws, 'admin', 'templates'];

  const threshQ = useQuery({
    queryKey: [ws, 'admin', 'thresholds'],
    queryFn: () => fetchThresholds(ws),
  });
  const tplQ = useQuery({
    queryKey: templatesKey,
    queryFn: () => fetchTemplates(ws),
  });

  const [alertMin, setAlertMin] = useState(60);
  const [highThreshold, setHighThreshold] = useState(60);
  const [criticalThreshold, setCriticalThreshold] = useState(80);
  const [threshSynced, setThreshSynced] = useState(false);

  useEffect(() => {
    if (threshQ.data && !threshSynced) {
      setAlertMin(threshQ.data.alert_min_score ?? 60);
      setHighThreshold(threshQ.data.high_threshold ?? 60);
      setCriticalThreshold(threshQ.data.critical_threshold ?? 80);
      setThreshSynced(true);
    }
  }, [threshQ.data, threshSynced]);

  const [selectedChannel, setSelectedChannel] = useState<Channel>();
  const [drafts, setDrafts] = useState<Partial<Record<Channel, NotificationTemplate>>>({});
  const templates = tplQ.data?.items ?? [];
  const channel = selectedChannel ?? templates.find((t) => t.channel === 'email')?.channel ?? templates[0]?.channel ?? 'email';
  const draft = drafts[channel];
  const template = draft ?? templates.find((t) => t.channel === channel) ?? {
    channel,
    name: DEFAULT_TEMPLATE_NAMES[channel],
    subject: '[RiskPredict] {{risk_name}} reached score {{score}}',
    body: 'Hello {{user_name}}, {{risk_name}} reached score {{score}}/100.',
    active: true,
  };
  const { name: tplName, body: tplBody, subject, active: tplActive = true } = template;
  const tplSubject = subject ?? '';
  const editTemplate = (changes: Partial<Pick<NotificationTemplate, 'name' | 'subject' | 'body' | 'active'>>) => {
    setSelectedChannel(channel);
    setDrafts((current) => ({ ...current, [channel]: { ...(current[channel] ?? template), ...changes } }));
  };

  const saveThreshMut = useMutation({
    mutationFn: () =>
      updateThresholds(ws, {
        alert_min_score: alertMin,
        high_threshold: highThreshold,
        critical_threshold: criticalThreshold,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [ws, 'admin', 'thresholds'] });
      void qc.invalidateQueries({ queryKey: [ws, 'admin', 'audit'] });
      toast({ text: 'Alert thresholds saved.' });
    },
    onError: (err) => toast({ text: errorText(err) }),
  });

  const saveTplMut = useMutation({
    mutationFn: (submitted: NotificationTemplate) =>
      saveTemplate(ws, {
        id: submitted.id,
        channel: submitted.channel,
        name: submitted.name.trim(),
        subject: submitted.subject?.trim(),
        body: submitted.body,
        ...(manager ? {} : { active: submitted.active ?? true }),
      }),
    onSuccess: (saved, submitted) => {
      qc.setQueryData<{ items: NotificationTemplate[] }>(templatesKey, (cached) => {
        const items = cached?.items ?? [];
        return { items: items.some((t) => t.id === saved.id) ? items.map((t) => t.id === saved.id ? saved : t) : [...items, saved] };
      });
      setDrafts((current) => {
        const unsaved = current[submitted.channel];
        if (!unsaved) return current;
        // Keep edits made while the save was in flight, including for a newly created template.
        if (unsaved !== submitted) return { ...current, [submitted.channel]: { ...unsaved, id: saved.id } };
        const remaining = { ...current };
        delete remaining[submitted.channel];
        return remaining;
      });
      void qc.invalidateQueries({ queryKey: templatesKey });
      void qc.invalidateQueries({ queryKey: [ws, 'admin', 'audit'] });
      toast({ text: 'Notification template saved.' });
    },
    onError: (err) => toast({ text: errorText(err) }),
  });

  if (threshQ.isPending || tplQ.isPending) return <SkeletonRows n={5} h={48} />;
  if (threshQ.isError) return <ErrorState error={threshQ.error} title="Alert thresholds did not load" retry={() => void threshQ.refetch()} />;
  if (tplQ.isError) return <ErrorState error={tplQ.error} title="Notification templates did not load" retry={() => void tplQ.refetch()} />;

  const invalidOrder = criticalThreshold <= highThreshold;

  return (
    <>
      <div className="aheader">
        <div className="aheader-text">
          {manager ? <h1>Alert thresholds and templates</h1> : <h2>Alert Thresholds &amp; Notification Templates</h2>}
          <span className="t13">{manager ? 'Choose which scores raise an alert and what the message says.' : 'Tune workspace risk scoring bands and customize multi-channel notification copy.'}</span>
        </div>
      </div>

      <section className="acard" aria-label="Alert thresholds">
        <div className="acard-head">
          <h3>{manager ? 'Risk score thresholds' : 'Risk Score Thresholds'}</h3>
          <span className="t12">0–100 scoring scale</span>
        </div>

        <div className="athresh-item">
          <div className="athresh-top">
            <label htmlFor="thresh-min" style={{ fontWeight: 500 }}>Alert Min Score</label>
            <span className="tnum" style={{ fontWeight: 600 }}>{alertMin}</span>
          </div>
          <input
            id="thresh-min"
            type="range"
            className="rng"
            min={0}
            max={100}
            value={alertMin}
            style={{ '--p': `${alertMin}%` } as CSSProperties}
            onChange={(e) => setAlertMin(Number(e.target.value))}
          />
          <span className="t12">Minimum risk score required to trigger workspace alerts.</span>
        </div>

        <div className="athresh-item">
          <div className="athresh-top">
            <label htmlFor="thresh-high" style={{ fontWeight: 500 }}>High Threshold</label>
            <span className="tnum tx-high" style={{ fontWeight: 600 }}>{highThreshold}</span>
          </div>
          <input
            id="thresh-high"
            type="range"
            className="rng"
            min={10}
            max={95}
            value={highThreshold}
            style={{ '--p': `${highThreshold}%` } as CSSProperties}
            onChange={(e) => setHighThreshold(Number(e.target.value))}
          />
        </div>

        <div className="athresh-item">
          <div className="athresh-top">
            <label htmlFor="thresh-crit" style={{ fontWeight: 500 }}>Critical Threshold</label>
            <span className="tnum tx-crit" style={{ fontWeight: 600 }}>{criticalThreshold}</span>
          </div>
          <input
            id="thresh-crit"
            type="range"
            className="rng"
            min={20}
            max={100}
            value={criticalThreshold}
            style={{ '--p': `${criticalThreshold}%` } as CSSProperties}
            onChange={(e) => setCriticalThreshold(Number(e.target.value))}
          />
        </div>

        {manager && !invalidOrder && <div className="rm-admin-zones">
          <div className="rm-admin-zones-band" aria-hidden="true" style={{ gridTemplateColumns: highThreshold + 'fr ' + (criticalThreshold - highThreshold) + 'fr ' + (100 - criticalThreshold) + 'fr' }}><i/><i/><i/></div>
          <p className="t12">High begins at {highThreshold} · Critical begins at {criticalThreshold}</p>
          {threshQ.data.updated_at && <p className="t12">Last changed {formatTs(threshQ.data.updated_at)}</p>}
        </div>}
        {invalidOrder && <span className="err" role="alert">Critical threshold must be greater than High threshold.</span>}

        <div className="aactions">
          <button
            type="button"
            className="abtn pri"
            disabled={invalidOrder || saveThreshMut.isPending}
            onClick={() => saveThreshMut.mutate()}
          >
            {saveThreshMut.isPending ? 'Saving...' : 'Save thresholds'}
          </button>
        </div>
      </section>

      <section className="acard" aria-label="Notification templates">
        <div className="acard-head">
          <h3>{manager ? 'Notification templates' : 'Notification Templates'}</h3>
          <div className="atpl-list" role="tablist" aria-label="Notification channels">
            {CHANNELS.map((ch) => (
              <button
                key={ch.id}
                type="button"
                role="tab"
                aria-selected={channel === ch.id}
                className={`abtn${channel === ch.id ? ' pri' : ''}`}
                onClick={() => setSelectedChannel(ch.id)}
              >
                {ch.label}
              </button>
            ))}
          </div>
        </div>

        <div className="agrid2">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="field">
              <label htmlFor="tpl-name">Template name</label>
              <input id="tpl-name" className="inp" value={tplName} onChange={(e) => editTemplate({ name: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="tpl-subject">Subject / Headline</label>
              <input id="tpl-subject" className="inp" value={tplSubject} onChange={(e) => editTemplate({ subject: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="tpl-body">
                Message body <span className="t12">(tokens: {'{{risk_name}}'}, {'{{score}}'}, {'{{user_name}}'})</span>
              </label>
              <textarea id="tpl-body" className="atextarea" value={tplBody} onChange={(e) => editTemplate({ body: e.target.value })} />
            </div>
            {manager && <div className="p-chips" role="group" aria-label="Insert a template token">
              {[['Risk title', '{{risk_name}}'], ['Score', '{{score}}'], ['Recipient', '{{user_name}}']].map(([label, token]) =>
                <button key={token} type="button" className="p-chip" onClick={() => editTemplate({ body: tplBody + (tplBody && !tplBody.endsWith(' ') ? ' ' : '') + token })}>{label}</button>)}
            </div>}
            {!manager && <label className="acheck">
              <input type="checkbox" checked={tplActive} onChange={(e) => editTemplate({ active: e.target.checked })} />
              <span>Template active</span>
            </label>}
            <div className="aactions">
              <button
                type="button"
                className="abtn pri"
                disabled={saveTplMut.isPending || !tplName.trim() || !tplBody.trim()}
                onClick={() => saveTplMut.mutate(template)}
              >
                {saveTplMut.isPending ? 'Saving...' : 'Save template'}
              </button>
              {draft && <span className="t12" role="status">Unsaved changes</span>}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <span className="lbl">{manager ? 'Live preview · sample values' : 'Live Token Preview'}</span>
            <div className="apreview" aria-label="Template preview">
              {tplSubject && (
                <div>
                  <span className="t12">Subject: </span>
                  <strong>{renderTemplateTokens(tplSubject, userName)}</strong>
                </div>
              )}
              <div>{renderTemplateTokens(tplBody, userName)}</div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

function SecuritySection({ ws, initialMfaEnabled, manager = false }: { ws: string; initialMfaEnabled: boolean; manager?: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();

  const policyQ = useQuery({
    queryKey: [ws, 'admin', 'security-policy'],
    queryFn: () => fetchSecurityPolicy(ws),
  });
  const profileQ = useQuery({
    queryKey: ['portal-profile'],
    queryFn: () => fetchPortalProfile(ws),
  });

  const usersQ = useQuery({ queryKey: [ws, 'admin', 'users'], queryFn: () => fetchAdminUsers(ws), enabled: manager });

  const [mfaRoles, setMfaRoles] = useState<PortalRole[]>(['system_admin', 'compliance_officer']);
  const [sessionTimeout, setSessionTimeout] = useState(30);
  const [minPwLen, setMinPwLen] = useState(12);
  const [retentionDays, setRetentionDays] = useState(365);
  const [synced, setSynced] = useState(false);

  useEffect(() => {
    if (policyQ.data && !synced) {
      setMfaRoles(policyQ.data.mfa_enforced_roles ?? policyQ.data.mfa_required_roles ?? []);
      setSessionTimeout(policyQ.data.session_timeout_minutes ?? 30);
      setMinPwLen(policyQ.data.password_min_length ?? 12);
      setRetentionDays(policyQ.data.retention_days ?? policyQ.data.data_retention_days ?? 365);
      setSynced(true);
    }
  }, [policyQ.data, synced]);

  const [mfaSetup, setMfaSetup] = useState<{ secret: string; otpauth_uri: string } | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [disableSecret, setDisableSecret] = useState('');

  const isMfaOn = profileQ.data?.mfa_enabled ?? initialMfaEnabled;

  const savePolicyMut = useMutation({
    mutationFn: () =>
      updateSecurityPolicy(ws, {
        mfa_enforced_roles: mfaRoles,
        session_timeout_minutes: sessionTimeout,
        password_min_length: minPwLen,
        retention_days: retentionDays,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [ws, 'admin', 'security-policy'] });
      void qc.invalidateQueries({ queryKey: [ws, 'admin', 'overview'] });
      void qc.invalidateQueries({ queryKey: [ws, 'admin', 'audit'] });
      toast({ text: 'Security & retention policy updated.' });
    },
    onError: (err) => toast({ text: errorText(err) }),
  });

  const setupMfaMut = useMutation({
    mutationFn: () => setupMfa(),
    onSuccess: (data) => {
      setMfaSetup({ secret: data.secret, otpauth_uri: data.otpauth_uri });
      setMfaCode('');
    },
    onError: (err) => toast({ text: errorText(err) }),
  });

  const verifyMfaMut = useMutation({
    mutationFn: (code: string) => verifyMfa(code),
    onSuccess: () => {
      setMfaSetup(null);
      setMfaCode('');
      void qc.invalidateQueries({ queryKey: ['portal-profile'] });
      void qc.invalidateQueries({ queryKey: [ws, 'admin', 'users'] });
      toast({ text: '2FA Authenticator enabled for your account.' });
    },
    onError: (err) => toast({ text: errorText(err) }),
  });

  const disableMfaMut = useMutation({
    mutationFn: (password: string) => disableMfa(password),
    onSuccess: () => {
      setDisableSecret('');
      void qc.invalidateQueries({ queryKey: ['portal-profile'] });
      void qc.invalidateQueries({ queryKey: [ws, 'admin', 'users'] });
      toast({ text: '2FA Authenticator disabled.' });
    },
    onError: (err) => toast({ text: errorText(err) }),
  });

  if (policyQ.isPending) return <SkeletonRows n={5} h={48} />;
  if (policyQ.isError) return <ErrorState error={policyQ.error} title="Security policy did not load" retry={() => void policyQ.refetch()} />;

  const requiredMembers = usersQ.data?.items.filter((u) => !u.disabled && policyQ.data.mfa_enforced_roles.includes(u.portal_role));

  const toggleMfaRole = (pr: PortalRole) => {
    setMfaRoles((prev) => (prev.includes(pr) ? prev.filter((x) => x !== pr) : [...prev, pr]));
  };

  return (
    <>
      <div className="aheader">
        <div className="aheader-text">
          {manager ? <h1>Security</h1> : <h2>Security &amp; MFA Policies</h2>}
          <span className="t13">Enforce multi-factor authentication, session timeouts, password strength, and data retention.</span>
        </div>
      </div>

      <section className="acard" aria-label="Workspace security policy">
        <h3>{manager ? 'Workspace security policy' : 'Workspace Security Policy'}</h3>
        <div className="field">
          <span className="lbl">{manager ? 'Roles that must use two-factor sign-in' : 'MFA-enforced portal roles'}</span>
          <div className="amfa-roles">
            {ALL_PORTAL_ROLES.map((pr) => (
              <label key={pr} className="acheck">
                <input
                  type="checkbox"
                  checked={mfaRoles.includes(pr)}
                  onChange={() => toggleMfaRole(pr)}
                />
                <span>{portalRoleLabel(pr)}</span>
              </label>
            ))}
          </div>
        </div>

        <div className="aform-row">
          <div className="field">
            <label htmlFor="sec-timeout">Session timeout (5–120 minutes)</label>
            <input
              id="sec-timeout"
              type="number"
              className="inp"
              min={5}
              max={120}
              value={sessionTimeout}
              onChange={(e) => setSessionTimeout(Math.max(5, Math.min(120, Number(e.target.value) || 5)))}
            />
          </div>
          <div className="field">
            <label htmlFor="sec-pwlen">Minimum password length</label>
            <input
              id="sec-pwlen"
              type="number"
              className="inp"
              min={8}
              max={64}
              value={minPwLen}
              onChange={(e) => setMinPwLen(Math.max(8, Math.min(64, Number(e.target.value) || 12)))}
            />
          </div>
        </div>

        <div className="field" style={{ maxWidth: 320 }}>
          <label htmlFor="sec-retention">Data retention period (30–3650 days)</label>
          <input
            id="sec-retention"
            type="number"
            className="inp"
            min={30}
            max={3650}
            value={retentionDays}
            onChange={(e) => setRetentionDays(Math.max(30, Math.min(3650, Number(e.target.value) || 30)))}
          />
        </div>

        <div className="aactions">
          <button type="button" className="abtn pri" disabled={savePolicyMut.isPending} onClick={() => savePolicyMut.mutate()}>
            {savePolicyMut.isPending ? 'Saving...' : 'Save security policy'}
          </button>
        </div>
      </section>

      <section className="acard" aria-label="Two-factor authentication enrollment">
        <div className="acard-head">
          <h3>{manager ? 'Two-factor sign-in' : 'Your 2FA / TOTP Authenticator'}</h3>
          <span className={isMfaOn ? 'abadge ok' : 'abadge neutral'}>
            {isMfaOn ? '2FA Enabled' : '2FA Not Enrolled'}
          </span>
        </div>

        {!isMfaOn ? (
          <>
            <p className="t13" style={{ margin: 0 }}>
              Protect your administrator account with a time-based one-time password (TOTP) authenticator app.
            </p>
            {!mfaSetup ? (
              <div className="aactions">
                <button type="button" className="abtn pri" disabled={setupMfaMut.isPending} onClick={() => setupMfaMut.mutate()}>
                  {setupMfaMut.isPending ? 'Generating secret...' : 'Set up 2FA Authenticator'}
                </button>
              </div>
            ) : (
              <div className="adrawer">
                <div className="field">
                  <span className="lbl">Manual setup secret (Base32)</span>
                  <div className="acode">{mfaSetup.secret}</div>
                </div>
                <div className="field">
                  <span className="lbl">Authenticator URI</span>
                  <div className="acode">{mfaSetup.otpauth_uri}</div>
                </div>
                <div className="field" style={{ maxWidth: 240 }}>
                  <label htmlFor="mfa-verify-code">6-digit verification code</label>
                  <input
                    id="mfa-verify-code"
                    className="inp tnum"
                    inputMode="numeric"
                    maxLength={6}
                    placeholder="000000"
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  />
                </div>
                <div className="aactions">
                  <button
                    type="button"
                    className="abtn pri"
                    disabled={verifyMfaMut.isPending || mfaCode.length !== 6}
                    onClick={() => verifyMfaMut.mutate(mfaCode)}
                  >
                    {verifyMfaMut.isPending ? 'Verifying...' : 'Verify & Enable 2FA'}
                  </button>
                  <button type="button" className="abtn" onClick={() => setMfaSetup(null)}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <p className="t13" style={{ margin: 0 }}>
              Two-factor authentication is active on your account. Confirm your password to disable 2FA.
            </p>
            <div className="afilters">
              <input
                aria-label="Confirm password to disable 2FA"
                type="password"
                className="inp"
                placeholder="Account password"
                value={disableSecret}
                onChange={(e) => setDisableSecret(e.target.value)}
              />
              <button
                type="button"
                className="abtn danger"
                disabled={disableMfaMut.isPending || !disableSecret.trim()}
                onClick={() => disableMfaMut.mutate(disableSecret.trim())}
              >
                {disableMfaMut.isPending ? 'Disabling...' : 'Disable 2FA'}
              </button>
            </div>
          </div>
        )}
        {manager && (
          <div className="rm-admin-mfa">
            {usersQ.isPending ? <SkeletonRows n={3} h={40} /> : usersQ.isError ?
              <ErrorState error={usersQ.error} title="Workspace two-factor status did not load" retry={() => void usersQ.refetch()} /> :
              <><p className="t13">{requiredMembers?.filter((u) => u.mfa_enabled).length ?? 0} of {requiredMembers?.length ?? 0} people in roles that require it have set up two-factor sign-in.</p>
              <ul>{usersQ.data?.items.map((u) => <li key={u.id}>
                <span className="p-who"><span className="p-av" aria-hidden="true">{initials(u.display_name || u.email)}</span><span className="rt"><b>{u.display_name || u.email}</b><small>{portalRoleLabel(u.portal_role)}{u.disabled ? ' · Suspended' : ''}</small></span></span>
                <span className={u.mfa_enabled ? 'p-st' : 'p-st mut'}>{u.mfa_enabled ? 'On' : 'Off'}</span>
              </li>)}</ul></>}
          </div>
        )}
      </section>
    </>
  );
}

function auditActor(entry: Pick<AdminAuditLog, 'actor_email' | 'actor_name'>): string {
  return entry.actor_email || entry.actor_name || 'System';
}

function AuditSection({ ws, manager = false }: { ws: string; manager?: boolean }) {
  const [actionFilter, setActionFilter] = useState('');
  const [search, setSearch] = useState('');

  const q = useQuery({
    queryKey: [ws, 'admin', 'audit', actionFilter],
    queryFn: () =>
      fetchAdminAuditLogs(ws, {
        ...(actionFilter ? { action: actionFilter } : {}),
        limit: 200,
      }),
  });

  const logs = useMemo(() => q.data?.items ?? [], [q.data]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return logs.filter((entry) => {
      if (actionFilter && entry.action !== actionFilter) return false;
      if (!term) return true;
      const hay = [
        auditActor(entry), entry.actor_name, entry.action, entry.target_type, entry.target_id, JSON.stringify(entry.details ?? {}),
      ].join(' ').toLowerCase();
      return hay.includes(term);
    });
  }, [logs, actionFilter, search]);

  const exportCsv = () => {
    const header = ['Timestamp', 'Actor', 'Action', 'Target Type', 'Target ID', 'Details'];
    const rows = filtered.map((e) => [
      csvCell(e.created_at),
      csvCell(auditActor(e)),
      csvCell(e.action),
      csvCell(e.target_type ?? ''),
      csvCell(e.target_id ?? ''),
      csvCell(e.details ?? {}),
    ]);
    const csv = [header.map(csvCell).join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `riskpredict-audit-${ws.slice(0, 8)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (q.isPending) return <SkeletonRows n={6} h={42} />;
  if (q.isError) return <ErrorState error={q.error} title="Audit trail did not load" retry={() => void q.refetch()} />;

  return (
    <>
      <div className="aheader">
        <div className="aheader-text">
          {manager ? <h1>Audit trail</h1> : <h2>Immutable Audit Trail</h2>}
          <span className="t13">Append-only governance log of role changes, policy updates, and compliance events.</span>
        </div>
        <div className="aheader-actions">
          <button type="button" className="abtn pri" onClick={exportCsv}>
            <Icon name="export" size={14} />
            Export CSV
          </button>
        </div>
      </div>

      <section className="acard" aria-label="Audit logs">
        <div className="afilters">
          <input
            aria-label={manager ? 'Search audit events' : 'Filter audit logs'}
            className="inp"
            placeholder={manager ? 'Search audit events' : 'Search actor, action, target, or details...'}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            aria-label="Filter by action"
            className="sel"
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
          >
            <option value="">All actions</option>
            {manager ? Array.from(new Set([
              'admin.role_changed', 'admin.user_status', 'admin.thresholds_updated', 'admin.template_saved', 'admin.security_updated',
              ...logs.map((entry) => entry.action), ...(actionFilter ? [actionFilter] : []),
            ])).sort().map((action) => <option key={action} value={action}>{action}</option>) : <>
            <option value="user.role_updated">user.role_updated</option>
            <option value="user.status_updated">user.status_updated</option>
            <option value="thresholds.updated">thresholds.updated</option>
            <option value="template.saved">template.saved</option>
            <option value="security.policy_updated">security.policy_updated</option>
            <option value="mfa.enabled">mfa.enabled</option>
            <option value="mfa.disabled">mfa.disabled</option>
            </>}
          </select>
        </div>

        <div className="atable-wrap">
          <table className="atable">
            <thead>
              <tr>
                <th>Timestamp (UTC)</th>
                <th>Actor</th>
                <th>Action</th>
                <th>Target</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} className="t13">
                    No audit events match the current filter.
                  </td>
                </tr>
              ) : (
                filtered.map((entry) => (
                  <tr key={entry.id}>
                    <td className="t12 tnum" style={{ whiteSpace: 'nowrap' }}>{fmtUtcTimestamp(entry.created_at)}</td>
                    <td>{auditActor(entry)}</td>
                    <td>
                      <span className="abadge neutral">{entry.action}</span>
                    </td>
                    <td className="t12">
                      {[entry.target_type, entry.target_id].filter(Boolean).join(': ') || '—'}
                    </td>
                    <td>
                      <code className="acode" style={{ display: 'inline-block', padding: '3px 6px' }}>
                        {JSON.stringify(entry.details ?? {})}
                      </code>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
