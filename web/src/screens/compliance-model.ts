// Compliance data model shared by the classic page and the Risk manager pages:
// types, labels, defensive normalizers and pure helpers. No React here.
import type { Risk } from '../api/queries';
import { fmtDate, fmtInt } from '../lib/format';
import type { IconName } from '../ui/Icon';

export type ComplianceTab = 'overview' | 'library' | 'tasks' | 'documents' | 'audit';
export type RegStatus = 'compliant' | 'review' | 'at_risk' | 'non_compliant';
export type GapSeverity = 'none' | 'low' | 'medium' | 'high' | 'critical';
export type TaskPriority = 'low' | 'medium' | 'high' | 'critical';
export type TaskStatus = 'open' | 'in_progress' | 'complete';

export type NormRegulation = {
  id: string;
  code: string;
  title: string;
  jurisdiction: string;
  category: string;
  status: RegStatus;
  gapSeverity: GapSeverity;
  linkedRiskIds: string[];
  notes: string | null;
  effectiveDate: string | null;
  updatedAt: string;
};

export type NormTask = {
  id: string;
  regulationId: string | null;
  title: string;
  description: string | null;
  assigneeName: string | null;
  priority: TaskPriority;
  status: TaskStatus;
  blocked: boolean;
  dueDate: string | null;
  evidenceNote: string | null;
  createdAt: string;
  updatedAt: string;
};

export type NormDoc = {
  id: string;
  regulationRef: string;
  title: string;
  docType: string;
  version: number;
  fileName: string;
  fileSizeBytes: number;
  uploadedByName: string;
  effectiveDate: string | null;
  createdAt: string;
};

export type NormAudit = {
  id: string;
  actorName: string;
  actorEmail: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  summary: string | null;
  details: Record<string, unknown> | null;
  createdAt: string;
};

export type NormSummary = {
  complianceIndex: number;
  band: 'green' | 'amber' | 'red';
  regulationsCount: number;
  openGaps: number;
  criticalGaps: number;
  openTasks: number;
  overdueTasks: number;
  documentsCount: number;
  recentUpdates: NormRegulation[];
};

export const TABS: { id: ComplianceTab; label: string; icon: IconName }[] = [
  { id: 'overview', label: 'Overview & Gaps', icon: 'overview' },
  { id: 'library', label: 'Regulatory Library', icon: 'register' },
  { id: 'tasks', label: 'Compliance Tasks', icon: 'done' },
  { id: 'documents', label: 'Documents', icon: 'spreadsheet' },
  { id: 'audit', label: 'Audit Trail', icon: 'clock' },
];

export const SEVERITY_RANK: Record<GapSeverity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
  none: 0,
};

export const STATUS_LABELS: Record<RegStatus, string> = {
  compliant: 'Compliant',
  review: 'Under Review',
  at_risk: 'At Risk',
  non_compliant: 'Non-Compliant',
};

export const SEVERITY_LABELS: Record<GapSeverity, string> = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  none: 'None',
};

export const PRIORITY_LABELS: Record<TaskPriority, string> = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
};

export const DOC_TYPES = ['policy', 'certificate', 'audit_report', 'filing', 'evidence', 'assessment'] as const;

export const AUDIT_ACTION_FILTERS = [
  { value: '', label: 'All actions' },
  { value: 'compliance', label: 'All compliance events' },
  { value: 'compliance.reg_created', label: 'Regulation created' },
  { value: 'compliance.reg_updated', label: 'Regulation updated' },
  { value: 'compliance.task_created', label: 'Task created' },
  { value: 'compliance.task_updated', label: 'Task updated' },
  { value: 'compliance.doc_uploaded', label: 'Document uploaded' },
] as const;

// --- Defensive normalizers (compatible with both backend route & portal.ts types) ---

export function asRec(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}

export function asStr(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

export function asOptStr(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v : null;
}

export function asNum(v: unknown, fallback = 0): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const n = Number(v.replace(/^v/i, ''));
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

export function normalizeRegStatus(raw: unknown): RegStatus {
  switch (raw) {
    case 'compliant':
      return 'compliant';
    case 'at_risk':
      return 'at_risk';
    case 'non_compliant':
      return 'non_compliant';
    case 'review':
    case 'under_review':
    case 'in_progress':
    default:
      return 'review';
  }
}

export function normalizeSeverity(raw: unknown, status: RegStatus): GapSeverity {
  if (raw === 'critical' || raw === 'high' || raw === 'medium' || raw === 'low' || raw === 'none') {
    return raw;
  }
  if (status === 'non_compliant') return 'critical';
  if (status === 'at_risk') return 'high';
  if (status === 'review') return 'medium';
  return 'none';
}

export function normalizeRegulation(raw: unknown): NormRegulation {
  const r = asRec(raw);
  const status = normalizeRegStatus(r.status);
  const linked = Array.isArray(r.linked_risk_ids)
    ? r.linked_risk_ids.filter((x): x is string => typeof x === 'string')
    : [];
  return {
    id: asStr(r.id),
    code: asStr(r.code, 'REG'),
    title: asStr(r.title) || asStr(r.name) || asStr(r.code, 'Untitled regulation'),
    jurisdiction: asStr(r.jurisdiction, 'Global'),
    category: asStr(r.category, 'trade'),
    status,
    gapSeverity: normalizeSeverity(r.gap_severity, status),
    linkedRiskIds: linked,
    notes: asOptStr(r.notes) ?? asOptStr(r.summary),
    effectiveDate: asOptStr(r.effective_date) ?? asOptStr(r.due_date),
    updatedAt: asStr(r.updated_at) || asStr(r.created_at),
  };
}

export function normalizePriority(raw: unknown): TaskPriority {
  if (raw === 'critical' || raw === 'high' || raw === 'medium' || raw === 'low') return raw;
  return 'medium';
}

export function normalizeTask(raw: unknown): NormTask {
  const t = asRec(raw);
  const rawStatus = asStr(t.status, 'open');
  const desc = asOptStr(t.description);
  const status: TaskStatus =
    rawStatus === 'complete' || rawStatus === 'completed'
      ? 'complete'
      : rawStatus === 'in_progress'
        ? 'in_progress'
        : 'open';
  const blocked =
    status !== 'complete' &&
    (rawStatus === 'blocked' || (desc !== null && desc.toLowerCase().startsWith('[blocked]')));
  return {
    id: asStr(t.id),
    regulationId: asOptStr(t.regulation_id),
    title: asStr(t.title, 'Untitled task'),
    description: desc,
    assigneeName: asOptStr(t.assignee_name) ?? asOptStr(t.assignee) ?? asOptStr(t.assignee_email),
    priority: normalizePriority(t.priority),
    status,
    blocked,
    dueDate: asOptStr(t.due_date),
    evidenceNote: asOptStr(t.evidence_note),
    createdAt: asStr(t.created_at),
    updatedAt: asStr(t.updated_at) || asStr(t.created_at),
  };
}

export function normalizeDoc(raw: unknown): NormDoc {
  const d = asRec(raw);
  return {
    id: asStr(d.id),
    regulationRef: asStr(d.regulation_ref) || asStr(d.regulation_id) || 'General',
    title: asStr(d.title, 'Untitled document'),
    docType: asStr(d.doc_type, 'policy'),
    version: Math.max(1, Math.round(asNum(d.version, 1))),
    fileName: asStr(d.file_name, 'attachment'),
    fileSizeBytes: Math.max(0, Math.round(asNum(d.file_size_bytes ?? d.size_bytes, 0))),
    uploadedByName: asStr(d.uploaded_by_name) || asStr(d.uploaded_by) || 'Workspace member',
    effectiveDate: asOptStr(d.effective_date),
    createdAt: asStr(d.created_at),
  };
}

export function normalizeAudit(raw: unknown): NormAudit {
  const a = asRec(raw);
  const details = a.details && typeof a.details === 'object' ? (a.details as Record<string, unknown>) : null;
  return {
    id: String(a.id ?? ''),
    actorName: asStr(a.actor_name) || asStr(a.actor_email) || 'System',
    actorEmail: asOptStr(a.actor_email),
    action: asStr(a.action, 'compliance.event'),
    targetType: asStr(a.target_type) || asStr(a.resource_type) || 'compliance',
    targetId: asOptStr(a.target_id) ?? asOptStr(a.resource_id),
    summary: asOptStr(a.summary),
    details,
    createdAt: asStr(a.created_at),
  };
}

export function bandOf(index: number): 'green' | 'amber' | 'red' {
  if (index >= 85) return 'green';
  if (index >= 70) return 'amber';
  return 'red';
}

export function bandLabel(band: 'green' | 'amber' | 'red'): string {
  if (band === 'green') return 'Compliant';
  if (band === 'amber') return 'Needs Attention';
  return 'Critical Exposure';
}

export function normalizeSummary(raw: unknown, regs: readonly NormRegulation[], tasks: readonly NormTask[], docsCount: number): NormSummary {
  const s = asRec(raw);
  const complianceIndex = Math.max(
    0,
    Math.min(100, Math.round(asNum(s.compliance_index ?? s.score, 0))),
  );
  const rawBand = s.band;
  const band = rawBand === 'green' || rawBand === 'amber' || rawBand === 'red' ? rawBand : bandOf(complianceIndex);
  const regulationsCount = Math.round(asNum(s.regulations_count ?? s.total_regulations, regs.length));
  const fallbackOpenGaps = regs.filter((r) => r.status !== 'compliant').length;
  const openGaps = Math.round(
    asNum(
      s.open_gaps ??
        (s.at_risk_count != null || s.non_compliant_count != null
          ? asNum(s.at_risk_count) + asNum(s.non_compliant_count) + asNum(s.in_progress_count)
          : undefined),
      fallbackOpenGaps,
    ),
  );
  const fallbackCritical = regs.filter((r) => r.status !== 'compliant' && r.gapSeverity === 'critical').length;
  const criticalGaps = Math.round(asNum(s.critical_gaps, fallbackCritical));
  const fallbackOpenTasks = tasks.filter((t) => t.status !== 'complete').length;
  const openTasks = Math.round(asNum(s.open_tasks, fallbackOpenTasks));
  const fallbackOverdue = tasks.filter((t) => isTaskOverdue(t)).length;
  const overdueTasks = Math.round(asNum(s.overdue_tasks, fallbackOverdue));
  const documentsCount = Math.round(asNum(s.documents_count, docsCount));
  const recentRaw = Array.isArray(s.recent_updates) ? s.recent_updates.map(normalizeRegulation) : regs.slice(0, 6);
  return {
    complianceIndex,
    band,
    regulationsCount,
    openGaps,
    criticalGaps,
    openTasks,
    overdueTasks,
    documentsCount,
    recentUpdates: recentRaw,
  };
}

// --- Pure helpers ---

export function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function isTaskOverdue(task: Pick<NormTask, 'status' | 'dueDate'>): boolean {
  if (task.status === 'complete' || !task.dueDate) return false;
  return task.dueDate.slice(0, 10) < todayIso();
}

export function fmtBytes(n: number): string {
  if (!n) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function fmtShortDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return fmtDate(parsed);
}

export function statusBadgeClass(status: RegStatus): string {
  switch (status) {
    case 'compliant':
      return 'cbadge ok';
    case 'review':
      return 'cbadge warn';
    case 'at_risk':
      return 'cbadge high';
    case 'non_compliant':
      return 'cbadge crit';
  }
}

export function severityBadgeClass(sev: GapSeverity): string {
  switch (sev) {
    case 'critical':
      return 'cbadge crit';
    case 'high':
      return 'cbadge high';
    case 'medium':
      return 'cbadge med';
    case 'low':
      return 'cbadge warn';
    default:
      return 'cbadge neutral';
  }
}

export function priorityBadgeClass(p: TaskPriority): string {
  switch (p) {
    case 'critical':
      return 'cbadge crit';
    case 'high':
      return 'cbadge high';
    case 'medium':
      return 'cbadge med';
    default:
      return 'cbadge neutral';
  }
}

export function csvCell(v: unknown): string {
  const s = v == null ? '' : String(v);
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function downloadCsv(filename: string, rows: readonly (readonly unknown[])[]) {
  const csv = rows.map((r) => r.map(csvCell).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function explainGap(reg: NormRegulation, linkedRisks: readonly Risk[]): { headline: string; rationale: string; action: string } {
  const topScore = linkedRisks.reduce((m, r) => Math.max(m, r.score), 0);
  const weightImpact =
    reg.status === 'non_compliant'
      ? 'contributes only 15/100 to the Compliance Index'
      : reg.status === 'at_risk'
        ? 'contributes 50/100 to the Compliance Index'
        : 'contributes 75/100 while under compliance review';

  const riskNote = linkedRisks.length
    ? `Linked to ${fmtInt(linkedRisks.length)} active workspace ${linkedRisks.length === 1 ? 'risk' : 'risks'} (peak score ${Math.round(topScore)}/100).`
    : 'No workspace supply chain risks are linked yet; link relevant exposures to trace operational impact.';

  const headline = `${SEVERITY_LABELS[reg.gapSeverity]} severity ${STATUS_LABELS[reg.status].toLowerCase()} obligation in ${reg.jurisdiction} (${reg.category}).`;
  const rationale = `Flagged because ${reg.code} is marked ${STATUS_LABELS[reg.status]} and ${weightImpact}. ${riskNote}${reg.notes ? ` Notes: ${reg.notes}` : ''}`;
  const action =
    reg.status === 'non_compliant'
      ? 'Assign an urgent remediation task with verified closure evidence and upload supporting filing.'
      : reg.status === 'at_risk'
        ? 'Schedule a control assessment before the effective date and attach compliance evidence.'
        : 'Complete legal review and confirm control sign-off to move this obligation to Compliant.';
  return { headline, rationale, action };
}

export function summarizeDetails(details: Record<string, unknown> | null, summary: string | null): string {
  if (summary) return summary;
  if (!details) return '—';
  const parts = Object.entries(details)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`);
  return parts.length ? parts.join(' · ') : '—';
}
