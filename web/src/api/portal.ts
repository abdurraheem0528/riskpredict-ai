// Portal API client: role metadata, auth profile / password reset / MFA, Compliance, Admin,
// and Risk Collaboration endpoints. Uses the same in-memory bearer token + single 401 refresh
// retry pattern as api/client.ts without modifying the generated OpenAPI schema.
import { API_URL } from './config';
import { accessToken, refresh } from './auth';
import { ApiError, problemFrom } from './errors';
import { getWorkspaceId, wsh } from './workspace';

export type PortalRole = 'risk_manager' | 'compliance_officer' | 'executive' | 'system_admin' | 'analyst';

export const PORTAL_ROLES: readonly PortalRole[] = [
  'risk_manager',
  'compliance_officer',
  'executive',
  'system_admin',
  'analyst',
] as const;

export type PortalMeta = {
  id: PortalRole;
  label: string;
  shortLabel: string;
  description: string;
  home: string;
  badge: string;
  highlights: readonly string[];
};

export const PORTAL_META: Record<PortalRole, PortalMeta> = {
  risk_manager: {
    id: 'risk_manager',
    label: 'Risk Manager',
    shortLabel: 'Risk Manager',
    description: 'Monitor live global supply chain exposures, simulate port closures, and run mitigation playbooks.',
    home: '/dashboard',
    badge: 'Operations & Map',
    highlights: [
      'Interactive 3D risk globe with live chokepoint monitoring',
      'AI risk briefing & disruption what-if simulations',
      'Supplier register, scoring receipts, and action workflows',
      'Live feeds across maritime, geopolitical, cyber, and FX',
    ],
  },
  compliance_officer: {
    id: 'compliance_officer',
    label: 'Compliance Officer',
    shortLabel: 'Compliance',
    description: 'Track regulatory obligations, manage compliance checklists, collect evidence, and inspect audit logs.',
    home: '/compliance',
    badge: 'Governance & Audit',
    highlights: [
      'Regulatory framework matrix across jurisdictions',
      'Compliance checklist & deadline tracking by owner',
      'Verified evidence vault with document version history',
      'Tamper-evident workspace compliance audit trail',
    ],
  },
  executive: {
    id: 'executive',
    label: 'Executive',
    shortLabel: 'Executive',
    description: 'Review board-ready exposure KPIs, top decisions needed, chokepoint spend, and strategic risk trends.',
    home: '/executive',
    badge: 'Board Brief · Read-Only',
    highlights: [
      'Portfolio risk index with 7-day and 30-day trend deltas',
      'Top prioritized decisions and capital spend at risk',
      'Chokepoint exposure breakdown by trade corridor',
      'One-click shareable executive brief export',
    ],
  },
  system_admin: {
    id: 'system_admin',
    label: 'System Admin',
    shortLabel: 'System Admin',
    description: 'Govern workspace members, RBAC role assignments, risk thresholds, security policies, and audit trails.',
    home: '/admin',
    badge: 'Platform & RBAC',
    highlights: [
      'User directory with role-based access control & suspension',
      'Configurable risk score bands & alert escalation rules',
      'Workspace security policy, MFA enforcement, and lockouts',
      'Full administrative audit log & notification templates',
    ],
  },
  analyst: {
    id: 'analyst',
    label: 'Analyst',
    shortLabel: 'Analyst',
    description: 'Investigate supplier risk signals, evidence trails, scenarios, and collaborative mitigation tasks.',
    home: '/dashboard',
    badge: 'Intelligence & Analysis',
    highlights: [
      'Full visibility into live risk register and map overlays',
      'Evidence inspection and scoring formula breakdowns',
      'What-if scenario modeling and collaborative task tracking',
      'Compliance status and executive brief visibility',
    ],
  },
};

export function isPortalRole(value: unknown): value is PortalRole {
  return typeof value === 'string' && (PORTAL_ROLES as readonly string[]).includes(value);
}

/** Resolve a URL `?portal=` parameter (or alias) into a valid PortalRole, if recognized. */
export function parsePortalParam(raw: string | null | undefined): PortalRole | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase().replace(/-/g, '_');
  if (isPortalRole(v)) return v;
  switch (v) {
    case 'risk':
    case 'ops':
    case 'operations':
      return 'risk_manager';
    case 'compliance':
      return 'compliance_officer';
    case 'exec':
    case 'leadership':
      return 'executive';
    case 'admin':
    case 'sysadmin':
      return 'system_admin';
    default:
      return null;
  }
}

export function portalHome(role: PortalRole): string {
  return PORTAL_META[role]?.home ?? '/dashboard';
}

const PORTAL_PREF_KEY = 'rp.portal';

export function getPreferredPortal(): PortalRole {
  try {
    const stored = localStorage.getItem(PORTAL_PREF_KEY);
    if (isPortalRole(stored)) return stored;
  } catch {
    /* storage unavailable */
  }
  return 'risk_manager';
}

export function setPreferredPortal(role: PortalRole): void {
  try {
    localStorage.setItem(PORTAL_PREF_KEY, role);
  } catch {
    /* storage unavailable */
  }
}

export type PortalFetchOptions = {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  ws?: string | null;
  body?: unknown;
  headers?: Record<string, string>;
  auth?: boolean;
  query?: Record<string, string | number | boolean | null | undefined>;
};

function buildUrl(path: string, query?: PortalFetchOptions['query']): string {
  const base = `${API_URL}${path.startsWith('/') ? path : `/${path}`}`;
  if (!query) return base;
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  }
  const qs = sp.toString();
  return qs ? `${base}?${qs}` : base;
}

/**
 * Authenticated JSON fetch against the RiskPredict API with workspace header support
 * and a single 401 token-refresh retry matching api/client.ts.
 */
export async function portalFetch<T>(path: string, opts: PortalFetchOptions = {}): Promise<T> {
  const { method = 'GET', ws, body, headers: extraHeaders, auth = true, query } = opts;
  const url = buildUrl(path, query);
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;

  const send = async (token: string | null): Promise<Response> => {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...(ws ? wsh(ws) : {}),
      ...(body !== undefined && !isFormData ? { 'Content-Type': 'application/json' } : {}),
      ...(extraHeaders ?? {}),
    };
    if (auth && token) headers.Authorization = `Bearer ${token}`;
    try {
      return await fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : isFormData ? (body as FormData) : JSON.stringify(body),
      });
    } catch {
      throw new ApiError(0, { code: 'network' });
    }
  };

  let res = await send(auth ? await accessToken() : null);
  if (res.status === 401 && auth) {
    const nextToken = await refresh();
    if (nextToken) res = await send(nextToken);
  }
  if (!res.ok) throw await problemFrom(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

// ---------------------------------------------------------------------------
// Auth Profile, Password Reset, and MFA
// ---------------------------------------------------------------------------

export type WorkspaceRole = 'owner' | 'admin' | 'editor' | 'viewer';

export type PortalMembership = {
  workspace_id: string;
  workspace_name: string;
  role: WorkspaceRole;
  portal_role: PortalRole;
};

export type PortalProfile = {
  user?: {
    id: string;
    email: string;
    display_name: string | null;
    mfa_enabled: boolean;
  };
  memberships?: PortalMembership[];
  user_id?: string;
  email?: string;
  display_name?: string | null;
  portal_role: PortalRole;
  mfa_enabled: boolean;
  workspace_role?: WorkspaceRole;
};

export type ForgotPasswordResponse = {
  sent?: boolean;
  message?: string;
  expires_in_seconds?: number;
};

export type ResetPasswordResponse = {
  ok?: boolean;
  reset?: boolean;
  message?: string;
};

export type MfaSetupResponse = {
  secret: string;
  otpauth_uri: string;
  enabled?: boolean;
};

export type MfaStatusResponse = {
  enabled: boolean;
  mfa_enabled?: boolean;
  recovery_codes?: string[];
};

type RawPortalProfile = {
  user?: { id: string; email: string; display_name: string | null; mfa_enabled?: boolean };
  memberships?: PortalMembership[];
  user_id?: string;
  email?: string;
  display_name?: string | null;
  portal_role?: string;
  mfa_enabled?: boolean;
  workspace_role?: WorkspaceRole;
};

export async function fetchPortalProfile(ws?: string | null): Promise<PortalProfile> {
  const raw = await portalFetch<RawPortalProfile>('/v1/auth/profile', { ws });
  const targetWs = ws ?? getWorkspaceId();
  const list = raw.memberships ?? [];
  const chosen = (targetWs ? list.find((m) => m.workspace_id === targetWs) : undefined) ?? list[0];
  const resolvedRole = isPortalRole(chosen?.portal_role)
    ? chosen.portal_role
    : isPortalRole(raw.portal_role)
      ? raw.portal_role
      : 'risk_manager';
  const mfa = Boolean(raw.user?.mfa_enabled ?? raw.mfa_enabled);
  return {
    user: raw.user ? { ...raw.user, mfa_enabled: mfa } : undefined,
    memberships: list,
    user_id: raw.user?.id ?? raw.user_id,
    email: raw.user?.email ?? raw.email,
    display_name: raw.user?.display_name ?? raw.display_name ?? null,
    portal_role: resolvedRole,
    mfa_enabled: mfa,
    workspace_role: chosen?.role ?? raw.workspace_role,
  };
}

export function forgotPassword(email: string): Promise<ForgotPasswordResponse> {
  return portalFetch<ForgotPasswordResponse>('/v1/auth/forgot-password', {
    method: 'POST',
    auth: false,
    body: { email },
  });
}

export function resetPassword(email: string, code: string, newPassword: string): Promise<ResetPasswordResponse> {
  return portalFetch<ResetPasswordResponse>('/v1/auth/reset-password', {
    method: 'POST',
    auth: false,
    body: { email, code, new_password: newPassword },
  });
}

export function setupMfa(): Promise<MfaSetupResponse> {
  return portalFetch<MfaSetupResponse>('/v1/auth/mfa/setup', { method: 'POST' });
}

export function verifyMfa(code: string): Promise<MfaStatusResponse> {
  return portalFetch<MfaStatusResponse>('/v1/auth/mfa/verify', {
    method: 'POST',
    body: { code, issue_recovery_codes: true },
  });
}

export function disableMfa(credential: string | { password?: string; code?: string }): Promise<MfaStatusResponse> {
  let body: { password?: string; code?: string };
  if (typeof credential === 'string') {
    const trimmed = credential.trim();
    body = /^\d{6}$/.test(trimmed) ? { code: trimmed } : { password: credential };
  } else {
    body = credential;
  }
  return portalFetch<MfaStatusResponse>('/v1/auth/mfa/disable', {
    method: 'POST',
    body,
  });
}

// ---------------------------------------------------------------------------
// Compliance API
// ---------------------------------------------------------------------------

export type RegulationStatus = 'compliant' | 'review' | 'at_risk' | 'non_compliant';
export type GapSeverity = 'none' | 'low' | 'medium' | 'high' | 'critical';
export type ComplianceTaskStatus = 'not_started' | 'in_progress' | 'blocked' | 'complete';
export type CompliancePriority = 'low' | 'medium' | 'high' | 'critical';

export type ComplianceRegulation = {
  id: string;
  code: string;
  title: string;
  jurisdiction: string;
  category: string;
  status: RegulationStatus;
  gap_severity?: GapSeverity | null;
  linked_risk_ids: string[];
  notes?: string | null;
  effective_date?: string | null;
  updated_at: string;
  created_at: string;
};

export type ComplianceSummary = {
  compliance_index: number;
  band: 'green' | 'amber' | 'red';
  regulations_count: number;
  open_gaps: number;
  critical_gaps: number;
  overdue_tasks: number;
  open_tasks: number;
  documents_count: number;
  recent_updates: ComplianceRegulation[];
};

export type CreateRegulationInput = {
  code: string;
  title: string;
  jurisdiction?: string;
  category?: string;
  status?: RegulationStatus;
  gap_severity?: GapSeverity | null;
  linked_risk_ids?: string[];
  notes?: string | null;
  effective_date?: string | null;
};

export type UpdateRegulationInput = Partial<Omit<CreateRegulationInput, 'code'>>;

export type ComplianceTask = {
  id: string;
  regulation_id?: string | null;
  title: string;
  description?: string | null;
  assignee_name?: string | null;
  priority: CompliancePriority;
  status: ComplianceTaskStatus;
  due_date?: string | null;
  evidence_note?: string | null;
  created_by?: string | null;
  updated_at: string;
  created_at: string;
};

export type CreateComplianceTaskInput = {
  regulation_id?: string | null;
  title: string;
  description?: string | null;
  assignee_name?: string | null;
  priority?: CompliancePriority;
  status?: ComplianceTaskStatus;
  due_date?: string | null;
  evidence_note?: string | null;
};

export type UpdateComplianceTaskInput = Partial<Omit<CreateComplianceTaskInput, 'regulation_id'>>;

export type ComplianceDocument = {
  id: string;
  regulation_ref: string;
  title: string;
  doc_type: string;
  version: number;
  file_name: string;
  file_size_bytes: number;
  uploaded_by?: string | null;
  uploaded_by_name?: string | null;
  effective_date?: string | null;
  created_at: string;
};

export type UploadComplianceDocInput = {
  regulation_ref?: string;
  title: string;
  doc_type?: string;
  file_name: string;
  file_size_bytes?: number;
  effective_date?: string | null;
};

export type ComplianceAuditLog = {
  id: number | string;
  actor_type?: string;
  actor_user_id?: string | null;
  actor_email?: string | null;
  actor_name?: string | null;
  action: string;
  target_type?: string | null;
  target_id?: string | null;
  details?: Record<string, unknown> | null;
  created_at: string;
};

export function fetchComplianceSummary(ws: string): Promise<ComplianceSummary> {
  return portalFetch<ComplianceSummary>('/v1/compliance/summary', { ws });
}

export function fetchRegulations(
  ws: string,
  params?: { q?: string; category?: string; jurisdiction?: string; status?: string },
): Promise<{ items: ComplianceRegulation[] }> {
  return portalFetch<{ items: ComplianceRegulation[] }>('/v1/compliance/regulations', { ws, query: params });
}

export function createRegulation(ws: string, body: CreateRegulationInput): Promise<ComplianceRegulation> {
  return portalFetch<ComplianceRegulation>('/v1/compliance/regulations', { method: 'POST', ws, body });
}

export function updateRegulation(ws: string, id: string, body: UpdateRegulationInput): Promise<ComplianceRegulation> {
  return portalFetch<ComplianceRegulation>(`/v1/compliance/regulations/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    ws,
    body,
  });
}

export function fetchComplianceTasks(
  ws: string,
  params?: { status?: string; regulation_id?: string; priority?: string },
): Promise<{ items: ComplianceTask[] }> {
  return portalFetch<{ items: ComplianceTask[] }>('/v1/compliance/tasks', { ws, query: params });
}

export function createComplianceTask(ws: string, body: CreateComplianceTaskInput): Promise<ComplianceTask> {
  return portalFetch<ComplianceTask>('/v1/compliance/tasks', { method: 'POST', ws, body });
}

export function updateComplianceTask(ws: string, id: string, body: UpdateComplianceTaskInput): Promise<ComplianceTask> {
  return portalFetch<ComplianceTask>(`/v1/compliance/tasks/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    ws,
    body,
  });
}

export function fetchComplianceDocs(
  ws: string,
  params?: { regulation_ref?: string; doc_type?: string; q?: string },
): Promise<{ items: ComplianceDocument[] }> {
  return portalFetch<{ items: ComplianceDocument[] }>('/v1/compliance/documents', { ws, query: params });
}

export function uploadComplianceDoc(ws: string, body: UploadComplianceDocInput): Promise<ComplianceDocument> {
  return portalFetch<ComplianceDocument>('/v1/compliance/documents', { method: 'POST', ws, body });
}

export function fetchComplianceAuditLogs(
  ws: string,
  params?: { action?: string; limit?: number },
): Promise<{ items: ComplianceAuditLog[] }> {
  return portalFetch<{ items: ComplianceAuditLog[] }>('/v1/compliance/audit-logs', { ws, query: params });
}

// ---------------------------------------------------------------------------
// Admin API
// ---------------------------------------------------------------------------

export type UserStatus = 'active' | 'suspended';

export type SecurityPolicy = {
  workspace_id?: string;
  mfa_enforced_roles: PortalRole[];
  mfa_required_roles: PortalRole[];
  session_timeout_minutes: number;
  password_min_length: number;
  retention_days: number;
  data_retention_days: number;
  high_threshold?: number;
  critical_threshold?: number;
  updated_at?: string | null;
};

export type RbacMatrixRow = {
  portal_role: PortalRole;
  label: string;
  workspace_role: WorkspaceRole;
  description: string;
  modules: Record<string, { view: boolean; create: boolean; edit: boolean; delete: boolean }>;
};

export type AdminOverview = {
  users_count: number;
  active_users: number;
  total_users?: number;
  feeds_ok: number;
  feeds_total: number;
  open_risks: number;
  audit_events_24h: number;
  api_status?: string;
  ingestion_status?: string;
  sources_count?: number;
  security_policy?: SecurityPolicy;
  rbac_matrix?: RbacMatrixRow[];
};

export type AdminUser = {
  id: string;
  user_id: string;
  email: string;
  display_name?: string | null;
  role: WorkspaceRole;
  portal_role: PortalRole;
  mfa_enabled: boolean;
  disabled: boolean;
  status: UserStatus;
  disabled_at?: string | null;
  last_sign_in_at?: string | null;
  last_login_at?: string | null;
  joined_at?: string | null;
  created_at: string;
};

export type RiskThresholds = {
  alert_min_score: number;
  high_threshold: number;
  critical_threshold: number;
  updated_at?: string | null;
};

export type NotificationTemplate = {
  id?: string;
  channel: 'email' | 'sms' | 'in_app';
  name: string;
  subject?: string | null;
  body: string;
  version?: number;
  active?: boolean;
  updated_at?: string;
  created_at?: string;
};

export type AdminAuditLog = {
  id: number | string;
  actor_type?: string;
  actor_user_id?: string | null;
  actor_email?: string | null;
  actor_name?: string | null;
  action: string;
  target_type?: string | null;
  target_id?: string | null;
  details?: Record<string, unknown> | null;
  created_at: string;
};

type RawSecurityPolicy = {
  workspace_id?: string;
  mfa_enforced_roles?: PortalRole[];
  mfa_required_roles?: PortalRole[];
  session_timeout_minutes?: number;
  password_min_length?: number;
  retention_days?: number;
  data_retention_days?: number;
  high_threshold?: number;
  critical_threshold?: number;
  updated_at?: string | null;
};

function normalizePolicy(raw: RawSecurityPolicy): SecurityPolicy {
  const mfaRoles = raw.mfa_enforced_roles ?? raw.mfa_required_roles ?? [];
  const retention = raw.retention_days ?? raw.data_retention_days ?? 365;
  return {
    workspace_id: raw.workspace_id,
    mfa_enforced_roles: mfaRoles,
    mfa_required_roles: mfaRoles,
    session_timeout_minutes: raw.session_timeout_minutes ?? 60,
    password_min_length: raw.password_min_length ?? 12,
    retention_days: retention,
    data_retention_days: retention,
    high_threshold: raw.high_threshold,
    critical_threshold: raw.critical_threshold,
    updated_at: raw.updated_at ?? null,
  };
}

type RawAdminUser = {
  id?: string;
  user_id?: string;
  email: string;
  display_name?: string | null;
  role: WorkspaceRole;
  portal_role: PortalRole;
  mfa_enabled?: boolean;
  disabled?: boolean;
  status?: UserStatus;
  disabled_at?: string | null;
  last_sign_in_at?: string | null;
  last_login_at?: string | null;
  joined_at?: string | null;
  created_at: string;
};

function normalizeAdminUser(raw: RawAdminUser): AdminUser {
  const uid = raw.id ?? raw.user_id ?? '';
  const disabled = raw.disabled ?? raw.status === 'suspended';
  const lastSignIn = raw.last_sign_in_at ?? raw.last_login_at ?? null;
  return {
    id: uid,
    user_id: uid,
    email: raw.email,
    display_name: raw.display_name ?? null,
    role: raw.role,
    portal_role: raw.portal_role,
    mfa_enabled: Boolean(raw.mfa_enabled),
    disabled,
    status: raw.status ?? (disabled ? 'suspended' : 'active'),
    disabled_at: raw.disabled_at ?? null,
    last_sign_in_at: lastSignIn,
    last_login_at: lastSignIn,
    joined_at: raw.joined_at ?? null,
    created_at: raw.created_at,
  };
}

export async function fetchAdminOverview(ws: string): Promise<AdminOverview> {
  const raw = await portalFetch<AdminOverview & { security_policy?: RawSecurityPolicy }>('/v1/admin/overview', { ws });
  const usersCount = raw.users_count ?? raw.active_users ?? 0;
  return {
    ...raw,
    users_count: usersCount,
    active_users: raw.active_users ?? usersCount,
    total_users: raw.total_users ?? usersCount,
    security_policy: raw.security_policy ? normalizePolicy(raw.security_policy) : undefined,
  };
}

export async function fetchAdminUsers(ws: string): Promise<{ items: AdminUser[] }> {
  const raw = await portalFetch<{ items: RawAdminUser[] }>('/v1/admin/users', { ws });
  return { items: (raw.items ?? []).map(normalizeAdminUser) };
}

export async function updateUserRole(
  ws: string,
  userId: string,
  body: { role?: WorkspaceRole; portal_role?: PortalRole; reason?: string },
): Promise<AdminUser> {
  const raw = await portalFetch<RawAdminUser>(`/v1/admin/users/${encodeURIComponent(userId)}/role`, {
    method: 'PATCH',
    ws,
    body,
  });
  return normalizeAdminUser(raw);
}

export async function updateUserStatus(
  ws: string,
  userId: string,
  input: 'active' | 'suspended' | { disabled?: boolean; status?: UserStatus; reason?: string },
): Promise<AdminUser> {
  const payload =
    typeof input === 'string'
      ? {
          disabled: input === 'suspended',
          reason: input === 'suspended' ? 'Suspended by workspace administrator' : 'Reinstated by workspace administrator',
        }
      : {
          disabled: input.disabled ?? input.status === 'suspended',
          reason:
            input.reason ??
            ((input.disabled ?? input.status === 'suspended')
              ? 'Suspended by workspace administrator'
              : 'Reinstated by workspace administrator'),
        };
  const raw = await portalFetch<RawAdminUser>(`/v1/admin/users/${encodeURIComponent(userId)}/status`, {
    method: 'PATCH',
    ws,
    body: payload,
  });
  return normalizeAdminUser(raw);
}

export function fetchThresholds(ws: string): Promise<RiskThresholds> {
  return portalFetch<RiskThresholds>('/v1/admin/thresholds', { ws });
}

export function updateThresholds(ws: string, body: Partial<RiskThresholds>): Promise<RiskThresholds> {
  return portalFetch<RiskThresholds>('/v1/admin/thresholds', { method: 'PATCH', ws, body });
}

export function fetchTemplates(
  ws: string,
  params?: { channel?: 'email' | 'sms' | 'in_app' },
): Promise<{ items: NotificationTemplate[] }> {
  return portalFetch<{ items: NotificationTemplate[] }>('/v1/admin/templates', { ws, query: params });
}

export function saveTemplate(ws: string, body: NotificationTemplate): Promise<NotificationTemplate> {
  return portalFetch<NotificationTemplate>('/v1/admin/templates', {
    method: 'POST',
    ws,
    body: {
      ...(body.id ? { id: body.id } : {}),
      channel: body.channel,
      name: body.name,
      subject: body.subject ?? '',
      body: body.body,
    },
  });
}

export async function fetchSecurityPolicy(ws: string): Promise<SecurityPolicy> {
  const raw = await portalFetch<RawSecurityPolicy>('/v1/admin/security', { ws });
  return normalizePolicy(raw);
}

export async function updateSecurityPolicy(ws: string, body: Partial<SecurityPolicy>): Promise<SecurityPolicy> {
  const payload: Record<string, unknown> = {};
  const mfaRoles = body.mfa_enforced_roles ?? body.mfa_required_roles;
  if (mfaRoles !== undefined) payload.mfa_enforced_roles = mfaRoles;
  if (body.session_timeout_minutes !== undefined) payload.session_timeout_minutes = body.session_timeout_minutes;
  if (body.password_min_length !== undefined) payload.password_min_length = body.password_min_length;
  const retention = body.retention_days ?? body.data_retention_days;
  if (retention !== undefined) payload.retention_days = retention;
  if (body.high_threshold !== undefined) payload.high_threshold = body.high_threshold;
  if (body.critical_threshold !== undefined) payload.critical_threshold = body.critical_threshold;

  const raw = await portalFetch<RawSecurityPolicy>('/v1/admin/security', {
    method: 'PATCH',
    ws,
    body: payload,
  });
  return normalizePolicy(raw);
}

export function fetchAdminAuditLogs(
  ws: string,
  params?: { limit?: number; action?: string; q?: string },
): Promise<{ items: AdminAuditLog[] }> {
  return portalFetch<{ items: AdminAuditLog[] }>('/v1/admin/audit-logs', {
    ws,
    query: { action: params?.action, limit: params?.limit },
  });
}

// ---------------------------------------------------------------------------
// Risk Collaboration API (Comments & Mitigation Tasks)
// ---------------------------------------------------------------------------

export type RiskComment = {
  id: string;
  risk_id: string;
  author_user_id?: string | null;
  author_email?: string | null;
  author_name?: string | null;
  body: string;
  created_at: string;
};

export type RiskTaskStatus = 'open' | 'in_progress' | 'done';
export type BackendTaskStatus = 'not_started' | 'in_progress' | 'blocked' | 'complete';

export type RiskTask = {
  id: string;
  risk_id: string;
  title: string;
  description?: string | null;
  assignee_name?: string | null;
  due_date?: string | null;
  status: RiskTaskStatus;
  priority: CompliancePriority;
  progress: number;
  created_by?: string | null;
  created_at: string;
  updated_at?: string;
};

export type CreateRiskTaskInput = {
  title: string;
  description?: string | null;
  assignee_name?: string | null;
  priority?: CompliancePriority;
  due_date?: string | null;
  status?: RiskTaskStatus | BackendTaskStatus;
  progress?: number;
};

export type UpdateRiskTaskInput = {
  title?: string;
  description?: string | null;
  assignee_name?: string | null;
  due_date?: string | null;
  status?: RiskTaskStatus | BackendTaskStatus;
  progress?: number;
};

type RawRiskTask = {
  id: string;
  risk_id: string;
  title: string;
  description?: string | null;
  assignee_name?: string | null;
  due_date?: string | null;
  status: RiskTaskStatus | BackendTaskStatus;
  priority?: CompliancePriority;
  progress?: number;
  created_by?: string | null;
  created_at: string;
  updated_at?: string;
};

function toBackendTaskStatus(status?: RiskTaskStatus | BackendTaskStatus): BackendTaskStatus | undefined {
  if (!status) return undefined;
  if (status === 'open') return 'not_started';
  if (status === 'done') return 'complete';
  return status;
}

function fromBackendTaskStatus(status: RiskTaskStatus | BackendTaskStatus): RiskTaskStatus {
  if (status === 'complete' || status === 'done') return 'done';
  if (status === 'in_progress') return 'in_progress';
  return 'open';
}

function normalizeRiskTask(raw: RawRiskTask): RiskTask {
  return {
    id: raw.id,
    risk_id: raw.risk_id,
    title: raw.title,
    description: raw.description ?? null,
    assignee_name: raw.assignee_name ?? null,
    due_date: raw.due_date ?? null,
    status: fromBackendTaskStatus(raw.status),
    priority: raw.priority ?? 'medium',
    progress: raw.progress ?? (raw.status === 'complete' || raw.status === 'done' ? 100 : 0),
    created_by: raw.created_by ?? null,
    created_at: raw.created_at,
    updated_at: raw.updated_at,
  };
}

export function fetchRiskComments(ws: string, riskId: string): Promise<{ items: RiskComment[] }> {
  return portalFetch<{ items: RiskComment[] }>(`/v1/risks/${encodeURIComponent(riskId)}/comments`, { ws });
}

export function addRiskComment(
  ws: string,
  riskId: string,
  input: string | { body: string },
): Promise<RiskComment> {
  const body = typeof input === 'string' ? { body: input } : input;
  return portalFetch<RiskComment>(`/v1/risks/${encodeURIComponent(riskId)}/comments`, {
    method: 'POST',
    ws,
    body,
  });
}

export async function fetchRiskTasks(ws: string, riskId: string): Promise<{ items: RiskTask[] }> {
  const raw = await portalFetch<{ items: RawRiskTask[] }>(`/v1/risks/${encodeURIComponent(riskId)}/tasks`, { ws });
  return { items: (raw.items ?? []).map(normalizeRiskTask) };
}

export async function createRiskTask(ws: string, riskId: string, body: CreateRiskTaskInput): Promise<RiskTask> {
  const raw = await portalFetch<RawRiskTask>(`/v1/risks/${encodeURIComponent(riskId)}/tasks`, {
    method: 'POST',
    ws,
    body: {
      title: body.title,
      ...(body.description !== undefined ? { description: body.description } : {}),
      ...(body.assignee_name !== undefined ? { assignee_name: body.assignee_name } : {}),
      ...(body.due_date ? { due_date: body.due_date } : {}),
      ...(body.status ? { status: toBackendTaskStatus(body.status) } : {}),
      ...(body.progress !== undefined ? { progress: body.progress } : {}),
    },
  });
  return normalizeRiskTask({ ...raw, priority: body.priority ?? raw.priority });
}

export async function updateRiskTask(ws: string, taskId: string, body: UpdateRiskTaskInput): Promise<RiskTask> {
  const raw = await portalFetch<RawRiskTask>(`/v1/tasks/${encodeURIComponent(taskId)}`, {
    method: 'PATCH',
    ws,
    body: {
      ...(body.title !== undefined ? { title: body.title } : {}),
      ...(body.description !== undefined ? { description: body.description } : {}),
      ...(body.assignee_name !== undefined ? { assignee_name: body.assignee_name } : {}),
      ...(body.due_date !== undefined ? { due_date: body.due_date } : {}),
      ...(body.status !== undefined ? { status: toBackendTaskStatus(body.status) } : {}),
      ...(body.progress !== undefined ? { progress: body.progress } : {}),
    },
  });
  return normalizeRiskTask(raw);
}
