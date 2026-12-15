// MSW handlers for the contract (docs/contracts/openapi.yaml) plus portal, compliance,
// admin, and collaboration endpoints (test-only). `state` picks the workspace: 'new' has no
// connections (Empty), 'active' has a connected sheet and risks.
import { http, HttpResponse, delay } from 'msw';
import * as F from './data';
import { assistantHandlers } from './assistant';

export type FixtureState = 'new' | 'active';
const u = (p: string) => `${F.API}${p}`;
const page = <T,>(items: T[]) => ({ items, next_cursor: null });
const problem = (status: number, code: string, detail: string) =>
  HttpResponse.json({ type: 'about:blank', title: detail, status, code, detail }, { status, headers: { 'Content-Type': 'application/problem+json' } });

type MockRegulation = {
  id: string;
  code: string;
  name: string;
  title: string;
  jurisdiction: string;
  category: string;
  status: string;
  gap_severity: string;
  owner: string | null;
  due_date: string | null;
  effective_date: string | null;
  score: number;
  linked_risk_ids: string[];
  summary: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
};

type MockComplianceTask = {
  id: string;
  regulation_id: string | null;
  title: string;
  description: string | null;
  assignee: string | null;
  assignee_name: string | null;
  assignee_email: string | null;
  priority: string;
  status: string;
  due_date: string | null;
  evidence_note: string | null;
  created_at: string;
  updated_at: string;
};

type MockComplianceDoc = {
  id: string;
  regulation_id: string | null;
  regulation_ref: string;
  title: string;
  doc_type: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  file_size_bytes: number;
  version: number;
  status: string;
  uploaded_by: string;
  uploaded_by_name: string | null;
  effective_date: string | null;
  created_at: string;
  updated_at: string;
};

type MockAdminUser = {
  id: string;
  user_id: string;
  email: string;
  display_name: string | null;
  role: 'owner' | 'admin' | 'editor' | 'viewer';
  portal_role: string;
  status: 'active' | 'suspended';
  disabled: boolean;
  mfa_enabled: boolean;
  last_login_at: string | null;
  last_sign_in_at: string | null;
  created_at: string;
};

type MockTemplate = {
  id: string;
  key: string;
  name: string;
  channel: 'email' | 'sms' | 'in_app';
  subject: string;
  body: string;
  version: number;
  active: boolean;
  enabled: boolean;
  updated_at: string;
};

type MockAuditLog = {
  id: string;
  actor_email: string;
  actor_name: string | null;
  action: string;
  resource_type: string;
  resource_id: string;
  target_type: string;
  target_id: string;
  summary: string;
  details: Record<string, unknown>;
  created_at: string;
};

type MockRiskComment = {
  id: string;
  risk_id: string;
  author_email: string;
  author_name: string | null;
  body: string;
  created_at: string;
};

type MockRiskTask = {
  id: string;
  risk_id: string;
  title: string;
  assignee: string | null;
  status: 'open' | 'in_progress' | 'done';
  priority: string;
  due_date: string | null;
  created_at: string;
};

export function handlers(
  state: FixtureState = 'active',
  opts: { slow?: boolean; role?: 'owner' | 'admin' | 'editor' | 'viewer'; chats?: boolean; portalRole?: string } = {},
) {
  const active = state === 'active';
  const role = opts.role ?? 'owner';
  const defaultPortalRole =
    opts.portalRole ??
    (role === 'viewer' ? 'executive' : role === 'owner' || role === 'admin' ? 'risk_manager' : 'analyst');

  let mfaEnabled = false;
  let seq = 100;

  const regulations: MockRegulation[] = [
    {
      id: '7d1f3c2a-0000-4000-8000-000000c00001',
      code: 'EU-CBAM',
      name: 'EU Carbon Border Adjustment Mechanism',
      title: 'EU Carbon Border Adjustment Mechanism',
      jurisdiction: 'European Union',
      category: 'environmental',
      status: 'compliant',
      gap_severity: 'none',
      owner: 'Compliance Lead',
      due_date: '2026-12-31',
      effective_date: '2026-01-01',
      score: 96,
      linked_risk_ids: [F.risks[0].id],
      summary: 'Quarterly embedded emissions reporting for covered imports.',
      notes: 'All supplier emissions declarations verified.',
      created_at: F.iso(20 * 24 * 3600_000),
      updated_at: F.iso(2 * 3600_000),
    },
    {
      id: '7d1f3c2a-0000-4000-8000-000000c00002',
      code: 'US-EAR-CHIPS',
      name: 'US Export Administration Regulations — Semiconductor Controls',
      title: 'US Export Administration Regulations — Semiconductor Controls',
      jurisdiction: 'United States',
      category: 'export_control',
      status: 'at_risk',
      gap_severity: 'high',
      owner: 'Trade Counsel',
      due_date: '2026-12-20',
      effective_date: '2026-06-01',
      score: 58,
      linked_risk_ids: [F.risks[1].id],
      summary: 'End-use screening and dual-use licensing checks for semiconductor parts.',
      notes: 'Pending updated end-user certificates for two Tier-1 suppliers.',
      created_at: F.iso(15 * 24 * 3600_000),
      updated_at: F.iso(4 * 3600_000),
    },
    {
      id: '7d1f3c2a-0000-4000-8000-000000c00003',
      code: 'EU-CSDDD',
      name: 'EU Corporate Sustainability Due Diligence Directive',
      title: 'EU Corporate Sustainability Due Diligence Directive',
      jurisdiction: 'European Union',
      category: 'supply_chain',
      status: 'review',
      gap_severity: 'medium',
      owner: 'ESG Office',
      due_date: '2027-01-15',
      effective_date: '2026-07-01',
      score: 76,
      linked_risk_ids: [],
      summary: 'Human rights and environmental due diligence across upstream suppliers.',
      notes: 'Tier-2 supplier questionnaire rollout underway.',
      created_at: F.iso(10 * 24 * 3600_000),
      updated_at: F.iso(6 * 3600_000),
    },
  ];

  const complianceTasks: MockComplianceTask[] = [
    {
      id: '7d1f3c2a-0000-4000-8000-000000c10001',
      regulation_id: regulations[1].id,
      title: 'Collect updated end-user export declarations',
      description: 'Verify signed end-user certificates for semiconductor tooling suppliers.',
      assignee: 'Trade Counsel',
      assignee_name: 'Trade Counsel',
      assignee_email: 'counsel@kestrel.test',
      priority: 'high',
      status: 'not_started',
      due_date: '2026-12-20',
      evidence_note: null,
      created_at: F.iso(5 * 24 * 3600_000),
      updated_at: F.iso(12 * 3600_000),
    },
    {
      id: '7d1f3c2a-0000-4000-8000-000000c10002',
      regulation_id: regulations[0].id,
      title: 'Archive Q4 CBAM verified emissions ledger',
      description: 'Upload third-party verification letter to the evidence vault.',
      assignee: 'Compliance Lead',
      assignee_name: 'Compliance Lead',
      assignee_email: 'compliance@kestrel.test',
      priority: 'medium',
      status: 'in_progress',
      due_date: '2026-12-31',
      evidence_note: null,
      created_at: F.iso(3 * 24 * 3600_000),
      updated_at: F.iso(8 * 3600_000),
    },
  ];

  const complianceDocs: MockComplianceDoc[] = [
    {
      id: '7d1f3c2a-0000-4000-8000-000000c20001',
      regulation_id: regulations[0].id,
      regulation_ref: 'EU-CBAM',
      title: 'CBAM Q3 Emissions Verification Statement',
      doc_type: 'attestation',
      file_name: 'cbam-q3-verification.pdf',
      mime_type: 'application/pdf',
      size_bytes: 248320,
      file_size_bytes: 248320,
      version: 1,
      status: 'verified',
      uploaded_by: F.user.id,
      uploaded_by_name: F.user.display_name,
      effective_date: '2026-10-01',
      created_at: F.iso(14 * 24 * 3600_000),
      updated_at: F.iso(14 * 24 * 3600_000),
    },
  ];

  const adminUsers: MockAdminUser[] = [
    {
      id: F.user.id,
      user_id: F.user.id,
      email: F.user.email,
      display_name: F.user.display_name,
      role,
      portal_role: role === 'owner' || role === 'admin' ? 'system_admin' : defaultPortalRole,
      status: 'active',
      disabled: false,
      mfa_enabled: false,
      last_login_at: F.iso(15 * 60_000),
      last_sign_in_at: F.iso(15 * 60_000),
      created_at: F.user.created_at,
    },
    {
      id: '7d1f3c2a-0000-4000-8000-0000000000bb',
      user_id: '7d1f3c2a-0000-4000-8000-0000000000bb',
      email: 'nina.patel@kestrel.test',
      display_name: 'Nina Patel',
      role: 'editor',
      portal_role: 'compliance_officer',
      status: 'active',
      disabled: false,
      mfa_enabled: true,
      last_login_at: F.iso(2 * 3600_000),
      last_sign_in_at: F.iso(2 * 3600_000),
      created_at: F.iso(25 * 24 * 3600_000),
    },
    {
      id: '7d1f3c2a-0000-4000-8000-0000000000cc',
      user_id: '7d1f3c2a-0000-4000-8000-0000000000cc',
      email: 'david.lind@kestrel.test',
      display_name: 'David Lind',
      role: 'viewer',
      portal_role: 'executive',
      status: 'active',
      disabled: false,
      mfa_enabled: false,
      last_login_at: F.iso(12 * 3600_000),
      last_sign_in_at: F.iso(12 * 3600_000),
      created_at: F.iso(20 * 24 * 3600_000),
    },
  ];

  let thresholds = {
    alert_min_score: 60,
    high_threshold: 60,
    critical_threshold: 80,
    updated_at: F.iso(3600_000),
  };

  const templates: MockTemplate[] = [
    {
      id: '7d1f3c2a-0000-4000-8000-000000a10001',
      key: 'risk_high_email',
      name: 'High Risk Escalation Email',
      channel: 'email',
      subject: '[RiskPredict] {{risk_name}} reached score {{score}}',
      body: 'Hello {{user_name}}, {{risk_name}} is now scored {{score}}/100 and requires attention.',
      version: 1,
      active: true,
      enabled: true,
      updated_at: F.iso(3600_000),
    },
    {
      id: '7d1f3c2a-0000-4000-8000-000000a10002',
      key: 'risk_high_in_app',
      name: 'In-App Risk Alert',
      channel: 'in_app',
      subject: '{{risk_name}} alert',
      body: '{{risk_name}} crossed threshold with score {{score}}.',
      version: 1,
      active: true,
      enabled: true,
      updated_at: F.iso(3600_000),
    },
  ];

  let securityPolicy = {
    mfa_enforced_roles: ['system_admin', 'compliance_officer'],
    mfa_required_roles: ['system_admin', 'compliance_officer'],
    password_min_length: 12,
    session_timeout_minutes: 60,
    retention_days: 365,
    data_retention_days: 365,
    high_threshold: 60,
    critical_threshold: 80,
    updated_at: F.iso(3600_000),
  };

  const auditLogs: MockAuditLog[] = [
    {
      id: '1001',
      actor_email: F.user.email,
      actor_name: F.user.display_name,
      action: 'compliance.reg_created',
      resource_type: 'compliance_regulation',
      resource_id: regulations[0].id,
      target_type: 'compliance_regulation',
      target_id: regulations[0].id,
      summary: 'Created EU-CBAM regulation entry',
      details: { code: 'EU-CBAM', status: 'compliant' },
      created_at: F.iso(3 * 3600_000),
    },
    {
      id: '1002',
      actor_email: F.user.email,
      actor_name: F.user.display_name,
      action: 'security.policy_updated',
      resource_type: 'security_policy',
      resource_id: F.WS,
      target_type: 'security_policy',
      target_id: F.WS,
      summary: 'Updated workspace MFA and retention policy',
      details: { session_timeout_minutes: 60, retention_days: 365 },
      created_at: F.iso(1 * 3600_000),
    },
  ];

  const riskComments: Record<string, MockRiskComment[]> = {};
  const riskTasks: Record<string, MockRiskTask[]> = {};

  const wait = async () => {
    if (opts.slow) await delay(60_000);
  };

  return [
    // first: the assistant, and /v1/me as it saves interests (not for the slow sign-in tests)
    ...(opts.slow ? [] : assistantHandlers({ role: opts.role, chats: opts.chats })),
    http.post(u('/v1/auth/refresh'), () => HttpResponse.json(F.tokens())),
    http.post(u('/v1/auth/sign-up/code'), () => new HttpResponse(null, { status: 204 })),
    http.post(u('/v1/auth/sign-up'), async ({ request }) => {
      const b = (await request.json()) as { email: string; workspace_name: string; portal_role: string; verification_code: string };
      if (b.verification_code !== '027314') return problem(400, 'bad_request', 'That code is incorrect or expired.');
      if (!b.email || !b.workspace_name) return problem(422, 'validation_error', 'Missing workspace details');
      return HttpResponse.json({ ...F.tokens(), user: F.user, workspace_id: F.WS, portal_role: b.portal_role });
    }),
    http.post(u('/v1/auth/sign-in'), async ({ request }) => {
      const b = (await request.json()) as { email: string; password: string };
      if (b.password !== 'correct horse battery') return problem(401, 'invalid_credentials', 'Wrong email or password');
      return HttpResponse.json({ ...F.tokens(), user: F.user, workspace_id: F.WS });
    }),
    http.post(u('/v1/auth/sign-out'), () => new HttpResponse(null, { status: 204 })),
    http.get(u('/v1/auth/profile'), () =>
      HttpResponse.json({
        user_id: F.user.id,
        email: F.user.email,
        display_name: F.user.display_name,
        portal_role: defaultPortalRole,
        mfa_enabled: mfaEnabled,
        workspace_role: role,
        status: 'active',
        last_login_at: F.iso(10 * 60_000),
      }),
    ),
    http.post(u('/v1/auth/forgot-password'), async ({ request }) => {
      const b = (await request.json()) as { email?: string };
      if (!b.email) return problem(422, 'validation_error', 'Email is required');
      return HttpResponse.json({
        sent: true,
        message: 'If an account matches that email, a 6-digit verification code has been sent.',
        expires_in_seconds: 900,
      });
    }),
    http.post(u('/v1/auth/reset-password'), async ({ request }) => {
      const b = (await request.json()) as { email?: string; code?: string; new_password?: string };
      if (!b.code || b.code.length < 6) return problem(400, 'invalid_code', 'Invalid reset code');
      if (!b.new_password || b.new_password.length < 12) return problem(422, 'validation_error', 'Password too short');
      return HttpResponse.json({ ok: true, reset: true, message: 'Password updated.' });
    }),
    http.post(u('/v1/auth/mfa/setup'), () =>
      HttpResponse.json({
        secret: 'JBSWY3DPEHPK3PXP',
        otpauth_uri: 'otpauth://totp/RiskPredict:mira.okafor%40kestrel.test?secret=JBSWY3DPEHPK3PXP&issuer=RiskPredict',
        otpauth_url: 'otpauth://totp/RiskPredict:mira.okafor%40kestrel.test?secret=JBSWY3DPEHPK3PXP&issuer=RiskPredict',
        enabled: false,
      }),
    ),
    http.post(u('/v1/auth/mfa/verify'), async ({ request }) => {
      const b = (await request.json()) as { code?: string };
      if (!b.code || b.code.length !== 6) return problem(400, 'invalid_mfa_code', 'Invalid 6-digit verification code');
      mfaEnabled = true;
      return HttpResponse.json({ enabled: true, mfa_enabled: true });
    }),
    http.post(u('/v1/auth/mfa/disable'), () => {
      mfaEnabled = false;
      return HttpResponse.json({ enabled: false, mfa_enabled: false });
    }),
    http.get(u('/v1/me'), async () => {
      await wait();
      return HttpResponse.json({ user: F.user, memberships: [{ workspace: F.workspace, role }] });
    }),

    // --- Compliance Portal ---
    http.get(u('/v1/compliance/summary'), () =>
      HttpResponse.json({
        score: 84,
        compliance_index: 84,
        band: 'amber',
        total_regulations: regulations.length,
        regulations_count: regulations.length,
        compliant_count: regulations.filter((r) => r.status === 'compliant').length,
        in_progress_count: regulations.filter((r) => r.status === 'review').length,
        at_risk_count: regulations.filter((r) => r.status === 'at_risk').length,
        non_compliant_count: regulations.filter((r) => r.status === 'non_compliant').length,
        open_gaps: regulations.filter((r) => r.status !== 'compliant').length,
        critical_gaps: 0,
        open_tasks: complianceTasks.filter((t) => t.status !== 'completed' && t.status !== 'complete').length,
        overdue_tasks: 1,
        documents_count: complianceDocs.length,
        upcoming_deadlines: complianceTasks.map((t) => ({ id: t.id, title: t.title, due_date: t.due_date ?? '2026-12-31', kind: 'task' as const })),
        recent_updates: regulations.slice(0, 3),
      }),
    ),
    http.get(u('/v1/compliance/regulations'), ({ request }) => {
      const sp = new URL(request.url).searchParams;
      const st = sp.get('status');
      const q = (sp.get('q') ?? '').trim().toLowerCase();
      const items = regulations.filter((r) => (!st || r.status === st) && (!q || `${r.code} ${r.name} ${r.jurisdiction}`.toLowerCase().includes(q)));
      return HttpResponse.json({ items });
    }),
    http.post(u('/v1/compliance/regulations'), async ({ request }) => {
      const b = (await request.json()) as Record<string, unknown>;
      const title = String(b.name ?? b.title ?? 'New Regulation');
      const created: MockRegulation = {
        id: `7d1f3c2a-0000-4000-8000-000000c0${++seq}`,
        code: String(b.code ?? `REG-${seq}`),
        name: title,
        title,
        jurisdiction: String(b.jurisdiction ?? 'Global'),
        category: String(b.category ?? 'trade'),
        status: String(b.status ?? 'review'),
        gap_severity: String(b.gap_severity ?? 'medium'),
        owner: (b.owner as string | null) ?? null,
        due_date: (b.due_date as string | null) ?? null,
        effective_date: (b.effective_date as string | null) ?? null,
        score: 75,
        linked_risk_ids: [],
        summary: (b.summary as string | null) ?? null,
        notes: (b.notes as string | null) ?? null,
        created_at: F.iso(0),
        updated_at: F.iso(0),
      };
      regulations.unshift(created);
      return HttpResponse.json(created, { status: 201 });
    }),
    http.patch(u('/v1/compliance/regulations/:id'), async ({ params, request }) => {
      const b = (await request.json()) as Record<string, unknown>;
      const item = regulations.find((r) => r.id === params.id);
      if (!item) return problem(404, 'not_found', 'Regulation not found');
      Object.assign(item, b, { updated_at: F.iso(0) });
      return HttpResponse.json(item);
    }),
    http.get(u('/v1/compliance/tasks'), () => HttpResponse.json({ items: complianceTasks })),
    http.post(u('/v1/compliance/tasks'), async ({ request }) => {
      const b = (await request.json()) as Record<string, unknown>;
      if (b.status !== undefined && !['not_started', 'in_progress', 'blocked', 'complete'].includes(String(b.status))) {
        return problem(422, 'invalid_status', 'Invalid compliance task status');
      }
      const created: MockComplianceTask = {
        id: `7d1f3c2a-0000-4000-8000-000000c1${++seq}`,
        regulation_id: (b.regulation_id as string | null) ?? null,
        title: String(b.title ?? 'Compliance task'),
        description: (b.description as string | null) ?? null,
        assignee: (b.assignee as string | null) ?? (b.assignee_name as string | null) ?? null,
        assignee_name: (b.assignee_name as string | null) ?? (b.assignee as string | null) ?? null,
        assignee_email: (b.assignee_email as string | null) ?? null,
        priority: String(b.priority ?? 'medium'),
        status: String(b.status ?? 'not_started'),
        due_date: (b.due_date as string | null) ?? null,
        evidence_note: (b.evidence_note as string | null) ?? null,
        created_at: F.iso(0),
        updated_at: F.iso(0),
      };
      complianceTasks.unshift(created);
      return HttpResponse.json(created, { status: 201 });
    }),
    http.patch(u('/v1/compliance/tasks/:id'), async ({ params, request }) => {
      const b = (await request.json()) as Record<string, unknown>;
      const task = complianceTasks.find((t) => t.id === params.id);
      if (!task) return problem(404, 'not_found', 'Task not found');
      Object.assign(task, b, { updated_at: F.iso(0) });
      return HttpResponse.json(task);
    }),
    http.get(u('/v1/compliance/documents'), () => HttpResponse.json({ items: complianceDocs })),
    http.post(u('/v1/compliance/documents'), async ({ request }) => {
      const b = (await request.json()) as Record<string, unknown>;
      const created: MockComplianceDoc = {
        id: `7d1f3c2a-0000-4000-8000-000000c2${++seq}`,
        regulation_id: (b.regulation_id as string | null) ?? null,
        regulation_ref: String(b.regulation_ref ?? 'GENERAL'),
        title: String(b.title ?? 'Uploaded document'),
        doc_type: String(b.doc_type ?? 'policy'),
        file_name: String(b.file_name ?? 'document.pdf'),
        mime_type: String(b.mime_type ?? 'application/pdf'),
        size_bytes: Number(b.size_bytes ?? b.file_size_bytes ?? 1024),
        file_size_bytes: Number(b.file_size_bytes ?? b.size_bytes ?? 1024),
        version: Number(b.version ?? 1),
        status: 'verified',
        uploaded_by: F.user.id,
        uploaded_by_name: F.user.display_name,
        effective_date: (b.effective_date as string | null) ?? null,
        created_at: F.iso(0),
        updated_at: F.iso(0),
      };
      complianceDocs.unshift(created);
      return HttpResponse.json(created, { status: 201 });
    }),
    http.get(u('/v1/compliance/audit-logs'), () => HttpResponse.json({ items: auditLogs })),

    // --- System Admin Panel ---
    http.get(u('/v1/admin/overview'), () =>
      HttpResponse.json({
        users_count: adminUsers.length,
        total_users: adminUsers.length,
        active_users: adminUsers.filter((x) => x.status === 'active').length,
        suspended_users: adminUsers.filter((x) => x.status === 'suspended').length,
        sources_count: active ? 2 : 0,
        open_risks: active ? F.risks.length : 0,
        api_status: 'healthy',
        ingestion_status: 'operational',
        feeds_ok: 9,
        feeds_total: 10,
        audit_events_24h: auditLogs.length,
        security_policy: securityPolicy,
      }),
    ),
    http.get(u('/v1/admin/users'), () => HttpResponse.json({ items: adminUsers })),
    http.patch(u('/v1/admin/users/:id/role'), async ({ params, request }) => {
      const b = (await request.json()) as { role?: 'owner' | 'admin' | 'editor' | 'viewer'; portal_role?: string; reason?: string };
      const target = adminUsers.find((x) => x.id === params.id);
      if (!target) return problem(404, 'not_found', 'User not found');
      if (b.role) target.role = b.role;
      if (b.portal_role) target.portal_role = b.portal_role;
      auditLogs.unshift({
        id: String(++seq + 1000),
        actor_email: F.user.email,
        actor_name: F.user.display_name,
        action: 'user.role_updated',
        resource_type: 'user',
        resource_id: target.id,
        target_type: 'user',
        target_id: target.id,
        summary: `Updated role for ${target.email}`,
        details: { role: target.role, portal_role: target.portal_role, reason: b.reason ?? '' },
        created_at: F.iso(0),
      });
      return HttpResponse.json(target);
    }),
    http.patch(u('/v1/admin/users/:id/status'), async ({ params, request }) => {
      const b = (await request.json()) as { status?: 'active' | 'suspended'; disabled?: boolean };
      const target = adminUsers.find((x) => x.id === params.id);
      if (!target) return problem(404, 'not_found', 'User not found');
      const nextStatus: 'active' | 'suspended' = b.status ?? (b.disabled ? 'suspended' : 'active');
      target.status = nextStatus;
      target.disabled = nextStatus === 'suspended';
      return HttpResponse.json(target);
    }),
    http.get(u('/v1/admin/thresholds'), () => HttpResponse.json(thresholds)),
    http.put(u('/v1/admin/thresholds'), async ({ request }) => {
      const b = (await request.json()) as Partial<typeof thresholds>;
      thresholds = { ...thresholds, ...b, updated_at: F.iso(0) };
      return HttpResponse.json(thresholds);
    }),
    http.patch(u('/v1/admin/thresholds'), async ({ request }) => {
      const b = (await request.json()) as Partial<typeof thresholds>;
      thresholds = { ...thresholds, ...b, updated_at: F.iso(0) };
      return HttpResponse.json(thresholds);
    }),
    http.get(u('/v1/admin/templates'), () => HttpResponse.json({ items: templates })),
    http.post(u('/v1/admin/templates'), async ({ request }) => {
      const b = (await request.json()) as Partial<MockTemplate>;
      const saved: MockTemplate = {
        id: b.id ?? `7d1f3c2a-0000-4000-8000-000000a1${++seq}`,
        key: b.key ?? `risk_alert_${b.channel ?? 'email'}`,
        name: b.name ?? 'Alert Template',
        channel: b.channel ?? 'email',
        subject: b.subject ?? '',
        body: b.body ?? '',
        version: (b.version ?? 0) + 1,
        active: b.active ?? true,
        enabled: b.enabled ?? true,
        updated_at: F.iso(0),
      };
      const idx = templates.findIndex((t) => t.id === saved.id || t.channel === saved.channel);
      if (idx >= 0) templates[idx] = saved;
      else templates.push(saved);
      return HttpResponse.json(saved, { status: 201 });
    }),
    http.put(u('/v1/admin/templates/:key'), async ({ params, request }) => {
      const b = (await request.json()) as Partial<MockTemplate>;
      const idx = templates.findIndex((t) => t.key === params.key || t.id === params.key);
      const saved: MockTemplate = {
        id: b.id ?? `7d1f3c2a-0000-4000-8000-000000a1${++seq}`,
        key: String(params.key),
        name: b.name ?? 'Alert Template',
        channel: b.channel ?? 'email',
        subject: b.subject ?? '',
        body: b.body ?? '',
        version: (b.version ?? 0) + 1,
        active: b.active ?? true,
        enabled: b.enabled ?? true,
        updated_at: F.iso(0),
      };
      if (idx >= 0) templates[idx] = saved;
      else templates.push(saved);
      return HttpResponse.json(saved);
    }),
    http.get(u('/v1/admin/security'), () => HttpResponse.json(securityPolicy)),
    http.patch(u('/v1/admin/security'), async ({ request }) => {
      const b = (await request.json()) as Partial<typeof securityPolicy>;
      securityPolicy = { ...securityPolicy, ...b, updated_at: F.iso(0) };
      return HttpResponse.json(securityPolicy);
    }),
    http.get(u('/v1/admin/security-policy'), () => HttpResponse.json(securityPolicy)),
    http.put(u('/v1/admin/security-policy'), async ({ request }) => {
      const b = (await request.json()) as Partial<typeof securityPolicy>;
      securityPolicy = { ...securityPolicy, ...b, updated_at: F.iso(0) };
      return HttpResponse.json(securityPolicy);
    }),
    http.patch(u('/v1/admin/security-policy'), async ({ request }) => {
      const b = (await request.json()) as Partial<typeof securityPolicy>;
      securityPolicy = { ...securityPolicy, ...b, updated_at: F.iso(0) };
      return HttpResponse.json(securityPolicy);
    }),
    http.get(u('/v1/admin/audit-logs'), ({ request }) => {
      const act = new URL(request.url).searchParams.get('action');
      const items = act ? auditLogs.filter((e) => e.action === act) : auditLogs;
      return HttpResponse.json({ items });
    }),

    // --- Risk Collaboration (Comments & Mitigation Tasks) ---
    http.get(u('/v1/risks/:id/comments'), ({ params }) => {
      const id = String(params.id);
      return HttpResponse.json({ items: riskComments[id] ?? [] });
    }),
    http.post(u('/v1/risks/:id/comments'), async ({ params, request }) => {
      const id = String(params.id);
      const b = (await request.json()) as { body: string };
      const item: MockRiskComment = {
        id: `7d1f3c2a-0000-4000-8000-000000b1${++seq}`,
        risk_id: id,
        author_email: F.user.email,
        author_name: F.user.display_name ?? F.user.email,
        body: b.body,
        created_at: F.iso(0),
      };
      riskComments[id] = [...(riskComments[id] ?? []), item];
      return HttpResponse.json(item, { status: 201 });
    }),
    http.get(u('/v1/risks/:id/tasks'), ({ params }) => {
      const id = String(params.id);
      return HttpResponse.json({ items: riskTasks[id] ?? [] });
    }),
    http.post(u('/v1/risks/:id/tasks'), async ({ params, request }) => {
      const id = String(params.id);
      const b = (await request.json()) as { title: string; priority?: string; due_date?: string | null; assignee?: string | null; assignee_name?: string | null };
      const item: MockRiskTask = {
        id: `7d1f3c2a-0000-4000-8000-000000b2${++seq}`,
        risk_id: id,
        title: b.title,
        assignee: b.assignee ?? b.assignee_name ?? null,
        status: 'open',
        priority: b.priority ?? 'medium',
        due_date: b.due_date ?? null,
        created_at: F.iso(0),
      };
      riskTasks[id] = [...(riskTasks[id] ?? []), item];
      return HttpResponse.json(item, { status: 201 });
    }),
    http.patch(u('/v1/risks/:id/tasks/:taskId'), async ({ params, request }) => {
      const id = String(params.id);
      const taskId = String(params.taskId);
      const b = (await request.json()) as { status?: 'open' | 'in_progress' | 'done'; title?: string };
      const list = riskTasks[id] ?? [];
      const item = list.find((t) => t.id === taskId);
      if (!item) return problem(404, 'not_found', 'Task not found');
      Object.assign(item, b);
      return HttpResponse.json(item);
    }),
    http.patch(u('/v1/tasks/:id'), async ({ params, request }) => {
      const taskId = String(params.id);
      const b = (await request.json()) as { status?: 'open' | 'in_progress' | 'done'; title?: string };
      for (const list of Object.values(riskTasks)) {
        const item = list.find((t) => t.id === taskId);
        if (item) {
          Object.assign(item, b);
          return HttpResponse.json(item);
        }
      }
      return problem(404, 'not_found', 'Task not found');
    }),

    // --- Existing Workspace, Sources, Feeds, Map, Risks, Alerts, Entities, Scenarios, Events ---
    http.get(u('/v1/connections/providers'), () => HttpResponse.json({ items: F.providers })),
    http.get(u('/v1/connections'), () => HttpResponse.json({ items: active ? [F.connection] : [] })),
    http.get(u('/v1/connections/:id/browse'), () => HttpResponse.json(F.qbBrowse)),
    http.get(u('/v1/connections/:id'), ({ params }) => HttpResponse.json(params.id === F.QB_CONN ? F.qbConnection : F.connection)),
    http.post(u('/v1/uploads/spreadsheet'), ({ request }) => {
      const name = (new URL(request.url).searchParams.get('file_name') ?? 'Upload').replace(/\.[^.]+$/, '');
      return HttpResponse.json({ ...F.uploadSource, name }, { status: 201 });
    }),
    http.post(u('/v1/uploads/documents/read'), async ({ request }) => {
      const b = (await request.json()) as { pages: { file_name: string }[] };
      return HttpResponse.json({ documents: F.readDocuments(b.pages[0]?.file_name ?? ''), model: 'groq:vision-test' });
    }),
    http.post(u('/v1/uploads/documents'), async ({ request }) => {
      const b = (await request.json()) as { name: string };
      return HttpResponse.json({ ...F.uploadSource, name: b.name }, { status: 201 });
    }),
    http.get(u('/v1/sources'), () => HttpResponse.json({ items: active ? [F.sourceActive, F.sourcePending] : [] })),
    http.get(u('/v1/sources/:id'), ({ params }) => HttpResponse.json(params.id === F.PENDING ? F.sourcePending : F.sourceActive)),
    http.get(u('/v1/sources/:id/mapping'), () => HttpResponse.json({ suggested: F.suggestion, confirmed: null, fields: F.fields })),
    http.post(u('/v1/sources/:id/mapping/preview'), () => HttpResponse.json(F.preview)),
    http.post(u('/v1/sources/:id/mapping/confirm'), () => HttpResponse.json({ ...F.suggestion, status: 'confirmed', confirmed_at: F.iso(0) })),
    http.get(u('/v1/feeds/health'), () => HttpResponse.json(F.health)),
    http.get(u('/v1/map/events'), () => HttpResponse.json(F.events)),
    http.get(u('/v1/map/disruptions'), () => HttpResponse.json(F.disruptions)),
    http.get(u('/v1/map/entities'), () => HttpResponse.json(active ? F.mapEntities : { type: 'FeatureCollection', truncated: false, features: [] })),
    http.get(u('/v1/map/risks'), ({ request }) => {
      const cat = new URL(request.url).searchParams.get('category');
      const feats = active ? F.mapRisks.features.filter((f) => !cat || f.properties.top_categories.includes(cat as never)) : [];
      return HttpResponse.json({ type: 'FeatureCollection', features: feats });
    }),
    http.get(u('/v1/risks/summary'), () =>
      HttpResponse.json(
        active ? F.summary : { open_count: 0, by_category: {}, by_status: {}, max_score: null, top: [], last_scored_at: null, feeds_as_of: F.iso(0) },
      ),
    ),
    http.get(u('/v1/risks'), ({ request }) => {
      const q = new URL(request.url).searchParams;
      const cat = q.get('category');
      const limit = Number(q.get('limit') ?? 50);
      const items = (active ? F.risks : []).filter((r) => !cat || r.category === cat).slice(0, limit);
      return HttpResponse.json(page(items));
    }),
    http.get(u('/v1/risks/:id'), ({ params }) => {
      // in no list: the fit check's worst case, and pages real data comes close to
      for (const d of [F.worstCase, F.hormuzCase, F.capeCase]) if (params.id === d.id) return HttpResponse.json(d);
      const r = F.risks.find((x) => x.id === params.id);
      return r ? HttpResponse.json(F.riskDetail(r)) : problem(404, 'not_found', 'Not found');
    }),
    http.patch(u('/v1/risks/:id'), async ({ params, request }) => {
      const b = (await request.json()) as { status: 'open' };
      const r = F.risks.find((x) => x.id === params.id)!;
      return HttpResponse.json({ ...r, status: b.status });
    }),
    http.get(u('/v1/feeds/series'), () => HttpResponse.json({ series: 'fx.rate', key: 'EUR/TRY', unit: null, points: [], anomalies: [] })),
    http.get(u('/v1/alerts'), () => HttpResponse.json({ ...page(active ? F.alerts : []), unread_count: active ? F.alerts.length : 0 })),
    http.post(u('/v1/alerts/read-all'), () => new HttpResponse(null, { status: 204 })),
    http.get(u('/v1/entities'), () => HttpResponse.json(page(active ? F.entities : []))),
    http.get(u('/v1/scenarios'), () => HttpResponse.json(page([]))),
    http.post(u('/v1/scenarios'), async ({ request }) => {
      const b = (await request.json()) as { name: string; inputs: never };
      return HttpResponse.json(F.scenarioFor(b.name, b.inputs), { status: 201 });
    }),
    http.get(u('/v1/scenarios/:id'), () => HttpResponse.json(F.scenarioFor('Bab el-Mandeb closes', { shocks: [] }))),
    // Live updates are polled; nothing new happens in the fixtures.
    http.get(u('/v1/events'), ({ request }) => {
      const after = new URL(request.url).searchParams.get('after');
      return HttpResponse.json({ items: [], next: after === null ? 0 : Number(after), more: false, resync: false });
    }),
  ];
}
