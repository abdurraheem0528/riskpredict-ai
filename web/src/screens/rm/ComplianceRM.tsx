// Compliance for the Risk manager (boards RM-Compliance-*, RM-Compliance-link, RM-Compliance-phone).
// Same data and server calls as the classic page; the classic page stays for the Executive view.
import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createComplianceTask,
  createRegulation,
  fetchComplianceAuditLogs,
  fetchComplianceDocs,
  fetchComplianceSummary,
  fetchComplianceTasks,
  fetchRegulations,
  updateComplianceTask,
  updateRegulation,
  uploadComplianceDoc,
  type ComplianceTaskStatus,
} from '../../api/portal';
import { useRisks, type Risk } from '../../api/queries';
import { errorText } from '../../api/errors';
import { canManageCompliance, isReadOnlyRole, useSession } from '../../app/Session';
import { useToast } from '../../app/Toast';
import { useLocation } from '../../lib/router';
import { askedTask, dropTask } from '../asked';
import { ago, fmtInt, fmtUtcTimestamp } from '../../lib/format';
import { Icon } from '../../ui/Icon';
import { ErrorState, SkeletonRows } from '../../ui/parts';
import {
  AUDIT_ACTION_FILTERS,
  DOC_TYPES,
  SEVERITY_RANK,
  downloadCsv,
  explainGap,
  fmtBytes,
  fmtShortDate,
  isTaskOverdue,
  normalizeAudit,
  normalizeDoc,
  normalizeRegulation,
  normalizeSummary,
  normalizeTask,
  summarizeDetails,
  todayIso,
  type ComplianceTab,
  type GapSeverity,
  type NormRegulation,
  type NormTask,
  type RegStatus,
  type TaskPriority,
} from '../compliance-model';
import { Chevron, Layer, RowMenu, useMenu } from './parts';
import { Sev, St, scoreKind, type SevKind } from './Sev';
import './rm-compliance.css';

// --- Words and marks from the boards (sentence case) ---

const TAB_LIST: { id: ComplianceTab; label: string; short: string }[] = [
  { id: 'overview', label: 'Overview and gaps', short: 'Gaps' },
  { id: 'library', label: 'Regulatory library', short: 'Library' },
  { id: 'tasks', label: 'Tasks', short: 'Tasks' },
  { id: 'documents', label: 'Documents', short: 'Docs' },
  { id: 'audit', label: 'Audit trail', short: 'Audit' },
];

const REG_STATUS: Record<RegStatus, { label: string; kind: SevKind }> = {
  non_compliant: { label: 'Non-compliant', kind: 'crit' },
  at_risk: { label: 'At risk', kind: 'high' },
  review: { label: 'Under review', kind: 'wait' },
  compliant: { label: 'Compliant', kind: 'ok' },
};
const REG_STATUS_ORDER: RegStatus[] = ['compliant', 'review', 'at_risk', 'non_compliant'];

const SEV: Record<GapSeverity, { label: string; kind: SevKind }> = {
  critical: { label: 'Critical', kind: 'crit' },
  high: { label: 'High', kind: 'high' },
  medium: { label: 'Medium', kind: 'med' },
  low: { label: 'Low', kind: 'low' },
  none: { label: 'None', kind: 'off' },
};

const CATEGORIES: { value: string; label: string }[] = [
  { value: 'trade', label: 'Trade and customs' },
  { value: 'sanctions', label: 'Sanctions and export control' },
  { value: 'esg', label: 'ESG and supply chain' },
  { value: 'cyber', label: 'Cybersecurity and privacy' },
  { value: 'financial', label: 'Financial and reporting' },
  { value: 'labour', label: 'Labour and safety' },
];
const catLabel = (c: string) => CATEGORIES.find((x) => x.value === c.toLowerCase())?.label ?? c;

type TaskState = 'open' | 'in_progress' | 'blocked' | 'complete';
const TASK_STATE: Record<TaskState, { label: string; kind: SevKind; api: ComplianceTaskStatus }> = {
  open: { label: 'Open', kind: 'wait', api: 'not_started' },
  in_progress: { label: 'In progress', kind: 'med', api: 'in_progress' },
  blocked: { label: 'Blocked', kind: 'high', api: 'blocked' },
  complete: { label: 'Complete', kind: 'ok', api: 'complete' },
};
const taskState = (t: NormTask): TaskState => (t.blocked ? 'blocked' : t.status);

const DOC_TYPE_LABEL: Record<string, string> = {
  policy: 'Policy',
  certificate: 'Certificate',
  audit_report: 'Audit report',
  filing: 'Filing',
  evidence: 'Evidence',
  assessment: 'Assessment',
};
const docTypeLabel = (t: string) => DOC_TYPE_LABEL[t.toLowerCase()] ?? t;

const AUDIT_LABEL = new Map<string, string>(AUDIT_ACTION_FILTERS.filter((f) => f.value.includes('.')).map((f) => [f.value, f.label]));
const auditLabel = (action: string) => AUDIT_LABEL.get(action) ?? action;

const TARGET = 85;

function band(index: number): { label: string; kind: SevKind } {
  if (index >= TARGET) return { label: 'On target', kind: 'ok' };
  if (index >= 70) return { label: 'Moderate gap', kind: 'med' };
  return { label: 'Critical gap', kind: 'crit' };
}

// --- Page ---

export function ComplianceRM() {
  const { workspace, role, portalRole } = useSession();
  const ws = workspace.id;
  const qc = useQueryClient();
  const toast = useToast();
  const readOnly = isReadOnlyRole(role, portalRole) || !canManageCompliance(role, portalRole);

  const [tab, setTab] = useState<ComplianceTab>('overview');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [addReg, setAddReg] = useState(false);
  const [linking, setLinking] = useState<NormRegulation | null>(null);
  const [newTask, setNewTask] = useState<TaskDraft | null>(null);
  const [auditAction, setAuditAction] = useState('');
  // ?new=task&title=… (the Agent): the form, filled in. Nothing is saved until "Create task" is pressed.
  const address = useLocation().query.toString();
  useEffect(() => {
    const task = askedTask(new URLSearchParams(address));
    if (!task || readOnly) return;
    setTab('tasks');
    setNewTask({ ...task, regulationId: '' });
  }, [address, readOnly]);

  const summaryQ = useQuery({ queryKey: [ws, 'compliance', 'summary'], queryFn: () => fetchComplianceSummary(ws) });
  const regsQ = useQuery({ queryKey: [ws, 'compliance', 'regulations'], queryFn: () => fetchRegulations(ws) });
  const tasksQ = useQuery({ queryKey: [ws, 'compliance', 'tasks'], queryFn: () => fetchComplianceTasks(ws) });
  const docsQ = useQuery({ queryKey: [ws, 'compliance', 'documents'], queryFn: () => fetchComplianceDocs(ws) });
  const auditQ = useQuery({
    queryKey: [ws, 'compliance', 'audit', auditAction],
    queryFn: () =>
      fetchComplianceAuditLogs(ws, { limit: 150, ...(auditAction ? { action: auditAction } : {}) } as Parameters<
        typeof fetchComplianceAuditLogs
      >[1]),
  });
  const risksQ = useRisks(ws, { category: null, sort: '-score', limit: 50, entityId: null, group: 'story' });

  const regulations = useMemo(() => (regsQ.data?.items ?? []).map(normalizeRegulation), [regsQ.data]);
  const tasks = useMemo(() => (tasksQ.data?.items ?? []).map(normalizeTask), [tasksQ.data]);
  const documents = useMemo(() => (docsQ.data?.items ?? []).map(normalizeDoc), [docsQ.data]);
  const auditLogs = useMemo(() => (auditQ.data?.items ?? []).map(normalizeAudit), [auditQ.data]);
  const risks = useMemo(() => risksQ.data?.pages.flatMap((p) => p.items) ?? [], [risksQ.data]);
  const riskById = useMemo(() => new Map(risks.map((r) => [r.id, r])), [risks]);
  const regById = useMemo(() => new Map(regulations.map((r) => [r.id, r])), [regulations]);
  const summary = useMemo(
    () => normalizeSummary(summaryQ.data, regulations, tasks, documents.length),
    [summaryQ.data, regulations, tasks, documents.length],
  );
  const compliant = regulations.filter((r) => r.status === 'compliant').length;
  const gaps = useMemo(
    () =>
      regulations
        .filter((r) => r.status !== 'compliant')
        .sort(
          (a, b) =>
            SEVERITY_RANK[b.gapSeverity] - SEVERITY_RANK[a.gapSeverity] ||
            (b.status === 'non_compliant' ? 1 : 0) - (a.status === 'non_compliant' ? 1 : 0) ||
            b.updatedAt.localeCompare(a.updatedAt),
        ),
    [regulations],
  );

  const invalidate = () => void qc.invalidateQueries({ queryKey: [ws, 'compliance'] });

  const updateRegMut = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: Record<string, unknown> }) =>
      updateRegulation(ws, id, payload as unknown as Parameters<typeof updateRegulation>[2]),
    onSuccess: () => {
      invalidate();
      setLinking(null);
      toast({ text: 'Regulation updated.' });
    },
    onError: (err) => toast({ text: errorText(err) }),
  });

  const changeStatus = (reg: NormRegulation, next: RegStatus) => {
    if (readOnly || next === reg.status) return;
    const sev: GapSeverity =
      next === 'compliant'
        ? 'none'
        : reg.gapSeverity === 'none'
          ? next === 'non_compliant'
            ? 'critical'
            : next === 'at_risk'
              ? 'high'
              : 'medium'
          : reg.gapSeverity;
    updateRegMut.mutate({ id: reg.id, payload: { status: next, gap_severity: sev } });
  };

  const taskFromGap = (reg: NormRegulation) => {
    if (readOnly) return;
    setTab('tasks');
    setNewTask({
      title: `Remediate ${reg.code}: ${reg.title}`,
      regulationId: reg.id,
      assignee: '',
      priority: reg.gapSeverity === 'critical' ? 'critical' : reg.gapSeverity === 'high' ? 'high' : 'medium',
      due: '',
      description: reg.notes ?? `Address the ${REG_STATUS[reg.status].label.toLowerCase()} gap for ${reg.code}.`,
    });
  };

  const hasIndex = summary.regulationsCount > 0 && Number.isFinite(summaryQ.data?.compliance_index);
  const reportReady = [summaryQ, regsQ, tasksQ, docsQ, auditQ].every((q) => q.isSuccess && !q.isFetching);

  const exportReport = () => {
    if (!reportReady) return;
    const rows: (readonly unknown[])[] = [
      ['Section', 'Code / Ref', 'Title / Action', 'Jurisdiction / Actor', 'Status / Priority', 'Severity / Version', 'Date', 'Details'],
      [
        'Summary',
        'INDEX',
        hasIndex ? `Compliance index ${summary.complianceIndex}% (${band(summary.complianceIndex).label})` : 'Compliance index: Not assessed',
        workspace.name,
        `${summary.regulationsCount} regulations`,
        `${summary.openGaps} open gaps (${summary.criticalGaps} critical)`,
        todayIso(),
        `${summary.openTasks} open tasks (${summary.overdueTasks} overdue), ${summary.documentsCount} documents`,
      ],
      ...regulations.map((r) => [
        'Regulation',
        r.code,
        r.title,
        r.jurisdiction,
        REG_STATUS[r.status].label,
        SEV[r.gapSeverity].label,
        r.effectiveDate ?? '',
        `${catLabel(r.category)}; ${r.linkedRiskIds.length} linked risks${r.notes ? `; ${r.notes}` : ''}`,
      ]),
      ...tasks.map((t) => [
        'Task',
        t.regulationId ? (regById.get(t.regulationId)?.code ?? t.regulationId) : 'General',
        t.title,
        t.assigneeName ?? 'Unassigned',
        TASK_STATE[taskState(t)].label,
        SEV[t.priority].label,
        t.dueDate ?? '',
        t.evidenceNote ?? t.description ?? '',
      ]),
      ...documents.map((d) => [
        'Document',
        d.regulationRef,
        d.title,
        d.uploadedByName,
        docTypeLabel(d.docType),
        `v${d.version}`,
        d.effectiveDate ?? d.createdAt.slice(0, 10),
        `${d.fileName} (${fmtBytes(d.fileSizeBytes)})`,
      ]),
      ...auditLogs.slice(0, 100).map((a) => [
        'Audit',
        a.targetType,
        a.action,
        a.actorName,
        a.targetId ?? '',
        '',
        a.createdAt,
        summarizeDetails(a.details, a.summary),
      ]),
    ];
    downloadCsv(`compliance-audit-report-${todayIso()}.csv`, rows);
    toast({ text: 'Compliance audit report exported.' });
  };

  if (summaryQ.isError && regsQ.isError) {
    return (
      <div className="cpage rmp" role="main" aria-label="Compliance">
        <div className="p-page">
          <ErrorState
            error={summaryQ.error ?? regsQ.error}
            title="Compliance data could not be loaded"
            retry={() => {
              void summaryQ.refetch();
              void regsQ.refetch();
            }}
          />
        </div>
      </div>
    );
  }

  const counts: Record<ComplianceTab, number | null> = {
    overview: regsQ.isSuccess ? gaps.length : null,
    library: regsQ.isSuccess ? regulations.length : null,
    tasks: tasksQ.isSuccess ? tasks.filter((t) => t.status !== 'complete').length : null,
    documents: docsQ.isSuccess ? documents.length : null,
    audit: auditQ.isSuccess ? auditLogs.length : null,
  };
  const updated = summaryQ.dataUpdatedAt ? ago(new Date(summaryQ.dataUpdatedAt).toISOString()) : null;
  const b = band(summary.complianceIndex);

  return (
    <div className="cpage rmp" role="main" aria-label="Compliance">
      <div className="p-page">
        <header className="p-phead">
          <div>
            <h1>Compliance overview</h1>
            <p>
              Review obligations, assign tasks and record evidence.
              {updated ? ` Updated ${updated}.` : ''}
            </p>
          </div>
          <div className="p-acts">
            <button type="button" className="p-btn" onClick={exportReport} disabled={!reportReady}>
              <Icon name="export" size={14} />
              Export audit report (CSV)
            </button>
            <button type="button" className="p-btn" onClick={() => window.print()}>
              Print / PDF
            </button>
          </div>
        </header>

        {summaryQ.isError ? (
          <section className="p-grp p-pad16">
            <ErrorState title="Could not load the compliance summary" error={summaryQ.error} retry={() => void summaryQ.refetch()} />
          </section>
        ) : summaryQ.isPending ? (
          <section className="p-grp p-pad16">
            <SkeletonRows n={2} h={40} />
          </section>
        ) : tab === 'overview' ? (
          <>
            <section className="p-grp c-hero" aria-label="Compliance index">
              <div>
                <div className="c-hl">Compliance index</div>
                {hasIndex ? (
                  <>
                    <div className="c-hv">
                      <b className="num">{summary.complianceIndex}%</b>
                      <span className="c-band">
                        <Sev kind={b.kind} size={18} />
                        {b.label}
                      </span>
                    </div>
                    <p>
                      {summary.complianceIndex < TARGET
                        ? `${TARGET - summary.complianceIndex} points below your ${TARGET}% target. Below 70% needs immediate remediation.`
                        : `At or above your ${TARGET}% target.`}
                    </p>
                  </>
                ) : (
                  <>
                    <div className="c-hv">
                      <b className="c-na">Not assessed</b>
                    </div>
                    <p>{summary.regulationsCount ? 'Score unavailable' : 'No regulations tracked'}</p>
                  </>
                )}
              </div>
              <div aria-hidden="true">
                <div className="c-hbar">
                  <i className={b.kind} style={{ width: `${hasIndex ? summary.complianceIndex : 0}%` }} />
                  <s style={{ left: `${TARGET}%` }} />
                </div>
                <div className="c-hlab">
                  <span style={{ left: 0 }}>0</span>
                  <span style={{ left: `${TARGET}%`, transform: 'translateX(-50%)' }}>Target {TARGET}%</span>
                  <span style={{ right: 0 }}>100</span>
                </div>
              </div>
            </section>
            <section className="p-grp c-strip" aria-label="Summary">
              <div>
                <b className="num">{fmtInt(summary.regulationsCount)}</b>
                <span>Regulations · {regsQ.isSuccess ? `${fmtInt(compliant)} compliant` : 'details unavailable'}</span>
              </div>
              <div>
                <b className="num">{fmtInt(summary.openGaps)}</b>
                <span>Open gaps · {fmtInt(summary.criticalGaps)} critical</span>
              </div>
              <div>
                <b className="num">{fmtInt(summary.openTasks)}</b>
                <span>Open tasks · {summary.overdueTasks ? `${fmtInt(summary.overdueTasks)} overdue` : 'none overdue'}</span>
              </div>
              <div>
                <b className="num">{fmtInt(summary.documentsCount)}</b>
                <span>Documents · with versions</span>
              </div>
            </section>
          </>
        ) : (
          <section className="p-grp c-strip c-strip5" aria-label="Summary">
            <div>
              <b className="num">{hasIndex ? `${summary.complianceIndex}%` : 'Not assessed'}</b>
              <span className="c-ks">
                {hasIndex && <Sev kind={b.kind} size={14} />}
                {hasIndex ? b.label : 'Compliance index'}
              </span>
            </div>
            <div>
              <b className="num">{fmtInt(summary.regulationsCount)}</b>
              <span>Active regulations</span>
            </div>
            <div>
              <b className="num">{fmtInt(summary.openGaps)}</b>
              <span>Open gaps</span>
            </div>
            <div>
              <b className="num">{fmtInt(summary.openTasks)}</b>
              <span>Open tasks</span>
            </div>
            <div>
              <b className="num">{fmtInt(summary.documentsCount)}</b>
              <span>Versioned documents</span>
            </div>
          </section>
        )}

        <div className="c-tabs" role="tablist" aria-label="Compliance sections">
          {TAB_LIST.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`c-tab-${t.id}`}
              aria-label={t.label}
              aria-selected={tab === t.id}
              aria-controls={`c-panel-${t.id}`}
              className="c-tab"
              onClick={() => setTab(t.id)}
            >
              <span className="c-tl">{t.label}</span>
              <span className="c-ts" aria-hidden="true">
                {t.short}
              </span>
              {counts[t.id] != null && <span className="c-n num">{fmtInt(counts[t.id] ?? 0)}</span>}
            </button>
          ))}
        </div>

        <div role="tabpanel" id={`c-panel-${tab}`} aria-labelledby={`c-tab-${tab}`} className="c-panel" key={tab}>
          {tab === 'overview' && (
            <div className="c-twocol">
              <section className="p-grp">
                <div className="p-cardh">
                  <h2>Open compliance gaps</h2>
                  <span className="p-bd">Ranked by severity</span>
                </div>
                {regsQ.isPending ? (
                  <div className="p-pad16">
                    <SkeletonRows n={3} h={64} />
                  </div>
                ) : regsQ.isError ? (
                  <div className="p-pad16">
                    <ErrorState title="Could not load regulations" error={regsQ.error} retry={() => void regsQ.refetch()} />
                  </div>
                ) : gaps.length === 0 ? (
                  <p className="p-empty">
                    {regulations.length
                      ? 'No open gaps in the regulations reviewed.'
                      : readOnly
                        ? 'This workspace has no regulations yet.'
                        : 'Open the Regulatory library to add your first regulation.'}
                  </p>
                ) : (
                  <ul className="c-gaps">
                    {gaps.map((reg) => (
                      <GapRow
                        key={reg.id}
                        reg={reg}
                        expanded={Boolean(open[reg.id])}
                        onToggle={() => setOpen((o) => ({ ...o, [reg.id]: !o[reg.id] }))}
                        linked={reg.linkedRiskIds.map((id) => riskById.get(id)).filter((r): r is Risk => Boolean(r))}
                        onTask={readOnly ? null : () => taskFromGap(reg)}
                      />
                    ))}
                  </ul>
                )}
              </section>
              <section className="p-grp">
                <div className="p-cardh">
                  <h2>Recent regulatory updates</h2>
                  <button type="button" className="p-btn gh sm" onClick={() => setTab('library')}>
                    Open library
                  </button>
                </div>
                {summary.recentUpdates.length === 0 ? (
                  <p className="p-empty">No regulatory updates yet.</p>
                ) : (
                  <ul className="c-ups">
                    {summary.recentUpdates.slice(0, 6).map((u) => (
                      <li key={u.id}>
                        <div className="c-l1">
                          <span className="p-code">{u.code}</span>
                          <St kind={REG_STATUS[u.status].kind}>{REG_STATUS[u.status].label}</St>
                        </div>
                        <b>{u.title}</b>
                        <small>
                          {u.jurisdiction} · Updated {ago(u.updatedAt)}
                        </small>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          )}

          {tab === 'library' && (
            <Library
              regulations={regulations}
              regsQ={regsQ}
              readOnly={readOnly}
              workspaceName={workspace.name}
              onAdd={() => setAddReg(true)}
              onStatus={changeStatus}
              onLink={(r) => setLinking(r)}
              onTask={taskFromGap}
            />
          )}

          {tab === 'tasks' && (
            <Tasks
              ws={ws}
              tasks={tasks}
              tasksQ={tasksQ}
              regById={regById}
              readOnly={readOnly}
              onNew={() =>
                setNewTask({ title: '', regulationId: '', assignee: '', priority: 'medium', due: '', description: '' })
              }
            />
          )}

          {tab === 'documents' && <Documents ws={ws} documents={documents} docsQ={docsQ} regulations={regulations} readOnly={readOnly} />}

          {tab === 'audit' && <Audit logs={auditLogs} auditQ={auditQ} action={auditAction} setAction={setAuditAction} />}
        </div>
      </div>

      {addReg && !readOnly && <AddRegulation ws={ws} onClose={() => setAddReg(false)} />}
      {linking && !readOnly && (
        <LinkDrawer
          reg={linking}
          risks={risks}
          risksQ={risksQ}
          saving={updateRegMut.isPending}
          onClose={() => setLinking(null)}
          onSave={(ids) => updateRegMut.mutate({ id: linking.id, payload: { linked_risk_ids: ids } })}
        />
      )}
      {newTask && !readOnly && <NewTask ws={ws} draft={newTask} regulations={regulations} onClose={() => { setNewTask(null); dropTask(); }} />}
    </div>
  );
}

// --- Overview: one gap ---

function GapRow({
  reg,
  expanded,
  onToggle,
  linked,
  onTask,
}: {
  reg: NormRegulation;
  expanded: boolean;
  onToggle: () => void;
  linked: Risk[];
  onTask: (() => void) | null;
}) {
  const e = explainGap(reg, linked);
  const id = `c-gap-${reg.id}`;
  return (
    <li className="c-gap">
      <div className="c-gt">
        <div className="c-tags">
          <span className="p-code">{reg.code}</span>
          <St kind={SEV[reg.gapSeverity].kind}>{SEV[reg.gapSeverity].label}</St>
          <St kind={REG_STATUS[reg.status].kind}>{REG_STATUS[reg.status].label}</St>
        </div>
        <button type="button" className="c-gbtn" aria-expanded={expanded} aria-controls={id} onClick={onToggle}>
          {reg.title}
          <Chevron size={14} />
        </button>
        <div className="c-gm">
          {reg.jurisdiction} · {catLabel(reg.category)} · {fmtInt(reg.linkedRiskIds.length)} linked{' '}
          {reg.linkedRiskIds.length === 1 ? 'risk' : 'risks'}
          {reg.effectiveDate ? ` · Effective ${fmtShortDate(reg.effectiveDate)}` : ''}
        </div>
      </div>
      {onTask && (
        <div className="c-ga">
          <button type="button" className="p-btn sm" onClick={onTask}>
            Create task
          </button>
        </div>
      )}
      {expanded && (
        <div className="c-expl" id={id}>
          <div>
            <h4>Assessment</h4>
            <p>{e.headline}</p>
          </div>
          <div>
            <h4>Recommended step</h4>
            <p>{e.action}</p>
          </div>
          <div className="full">
            <h4>Rationale</h4>
            <p>{e.rationale}</p>
          </div>
          {linked.length > 0 && (
            <div className="full">
              <h4>Linked workspace risks</h4>
              <div className="c-lr">
                {linked.map((r) => (
                  <span key={r.id} className="c-lrc">
                    {r.title}
                    <span className="c-sevtag">
                      <Sev kind={scoreKind(r.score)} size={12} />
                      <b className="num">{Math.round(r.score)}</b>
                    </span>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

// --- Regulatory library ---

type Q = { isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown };

function StatusMenu({ reg, onPick }: { reg: NormRegulation; onPick: (s: RegStatus) => void }) {
  const m = useMenu();
  const cur = REG_STATUS[reg.status];
  return (
    <span className="p-mw" ref={m.ref}>
      <button
        type="button"
        className="p-sel c-stsel"
        aria-haspopup="menu"
        aria-expanded={m.open}
        aria-label={`Change status of ${reg.code}, now ${cur.label}`}
        onClick={() => m.setOpen(!m.open)}
      >
        <St kind={cur.kind}>{cur.label}</St>
        <Chevron size={12} />
      </button>
      {m.open && (
        <div className="p-menu l" role="menu" aria-label={`Status of ${reg.code}`}>
          {REG_STATUS_ORDER.map((s) => (
            <button
              key={s}
              type="button"
              role="menuitemradio"
              aria-checked={s === reg.status}
              className="p-mi"
              onClick={() => {
                m.setOpen(false);
                onPick(s);
              }}
            >
              <Sev kind={REG_STATUS[s].kind} />
              {REG_STATUS[s].label}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

function Library({
  regulations,
  regsQ,
  readOnly,
  workspaceName,
  onAdd,
  onStatus,
  onLink,
  onTask,
}: {
  regulations: NormRegulation[];
  regsQ: Q;
  readOnly: boolean;
  workspaceName: string;
  onAdd: () => void;
  onStatus: (r: NormRegulation, s: RegStatus) => void;
  onLink: (r: NormRegulation) => void;
  onTask: (r: NormRegulation) => void;
}) {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [jur, setJur] = useState('');
  const jurisdictions = useMemo(
    () => [...new Set(regulations.map((r) => r.jurisdiction).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [regulations],
  );
  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return regulations.filter((r) => {
      if (status && r.status !== status) return false;
      if (jur && r.jurisdiction.toLowerCase() !== jur.toLowerCase()) return false;
      if (!s) return true;
      return [r.code, r.title, r.jurisdiction, r.category, r.notes ?? ''].some((v) => v.toLowerCase().includes(s));
    });
  }, [regulations, q, status, jur]);

  return (
    <section className="c-sect">
      <div className="p-ph2">
        <div>
          <h2>Regulatory library</h2>
          <p>
            {fmtInt(regulations.length)} {regulations.length === 1 ? 'regulation' : 'regulations'} tracked for {workspaceName}
          </p>
        </div>
        {!readOnly && (
          <button type="button" className="p-btn pri" onClick={onAdd}>
            <Icon name="add" size={14} />
            Add regulation
          </button>
        )}
      </div>
      <div className="p-filters">
        <label className="p-srch f">
          <Icon name="search" size={14} />
          <input
            type="search"
            aria-label="Search regulations"
            placeholder="Search code, regulation, jurisdiction or notes"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
        <select className="p-sel" aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          {REG_STATUS_ORDER.map((s) => (
            <option key={s} value={s}>
              {REG_STATUS[s].label}
            </option>
          ))}
        </select>
        <select className="p-sel" aria-label="Filter by jurisdiction" value={jur} onChange={(e) => setJur(e.target.value)}>
          <option value="">All jurisdictions</option>
          {jurisdictions.map((j) => (
            <option key={j} value={j}>
              {j}
            </option>
          ))}
        </select>
      </div>
      <div className="p-grp p-tblw">
        {regsQ.isPending ? (
          <SkeletonRows n={4} />
        ) : regsQ.isError ? (
          <ErrorState title="Could not load regulations" error={regsQ.error} retry={() => void regsQ.refetch()} />
        ) : rows.length === 0 ? (
          <p className="p-empty">{regulations.length ? 'No regulations match these filters.' : 'No regulations yet.'}</p>
        ) : (
          <table className="p-tbl">
            <thead>
              <tr>
                <th>Code</th>
                <th>Regulation</th>
                <th>Jurisdiction</th>
                <th>Status</th>
                <th>Linked risks</th>
                <th>Effective</th>
                {!readOnly && (
                  <th>
                    <span className="vh">Actions</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <span className="p-code">{r.code}</span>
                  </td>
                  <td>
                    <b>{r.title}</b>
                    <small>{catLabel(r.category)}</small>
                  </td>
                  <td>{r.jurisdiction}</td>
                  <td>
                    {readOnly ? (
                      <St kind={REG_STATUS[r.status].kind}>{REG_STATUS[r.status].label}</St>
                    ) : (
                      <StatusMenu reg={r} onPick={(s) => onStatus(r, s)} />
                    )}
                  </td>
                  <td className="num">
                    {r.linkedRiskIds.length === 0
                      ? 'No risks'
                      : `${fmtInt(r.linkedRiskIds.length)} ${r.linkedRiskIds.length === 1 ? 'risk' : 'risks'}`}
                  </td>
                  <td className="num">{fmtShortDate(r.effectiveDate)}</td>
                  {!readOnly && (
                    <td>
                      <div className="p-acell">
                        <RowMenu
                          label={`Actions for ${r.code}`}
                          items={[
                            { label: 'Link risk', run: () => onLink(r) },
                            { label: 'Start a task', run: () => onTask(r) },
                          ]}
                        />
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

function AddRegulation({ ws, onClose }: { ws: string; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [code, setCode] = useState('');
  const [title, setTitle] = useState('');
  const [jur, setJur] = useState('European Union');
  const [cat, setCat] = useState('trade');
  const [status, setStatus] = useState<RegStatus>('review');
  const [sev, setSev] = useState<GapSeverity>('medium');
  const [effective, setEffective] = useState('');
  const [notes, setNotes] = useState('');
  const mut = useMutation({
    mutationFn: (payload: Record<string, unknown>) =>
      createRegulation(ws, payload as unknown as Parameters<typeof createRegulation>[1]),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [ws, 'compliance'] });
      toast({ text: 'Regulation added to library.' });
      onClose();
    },
    onError: (err) => toast({ text: errorText(err) }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!code.trim() || !title.trim()) {
      toast({ text: 'Enter both a regulation code and title.' });
      return;
    }
    mut.mutate({
      code: code.trim(),
      title: title.trim(),
      name: title.trim(),
      jurisdiction: jur.trim() || 'Global',
      category: cat,
      status,
      gap_severity: status === 'compliant' ? 'none' : sev,
      effective_date: effective || null,
      notes: notes.trim() || null,
      linked_risk_ids: [],
    });
  };
  const dismiss = () => {
    if (mut.isPending) return;
    const dirty = code || title || notes || effective || jur !== 'European Union' ||
      cat !== 'trade' || status !== 'review' || sev !== 'medium';
    if (!dirty || window.confirm('Discard the unsaved regulation?')) onClose();
  };
  return (
    <Layer wide labelledBy="c-addreg-h" describedBy="c-addreg-p" onClose={dismiss}>
      <form onSubmit={submit}>
        <h2 id="c-addreg-h">Add a regulation</h2>
        <p id="c-addreg-p">Track a new obligation and set where you stand against it.</p>
        <div className="p-fgrid">
          <label className="p-field">
            <span>Regulation code</span>
            <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="EU-CSDDD-2026" required />
          </label>
          <label className="p-field">
            <span>Regulation title</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Corporate sustainability due diligence" required />
          </label>
          <label className="p-field">
            <span>Jurisdiction</span>
            <input value={jur} onChange={(e) => setJur(e.target.value)} />
          </label>
          <label className="p-field">
            <span>Category</span>
            <select value={cat} onChange={(e) => setCat(e.target.value)}>
              {CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <label className="p-field">
            <span>Status</span>
            <select value={status} onChange={(e) => setStatus(e.target.value as RegStatus)}>
              {REG_STATUS_ORDER.map((s) => (
                <option key={s} value={s}>
                  {REG_STATUS[s].label}
                </option>
              ))}
            </select>
          </label>
          <label className="p-field">
            <span>Gap severity</span>
            <select
              value={status === 'compliant' ? 'none' : sev}
              disabled={status === 'compliant'}
              onChange={(e) => setSev(e.target.value as GapSeverity)}
            >
              {(['none', 'low', 'medium', 'high', 'critical'] as GapSeverity[]).map((s) => (
                <option key={s} value={s}>
                  {SEV[s].label}
                </option>
              ))}
            </select>
            <small>Locked to None when the status is Compliant.</small>
          </label>
          <label className="p-field">
            <span>Effective date</span>
            <input type="date" value={effective} onChange={(e) => setEffective(e.target.value)} />
          </label>
          <label className="p-field full">
            <span>Compliance notes</span>
            <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
        </div>
        <div className="p-dact">
          <button type="button" className="p-btn" onClick={dismiss}>
            Cancel
          </button>
          <button type="submit" className="p-btn pri" disabled={mut.isPending}>
            {mut.isPending ? 'Saving…' : 'Save regulation'}
          </button>
        </div>
      </form>
    </Layer>
  );
}

function LinkDrawer({
  reg,
  risks,
  risksQ,
  saving,
  onClose,
  onSave,
}: {
  reg: NormRegulation;
  risks: Risk[];
  risksQ: Q;
  saving: boolean;
  onClose: () => void;
  onSave: (ids: string[]) => void;
}) {
  const [picked, setPicked] = useState<string[]>(reg.linkedRiskIds);
  const [q, setQ] = useState('');
  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return risks;
    return risks.filter((r) => r.title.toLowerCase().includes(s) || (r.entity?.name ?? '').toLowerCase().includes(s));
  }, [risks, q]);
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  return (
    <Layer kind="drawer" labelledBy="c-link-h" onClose={onClose}>
      <div className="p-dh">
        <div>
          <h2 id="c-link-h">Link workspace risks</h2>
          <p>
            {reg.code} · {reg.title}
          </p>
        </div>
        <button type="button" className="p-ib" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={16} />
        </button>
      </div>
      <div className="c-dsrch">
        <label className="p-srch f">
          <Icon name="search" size={14} />
          <input
            type="search"
            aria-label="Search risks"
            placeholder="Search risks by name or entity"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
      </div>
      <div className="p-db">
        {risksQ.isPending ? (
          <SkeletonRows n={5} h={52} />
        ) : risksQ.isError ? (
          <ErrorState title="Could not load workspace risks" error={risksQ.error} retry={() => void risksQ.refetch()} />
        ) : rows.length === 0 ? (
          <p className="p-empty">{risks.length ? 'No risks match this search.' : 'This workspace has no risks yet.'}</p>
        ) : (
          rows.map((r) => {
            const k = scoreKind(r.score);
            return (
              <label key={r.id} className="c-pick">
                <input type="checkbox" checked={picked.includes(r.id)} onChange={() => toggle(r.id)} />
                <span className="c-pt">
                  <b>{r.entity?.name ?? r.title}</b>
                  <small>{r.title}</small>
                </span>
                <span className="c-sevtag">
                  <Sev kind={k} size={14} />
                  <b className="num">{Math.round(r.score)}</b>
                </span>
              </label>
            );
          })
        )}
      </div>
      <div className="p-dfoot">
        <span>{fmtInt(picked.length)} selected</span>
        <button type="button" className="p-btn" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="p-btn pri" disabled={saving} onClick={() => onSave(picked)}>
          {saving ? 'Saving…' : 'Save links'}
        </button>
      </div>
    </Layer>
  );
}

// --- Tasks ---

type TaskDraft = { title: string; regulationId: string; assignee: string; priority: TaskPriority; due: string; description: string };
type TaskFilter = 'all' | 'open' | 'in_progress' | 'blocked' | 'overdue' | 'complete';

function Tasks({
  ws,
  tasks,
  tasksQ,
  regById,
  readOnly,
  onNew,
}: {
  ws: string;
  tasks: NormTask[];
  tasksQ: Q;
  regById: Map<string, NormRegulation>;
  readOnly: boolean;
  onNew: () => void;
}) {
  const [filter, setFilter] = useState<TaskFilter>('all');
  const [editing, setEditing] = useState<string | null>(null);
  const count = (f: TaskFilter) =>
    tasks.filter((t) =>
      f === 'all' ? t.status !== 'complete' : f === 'overdue' ? isTaskOverdue(t) : taskState(t) === f,
    ).length;
  const rows = tasks.filter((t) =>
    filter === 'all' ? true : filter === 'overdue' ? isTaskOverdue(t) : taskState(t) === filter,
  );
  const chips: { id: TaskFilter; label: string }[] = [
    { id: 'all', label: 'All open' },
    { id: 'open', label: 'Open' },
    { id: 'in_progress', label: 'In progress' },
    { id: 'blocked', label: 'Blocked' },
    { id: 'overdue', label: 'Overdue' },
    { id: 'complete', label: 'Complete' },
  ];
  const openCount = count('all');

  return (
    <section className="c-sect">
      <div className="p-ph2">
        <div>
          <h2>Compliance tasks</h2>
          <p>
            {filter === 'all'
              ? `Showing all ${fmtInt(openCount)} open ${openCount === 1 ? 'task' : 'tasks'}.`
              : `Showing ${fmtInt(rows.length)} ${chips.find((c) => c.id === filter)?.label.toLowerCase()} ${rows.length === 1 ? 'task' : 'tasks'}.`}
          </p>
        </div>
        {!readOnly && (
          <button type="button" className="p-btn pri" onClick={onNew}>
            <Icon name="add" size={14} />
            New task
          </button>
        )}
      </div>
      <div className="p-chips" role="group" aria-label="Filter tasks">
        {chips.map((c) => (
          <button key={c.id} type="button" className="p-chip" aria-pressed={filter === c.id} onClick={() => setFilter(c.id)}>
            {c.label} <span className="cn num">{fmtInt(count(c.id))}</span>
          </button>
        ))}
      </div>
      <div className="p-grp p-tblw">
        {tasksQ.isPending ? (
          <SkeletonRows n={4} />
        ) : tasksQ.isError ? (
          <ErrorState title="Could not load compliance tasks" error={tasksQ.error} retry={() => void tasksQ.refetch()} />
        ) : rows.length === 0 ? (
          <p className="p-empty">{tasks.length ? 'No tasks match this filter.' : 'No compliance tasks yet.'}</p>
        ) : (
          <table className="p-tbl">
            <thead>
              <tr>
                <th>Task</th>
                <th>Regulation</th>
                <th>Assignee</th>
                <th>Priority</th>
                <th>Due</th>
                <th>Status</th>
                {!readOnly && (
                  <th>
                    <span className="vh">Actions</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => {
                const st = TASK_STATE[taskState(t)];
                const reg = t.regulationId ? regById.get(t.regulationId) : null;
                return (
                  <tr key={t.id} className={editing === t.id ? 'hl' : undefined}>
                    <td>
                      <b>{t.title}</b>
                      {t.status === 'complete' && t.evidenceNote ? <small>Evidence: {t.evidenceNote}</small> : null}
                    </td>
                    <td>{reg ? <span className="p-code">{reg.code}</span> : <span className="c-mut">General</span>}</td>
                    <td>{t.assigneeName ?? <span className="c-mut">Unassigned</span>}</td>
                    <td>
                      <St kind={SEV[t.priority].kind}>{SEV[t.priority].label}</St>
                    </td>
                    <td className="num">
                      <span className="c-due">
                        {fmtShortDate(t.dueDate)}
                        {isTaskOverdue(t) && <span className="p-bd out">Overdue</span>}
                      </span>
                    </td>
                    <td>
                      <St kind={st.kind}>{st.label}</St>
                    </td>
                    {!readOnly && (
                      <td>
                        <div className="p-acell">
                          <button
                            type="button"
                            className="p-btn sm"
                            aria-label={`Edit task: ${t.title}`}
                            aria-expanded={editing === t.id}
                            onClick={() => setEditing(editing === t.id ? null : t.id)}
                          >
                            Edit
                          </button>
                          {editing === t.id && <EditTask ws={ws} task={t} onClose={() => setEditing(null)} />}
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

function EditTask({ ws, task, onClose }: { ws: string; task: NormTask; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [assignee, setAssignee] = useState(task.assigneeName ?? '');
  const [due, setDue] = useState(task.dueDate?.slice(0, 10) ?? '');
  const [priority, setPriority] = useState<TaskPriority>(task.priority);
  const [state, setState] = useState<TaskState>(taskState(task));
  const [evidence, setEvidence] = useState(task.evidenceNote ?? '');
  const [err, setErr] = useState<string | null>(null);
  const mut = useMutation({
    mutationFn: (payload: Parameters<typeof updateComplianceTask>[2]) => updateComplianceTask(ws, task.id, payload),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [ws, 'compliance'] });
      toast({ text: 'Compliance task updated.' });
      onClose();
    },
    onError: (e) => toast({ text: errorText(e) }),
  });
  const save = (e: FormEvent) => {
    e.preventDefault();
    const note = evidence.trim();
    if (state === 'complete' && !note) {
      setErr('An evidence note is required before marking a compliance task complete.');
      return;
    }
    setErr(null);
    const payload: Parameters<typeof updateComplianceTask>[2] = {
      assignee_name: assignee.trim() || null,
      due_date: due || null,
      priority,
      status: TASK_STATE[state].api,
    };
    if (state === 'complete') payload.evidence_note = note;
    if (task.blocked && state !== 'blocked' && task.description && /^\[Blocked\]\s*/i.test(task.description)) {
      payload.description = task.description.replace(/^\[Blocked\]\s*/i, '');
    }
    mut.mutate(payload);
  };
  return (
    <form className="c-pop2" role="dialog" aria-label="Edit task" onSubmit={save} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <h3>Edit task</h3>
      <p className="c-sub">{task.title}</p>
      <div className="c-frow">
        <label className="p-field">
          <span>Assignee</span>
          <input value={assignee} onChange={(e) => setAssignee(e.target.value)} autoFocus />
        </label>
        <label className="p-field">
          <span>Due date</span>
          <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        </label>
      </div>
      <label className="p-field">
        <span>Priority</span>
        <select value={priority} onChange={(e) => setPriority(e.target.value as TaskPriority)}>
          {(['critical', 'high', 'medium', 'low'] as TaskPriority[]).map((p) => (
            <option key={p} value={p}>
              {SEV[p].label}
            </option>
          ))}
        </select>
      </label>
      <div className="p-field">
        <span id={`c-st-${task.id}`}>Status</span>
        <div className="c-seg" role="group" aria-labelledby={`c-st-${task.id}`}>
          {(Object.keys(TASK_STATE) as TaskState[]).map((s) => (
            <button key={s} type="button" className="p-chip" aria-pressed={state === s} onClick={() => setState(s)}>
              {TASK_STATE[s].label}
            </button>
          ))}
        </div>
      </div>
      {state === 'complete' && (
        <label className="p-field">
          <span>Completion evidence note (required)</span>
          <textarea rows={3} value={evidence} onChange={(e) => setEvidence(e.target.value)} aria-invalid={Boolean(err)} />
          {err ? <small className="err">{err}</small> : <small>Saved with the task and shown as Evidence once it is complete.</small>}
        </label>
      )}
      <div className="p-acts end">
        <button type="button" className="p-btn" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="p-btn pri" disabled={mut.isPending}>
          {state === 'complete' ? 'Confirm complete' : 'Save task'}
        </button>
      </div>
    </form>
  );
}

function NewTask({ ws, draft, regulations, onClose }: { ws: string; draft: TaskDraft; regulations: NormRegulation[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [d, setD] = useState<TaskDraft>(draft);
  const set = <K extends keyof TaskDraft>(k: K, v: TaskDraft[K]) => setD((x) => ({ ...x, [k]: v }));
  const mut = useMutation({
    mutationFn: (payload: Parameters<typeof createComplianceTask>[1]) => createComplianceTask(ws, payload),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [ws, 'compliance'] });
      toast({ text: 'Compliance task created.' });
      onClose();
    },
    onError: (e) => toast({ text: errorText(e) }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!d.title.trim()) {
      toast({ text: 'Task title is required.' });
      return;
    }
    mut.mutate({
      title: d.title.trim(),
      regulation_id: d.regulationId || null,
      assignee_name: d.assignee.trim() || null,
      priority: d.priority,
      status: 'not_started',
      due_date: d.due || null,
      description: d.description.trim() || null,
    });
  };
  return (
    <Layer wide labelledBy="c-newtask-h" describedBy="c-newtask-p" onClose={onClose}>
      <form onSubmit={submit}>
        <h2 id="c-newtask-h">New compliance task</h2>
        <p id="c-newtask-p">Assign the work that closes a gap. It goes in the audit trail.</p>
        <div className="p-fgrid">
          <label className="p-field full">
            <span>Task title</span>
            <input value={d.title} onChange={(e) => set('title', e.target.value)} required />
          </label>
          <label className="p-field">
            <span>Regulation</span>
            <select value={d.regulationId} onChange={(e) => set('regulationId', e.target.value)}>
              <option value="">General compliance</option>
              {regulations.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.code}
                </option>
              ))}
            </select>
          </label>
          <label className="p-field">
            <span>Assignee</span>
            <input value={d.assignee} onChange={(e) => set('assignee', e.target.value)} />
          </label>
          <label className="p-field">
            <span>Priority</span>
            <select value={d.priority} onChange={(e) => set('priority', e.target.value as TaskPriority)}>
              {(['critical', 'high', 'medium', 'low'] as TaskPriority[]).map((p) => (
                <option key={p} value={p}>
                  {SEV[p].label}
                </option>
              ))}
            </select>
          </label>
          <label className="p-field">
            <span>Due date</span>
            <input type="date" value={d.due} onChange={(e) => set('due', e.target.value)} />
          </label>
          <label className="p-field full">
            <span>Description</span>
            <textarea rows={3} value={d.description} onChange={(e) => set('description', e.target.value)} />
          </label>
        </div>
        <div className="p-dact">
          <button type="button" className="p-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="p-btn pri" disabled={mut.isPending}>
            {mut.isPending ? 'Creating…' : 'Create task'}
          </button>
        </div>
      </form>
    </Layer>
  );
}

// --- Documents ---

function Documents({
  ws,
  documents,
  docsQ,
  regulations,
  readOnly,
}: {
  ws: string;
  documents: ReturnType<typeof normalizeDoc>[];
  docsQ: Q;
  regulations: NormRegulation[];
  readOnly: boolean;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [form, setForm] = useState(false);
  const [ref, setRef] = useState('');
  const [title, setTitle] = useState('');
  const [docType, setDocType] = useState<string>('policy');
  const [effective, setEffective] = useState('');
  const [fileName, setFileName] = useState('');
  const [fileSize, setFileSize] = useState(0);
  const reset = () => {
    setForm(false);
    setRef('');
    setTitle('');
    setDocType('policy');
    setEffective('');
    setFileName('');
    setFileSize(0);
  };
  const mut = useMutation({
    mutationFn: (payload: Record<string, unknown>) =>
      uploadComplianceDoc(ws, payload as unknown as Parameters<typeof uploadComplianceDoc>[1]),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [ws, 'compliance'] });
      toast({ text: 'Document version saved.' });
      reset();
    },
    onError: (e) => toast({ text: errorText(e) }),
  });
  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    setFileName(f.name);
    setFileSize(f.size);
    if (!title.trim()) setTitle(f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || f.name);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !fileName.trim()) {
      toast({ text: 'Provide a document title and choose or enter a file name.' });
      return;
    }
    mut.mutate({
      regulation_ref: ref.trim(),
      title: title.trim(),
      doc_type: docType,
      file_name: fileName.trim(),
      file_size_bytes: fileSize,
      effective_date: effective || null,
    });
  };
  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return documents.filter((d) => {
      if (type && d.docType.toLowerCase() !== type) return false;
      if (!s) return true;
      return [d.title, d.regulationRef, d.fileName, d.uploadedByName].some((v) => v.toLowerCase().includes(s));
    });
  }, [documents, q, type]);

  return (
    <section className="c-sect">
      <div className="p-ph2">
        <div>
          <h2>Document versions</h2>
          <p>Records of names, types and versions. Files are not stored here.</p>
        </div>
        {!readOnly && !form && (
          <button type="button" className="p-btn pri" onClick={() => setForm(true)}>
            <Icon name="add" size={14} />
            Record version
          </button>
        )}
      </div>
      {form && !readOnly && (
        <form className="p-grp c-docf" onSubmit={submit} aria-labelledby="c-docf-h">
          <h3 id="c-docf-h">Record a document version</h3>
          <div className="p-fgrid">
            <label className="p-field">
              <span>Regulation reference</span>
              <input list="c-reg-codes" value={ref} onChange={(e) => setRef(e.target.value)} placeholder="EU-CBAM" />
              <datalist id="c-reg-codes">
                {regulations.map((r) => (
                  <option key={r.id} value={r.code} />
                ))}
              </datalist>
            </label>
            <label className="p-field">
              <span>Document title</span>
              <input value={title} onChange={(e) => setTitle(e.target.value)} required />
              <small>The same title makes a new version.</small>
            </label>
            <label className="p-field">
              <span>Document type</span>
              <select value={docType} onChange={(e) => setDocType(e.target.value)}>
                {DOC_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {docTypeLabel(t)}
                  </option>
                ))}
              </select>
            </label>
            <label className="p-field">
              <span>Effective date</span>
              <input type="date" value={effective} onChange={(e) => setEffective(e.target.value)} />
            </label>
            <div className="p-field full">
              <span>File</span>
              <div className="c-file">
                <label className="p-btn sm">
                  Choose a file
                  <input type="file" className="vh" onChange={onFile} />
                </label>
                <span className={fileName ? undefined : 'c-mut'}>
                  {fileName ? `${fileName} · ${fmtBytes(fileSize)}` : 'No file chosen'}
                </span>
              </div>
              <small>The file itself stays on your device. Only its name and size are recorded.</small>
            </div>
          </div>
          <div className="p-acts end">
            <button type="button" className="p-btn" onClick={reset}>
              Cancel
            </button>
            <button type="submit" className="p-btn pri" disabled={mut.isPending}>
              {mut.isPending ? 'Saving…' : 'Save version'}
            </button>
          </div>
        </form>
      )}
      <div className="p-filters">
        <label className="p-srch f">
          <Icon name="search" size={14} />
          <input
            type="search"
            aria-label="Search documents"
            placeholder="Search title, regulation, file name or uploader"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
        <select className="p-sel" aria-label="Filter by type" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">All types</option>
          {DOC_TYPES.map((t) => (
            <option key={t} value={t}>
              {docTypeLabel(t)}
            </option>
          ))}
        </select>
      </div>
      <div className="p-grp p-tblw">
        {docsQ.isPending ? (
          <SkeletonRows n={4} />
        ) : docsQ.isError ? (
          <ErrorState title="Could not load document records" error={docsQ.error} retry={() => void docsQ.refetch()} />
        ) : rows.length === 0 ? (
          <p className="p-empty">{documents.length ? 'No documents match these filters.' : 'No document records yet.'}</p>
        ) : (
          <table className="p-tbl">
            <thead>
              <tr>
                <th>Regulation</th>
                <th>Title</th>
                <th>Type</th>
                <th>Version</th>
                <th>File name</th>
                <th>Recorded by</th>
                <th>Date</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.id}>
                  <td>
                    <span className="p-code">{d.regulationRef}</span>
                  </td>
                  <td>
                    <b>{d.title}</b>
                  </td>
                  <td>
                    <span className="p-bd">{docTypeLabel(d.docType)}</span>
                  </td>
                  <td className="num">v{d.version}</td>
                  <td>
                    {d.fileName}
                    <small className="num">{fmtBytes(d.fileSizeBytes)}</small>
                  </td>
                  <td>{d.uploadedByName}</td>
                  <td className="num">{fmtShortDate(d.effectiveDate ?? d.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

// --- Audit trail ---

function Audit({
  logs,
  auditQ,
  action,
  setAction,
}: {
  logs: ReturnType<typeof normalizeAudit>[];
  auditQ: Q;
  action: string;
  setAction: (v: string) => void;
}) {
  const toast = useToast();
  const [q, setQ] = useState('');
  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return logs.filter((a) => {
      if (action) {
        const exact = a.action === action;
        const prefix = !action.includes('.') && a.action.startsWith(`${action}.`);
        if (!exact && !prefix) return false;
      }
      if (!s) return true;
      return [a.action, auditLabel(a.action), a.actorName, a.targetType, a.targetId ?? '', summarizeDetails(a.details, a.summary)].some((v) =>
        v.toLowerCase().includes(s),
      );
    });
  }, [logs, action, q]);
  const exportCsv = () => {
    downloadCsv(`compliance-audit-trail-${todayIso()}.csv`, [
      ['Timestamp', 'Actor', 'Email', 'Action', 'Target Type', 'Target ID', 'Details'],
      ...rows.map((a) => [
        a.createdAt,
        a.actorName,
        a.actorEmail ?? '',
        a.action,
        a.targetType,
        a.targetId ?? '',
        summarizeDetails(a.details, a.summary),
      ]),
    ]);
    toast({ text: 'Audit trail CSV exported.' });
  };
  return (
    <section className="c-sect">
      <div className="p-ph2">
        <div>
          <h2>Audit trail</h2>
          <p>Every change is recorded and can not be edited or removed.</p>
        </div>
        <button type="button" className="p-btn" onClick={exportCsv} disabled={!rows.length}>
          <Icon name="export" size={14} />
          Export CSV
        </button>
      </div>
      <div className="p-filters">
        <select className="p-sel" aria-label="Filter by event" value={action} onChange={(e) => setAction(e.target.value)}>
          {AUDIT_ACTION_FILTERS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>
        <label className="p-srch f">
          <Icon name="search" size={14} />
          <input
            type="search"
            aria-label="Search the audit trail"
            placeholder="Search actor, target or details"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
      </div>
      <div className="p-grp p-tblw">
        {auditQ.isPending ? (
          <SkeletonRows n={5} />
        ) : auditQ.isError ? (
          <ErrorState title="Could not load audit history" error={auditQ.error} retry={() => void auditQ.refetch()} />
        ) : rows.length === 0 ? (
          <p className="p-empty">No audit events match your filter.</p>
        ) : (
          <table className="p-tbl">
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
              {rows.map((a) => (
                <tr key={a.id}>
                  <td className="num">{fmtUtcTimestamp(a.createdAt)}</td>
                  <td>
                    <b>{a.actorName}</b>
                    {a.actorEmail && a.actorEmail !== a.actorName ? <small>{a.actorEmail}</small> : null}
                  </td>
                  <td>
                    <span className="p-bd" title={a.action}>
                      {auditLabel(a.action)}
                    </span>
                  </td>
                  <td>
                    {a.targetType}
                    {a.targetId ? <small className="p-mono">{a.targetId}</small> : null}
                  </td>
                  <td className="c-det">{summarizeDetails(a.details, a.summary)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
