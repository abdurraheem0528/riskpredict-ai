// Compliance & Governance Dashboard: compliance index, gap analysis, regulatory library,
// compliance tasks with evidence verification, versioned document vault, and immutable audit trail.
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
} from '../api/portal';
import { useRisks, type Risk } from '../api/queries';
import { errorText } from '../api/errors';
import { canManageCompliance, isReadOnlyRole, useSession } from '../app/Session';
import { useToast } from '../app/Toast';
import { useLocation } from '../lib/router';
import { askedTask, dropTask } from './asked';
import { ago, fmtInt, fmtUtcTimestamp } from '../lib/format';
import { Icon } from '../ui/Icon';
import { ErrorState, ScorePill, SkeletonRows } from '../ui/parts';
import {
  TABS,
  SEVERITY_RANK,
  STATUS_LABELS,
  SEVERITY_LABELS,
  PRIORITY_LABELS,
  DOC_TYPES,
  AUDIT_ACTION_FILTERS,
  normalizeRegulation,
  normalizeTask,
  normalizeDoc,
  normalizeAudit,
  bandLabel,
  normalizeSummary,
  todayIso,
  isTaskOverdue,
  fmtBytes,
  fmtShortDate,
  statusBadgeClass,
  severityBadgeClass,
  priorityBadgeClass,
  downloadCsv,
  explainGap,
  summarizeDetails,
  type ComplianceTab,
  type RegStatus,
  type GapSeverity,
  type TaskPriority,
  type NormRegulation,
  type NormTask,
} from './compliance-model';
import { ComplianceRM } from './rm/ComplianceRM';
import './compliance.css';

// --- Component ---

// Risk manager mode renders the rebuilt page (rm/ComplianceRM). The Executive view
// (?view=executive) keeps the classic page below, unchanged.
export function Compliance() {
  const executive = useLocation().query.get('view') === 'executive';
  return executive ? <ComplianceClassic /> : <ComplianceRM />;
}

function ComplianceClassic() {
  const executive = useLocation().query.get('view') === 'executive';
  const { workspace, role, portalRole } = useSession();
  const ws = workspace.id;
  const qc = useQueryClient();
  const toast = useToast();

  const canManage = canManageCompliance(role, portalRole);
  const readOnly = isReadOnlyRole(role, portalRole) || !canManage;

  const [tab, setTab] = useState<ComplianceTab>('overview');
  const [expandedGaps, setExpandedGaps] = useState<Record<string, boolean>>({});

  // Regulatory Library filters & forms
  const [regSearch, setRegSearch] = useState('');
  const [regStatusFilter, setRegStatusFilter] = useState<string>('');
  const [regJurFilter, setRegJurFilter] = useState<string>('');
  const [showAddReg, setShowAddReg] = useState(false);
  const [linkingRegId, setLinkingRegId] = useState<string | null>(null);
  const [draftLinkedRisks, setDraftLinkedRisks] = useState<string[]>([]);

  const [regCode, setRegCode] = useState('');
  const [regTitle, setRegTitle] = useState('');
  const [regJur, setRegJur] = useState('European Union');
  const [regCat, setRegCat] = useState('trade');
  const [regStatus, setRegStatus] = useState<RegStatus>('review');
  const [regSeverity, setRegSeverity] = useState<GapSeverity>('medium');
  const [regEffective, setRegEffective] = useState('');
  const [regNotes, setRegNotes] = useState('');

  // Tasks filters & forms
  const [taskFilter, setTaskFilter] = useState<'all' | 'open' | 'in_progress' | 'blocked' | 'complete' | 'overdue'>('all');
  const [showAddTask, setShowAddTask] = useState(false);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskRegId, setTaskRegId] = useState('');
  const [taskAssignee, setTaskAssignee] = useState('');
  const [taskPriority, setTaskPriority] = useState<TaskPriority>('medium');
  const [taskDue, setTaskDue] = useState('');
  const [taskDesc, setTaskDesc] = useState('');
  // ?new=task&title=… (the Agent): the form, filled in. Nothing is saved until "Create Task" is pressed.
  const address = useLocation().query.toString();
  useEffect(() => {
    const task = askedTask(new URLSearchParams(address));
    if (!task || readOnly) return;
    setTab('tasks');
    setShowAddTask(true);
    setTaskTitle(task.title);
    setTaskAssignee(task.assignee);
    setTaskPriority(task.priority);
    setTaskDue(task.due);
    setTaskDesc(task.description);
  }, [address, readOnly]);
  const [completingTaskId, setCompletingTaskId] = useState<string | null>(null);
  const [evidenceInput, setEvidenceInput] = useState('');
  const [evidenceError, setEvidenceError] = useState<string | null>(null);

  // Documents filters & forms
  const [docSearch, setDocSearch] = useState('');
  const [docTypeFilter, setDocTypeFilter] = useState('');
  const [showUploadDoc, setShowUploadDoc] = useState(false);
  const [docRegRef, setDocRegRef] = useState('');
  const [docTitle, setDocTitle] = useState('');
  const [docType, setDocType] = useState<string>('policy');
  const [docEffective, setDocEffective] = useState('');
  const [docFileName, setDocFileName] = useState('');
  const [docFileSize, setDocFileSize] = useState<number>(0);

  // Audit Trail filters
  const [auditActionFilter, setAuditActionFilter] = useState('');
  const [auditSearch, setAuditSearch] = useState('');

  // --- Queries ---
  const summaryQ = useQuery({
    queryKey: [ws, 'compliance', 'summary'],
    queryFn: () => fetchComplianceSummary(ws),
  });

  const regsQ = useQuery({
    queryKey: [ws, 'compliance', 'regulations'],
    queryFn: () => fetchRegulations(ws),
  });

  const tasksQ = useQuery({
    queryKey: [ws, 'compliance', 'tasks'],
    queryFn: () => fetchComplianceTasks(ws),
  });

  const docsQ = useQuery({
    queryKey: [ws, 'compliance', 'documents'],
    queryFn: () => fetchComplianceDocs(ws),
  });

  const auditQ = useQuery({
    queryKey: [ws, 'compliance', 'audit', auditActionFilter],
    queryFn: () =>
      fetchComplianceAuditLogs(
        ws,
        {
          limit: 150,
          ...(auditActionFilter ? { action: auditActionFilter } : {}),
        } as Parameters<typeof fetchComplianceAuditLogs>[1],
      ),
  });

  const risksQ = useRisks(ws, { category: null, sort: '-score', limit: 50, entityId: null, group: 'story' });

  // --- Normalized Data ---
  const regulations = useMemo(() => (regsQ.data?.items ?? []).map(normalizeRegulation), [regsQ.data]);
  const tasks = useMemo(() => (tasksQ.data?.items ?? []).map(normalizeTask), [tasksQ.data]);
  const documents = useMemo(() => (docsQ.data?.items ?? []).map(normalizeDoc), [docsQ.data]);
  const auditLogs = useMemo(() => (auditQ.data?.items ?? []).map(normalizeAudit), [auditQ.data]);
  const workspaceRisks = useMemo(() => risksQ.data?.pages.flatMap((p) => p.items) ?? [], [risksQ.data]);

  const riskById = useMemo(() => new Map(workspaceRisks.map((r) => [r.id, r])), [workspaceRisks]);
  const regById = useMemo(() => new Map(regulations.map((r) => [r.id, r])), [regulations]);

  const summary = useMemo(
    () => normalizeSummary(summaryQ.data, regulations, tasks, documents.length),
    [summaryQ.data, regulations, tasks, documents.length],
  );

  const compliantCount = useMemo(
    () => regulations.filter((r) => r.status === 'compliant').length,
    [regulations],
  );

  // Ranked gaps for Overview & Gaps tab
  const flaggedGaps = useMemo(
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

  // Jurisdictions for library filter
  const jurisdictions = useMemo(() => {
    const set = new Set<string>();
    for (const r of regulations) if (r.jurisdiction) set.add(r.jurisdiction);
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [regulations]);

  const filteredRegulations = useMemo(() => {
    const q = regSearch.trim().toLowerCase();
    return regulations.filter((r) => {
      if (regStatusFilter && r.status !== regStatusFilter) return false;
      if (regJurFilter && r.jurisdiction.toLowerCase() !== regJurFilter.toLowerCase()) return false;
      if (!q) return true;
      return (
        r.code.toLowerCase().includes(q) ||
        r.title.toLowerCase().includes(q) ||
        r.jurisdiction.toLowerCase().includes(q) ||
        r.category.toLowerCase().includes(q) ||
        (r.notes ?? '').toLowerCase().includes(q)
      );
    });
  }, [regulations, regSearch, regStatusFilter, regJurFilter]);

  const filteredTasks = useMemo(() => {
    return tasks.filter((t) => {
      if (taskFilter === 'all') return true;
      if (taskFilter === 'overdue') return isTaskOverdue(t);
      if (t.blocked) return taskFilter === 'blocked';
      return t.status === taskFilter;
    });
  }, [tasks, taskFilter]);

  const filteredDocs = useMemo(() => {
    const q = docSearch.trim().toLowerCase();
    return documents.filter((d) => {
      if (docTypeFilter && d.docType.toLowerCase() !== docTypeFilter.toLowerCase()) return false;
      if (!q) return true;
      return (
        d.title.toLowerCase().includes(q) ||
        d.regulationRef.toLowerCase().includes(q) ||
        d.fileName.toLowerCase().includes(q) ||
        d.uploadedByName.toLowerCase().includes(q)
      );
    });
  }, [documents, docSearch, docTypeFilter]);

  const filteredAudit = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    return auditLogs.filter((entry) => {
      if (auditActionFilter) {
        const matchExact = entry.action === auditActionFilter;
        const matchPrefix = !auditActionFilter.includes('.') && entry.action.startsWith(`${auditActionFilter}.`);
        if (!matchExact && !matchPrefix) return false;
      }
      if (!q) return true;
      return (
        entry.action.toLowerCase().includes(q) ||
        entry.actorName.toLowerCase().includes(q) ||
        entry.targetType.toLowerCase().includes(q) ||
        (entry.targetId ?? '').toLowerCase().includes(q) ||
        summarizeDetails(entry.details, entry.summary).toLowerCase().includes(q)
      );
    });
  }, [auditLogs, auditActionFilter, auditSearch]);

  // --- Mutations ---
  const invalidateCompliance = () => {
    void qc.invalidateQueries({ queryKey: [ws, 'compliance'] });
  };

  const createRegMut = useMutation({
    mutationFn: (payload: Record<string, unknown>) =>
      createRegulation(ws, payload as unknown as Parameters<typeof createRegulation>[1]),
    onSuccess: () => {
      invalidateCompliance();
      setShowAddReg(false);
      setRegCode('');
      setRegTitle('');
      setRegEffective('');
      setRegNotes('');
      toast({ text: 'Regulation added to library.' });
    },
    onError: (err) => toast({ text: errorText(err) }),
  });

  const updateRegMut = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: Record<string, unknown> }) =>
      updateRegulation(ws, id, payload as unknown as Parameters<typeof updateRegulation>[2]),
    onSuccess: () => {
      invalidateCompliance();
      setLinkingRegId(null);
      toast({ text: 'Regulation updated.' });
    },
    onError: (err) => toast({ text: errorText(err) }),
  });

  const createTaskMut = useMutation({
    mutationFn: (payload: Parameters<typeof createComplianceTask>[1]) => createComplianceTask(ws, payload),
    onSuccess: () => {
      invalidateCompliance();
      setShowAddTask(false);
      dropTask();
      setTaskFilter('all');
      setTaskTitle('');
      setTaskRegId('');
      setTaskAssignee('');
      setTaskPriority('medium');
      setTaskDue('');
      setTaskDesc('');
      toast({ text: 'Compliance task created.' });
    },
    onError: (err) => toast({ text: errorText(err) }),
  });

  const updateTaskMut = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: Parameters<typeof updateComplianceTask>[2] }) => updateComplianceTask(ws, id, payload),
    onSuccess: () => {
      invalidateCompliance();
      setCompletingTaskId(null);
      setEvidenceInput('');
      setEvidenceError(null);
      toast({ text: 'Compliance task updated.' });
    },
    onError: (err) => toast({ text: errorText(err) }),
  });

  const uploadDocMut = useMutation({
    mutationFn: (payload: Record<string, unknown>) =>
      uploadComplianceDoc(ws, payload as unknown as Parameters<typeof uploadComplianceDoc>[1]),
    onSuccess: () => {
      invalidateCompliance();
      setShowUploadDoc(false);
      setDocRegRef('');
      setDocTitle('');
      setDocType('policy');
      setDocEffective('');
      setDocFileName('');
      setDocFileSize(0);
      toast({ text: 'Document version saved.' });
    },
    onError: (err) => toast({ text: errorText(err) }),
  });

  // --- Handlers ---
  const handleCreateReg = (e: FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    const code = regCode.trim();
    const title = regTitle.trim();
    if (!code || !title) {
      toast({ text: 'Enter both a regulation code and title.' });
      return;
    }
    createRegMut.mutate({
      code,
      title,
      name: title,
      jurisdiction: regJur.trim() || 'Global',
      category: regCat.trim() || 'trade',
      status: regStatus,
      gap_severity: regStatus === 'compliant' ? 'none' : regSeverity,
      effective_date: regEffective || null,
      notes: regNotes.trim() || null,
      linked_risk_ids: [],
    });
  };

  const handleRegStatusChange = (reg: NormRegulation, nextStatus: RegStatus) => {
    if (readOnly) return;
    const nextSeverity: GapSeverity =
      nextStatus === 'compliant'
        ? 'none'
        : reg.gapSeverity === 'none'
          ? nextStatus === 'non_compliant'
            ? 'critical'
            : nextStatus === 'at_risk'
              ? 'high'
              : 'medium'
          : reg.gapSeverity;
    updateRegMut.mutate({
      id: reg.id,
      payload: { status: nextStatus, gap_severity: nextSeverity },
    });
  };

  const openRiskLinker = (reg: NormRegulation) => {
    if (readOnly) return;
    setLinkingRegId(reg.id);
    setDraftLinkedRisks(reg.linkedRiskIds);
  };

  const toggleDraftRisk = (riskId: string) => {
    setDraftLinkedRisks((prev) => (prev.includes(riskId) ? prev.filter((id) => id !== riskId) : [...prev, riskId]));
  };

  const saveLinkedRisks = () => {
    if (readOnly || !linkingRegId) return;
    updateRegMut.mutate({
      id: linkingRegId,
      payload: { linked_risk_ids: draftLinkedRisks },
    });
  };

  const startTaskFromGap = (reg: NormRegulation) => {
    if (readOnly) return;
    setTaskRegId(reg.id);
    setTaskTitle(`Remediate ${reg.code}: ${reg.title}`);
    setTaskPriority(reg.gapSeverity === 'critical' ? 'critical' : reg.gapSeverity === 'high' ? 'high' : 'medium');
    setTaskDesc(reg.notes ?? `Address ${STATUS_LABELS[reg.status].toLowerCase()} compliance gap for ${reg.code}.`);
    setShowAddTask(true);
    setTab('tasks');
  };

  const handleCreateTask = (e: FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    const title = taskTitle.trim();
    if (!title) {
      toast({ text: 'Task title is required.' });
      return;
    }
    createTaskMut.mutate({
      title,
      regulation_id: taskRegId || null,
      assignee_name: taskAssignee.trim() || null,
      priority: taskPriority,
      status: 'not_started',
      due_date: taskDue || null,
      description: taskDesc.trim() || null,
    });
  };

  const handleMarkTaskInProgress = (task: NormTask) => {
    if (readOnly) return;
    const cleanedDesc = task.description ? task.description.replace(/^\[Blocked\]\s*/i, '') : null;
    updateTaskMut.mutate({
      id: task.id,
      payload: { status: 'in_progress', description: cleanedDesc },
    });
  };

  const handleMarkTaskBlocked = (task: NormTask) => {
    if (readOnly) return;
    updateTaskMut.mutate({
      id: task.id,
      payload: { status: 'blocked' },
    });
  };

  const handleConfirmCompleteTask = (task: NormTask) => {
    if (readOnly) return;
    const note = evidenceInput.trim();
    if (!note) {
      setEvidenceError('An evidence note is required before marking a compliance task complete.');
      return;
    }
    setEvidenceError(null);
    updateTaskMut.mutate({
      id: task.id,
      payload: { status: 'complete', evidence_note: note },
    });
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setDocFileName(file.name);
    setDocFileSize(file.size);
    if (!docTitle.trim()) {
      const stripped = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
      setDocTitle(stripped || file.name);
    }
  };

  const handleUploadDoc = (e: FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    const title = docTitle.trim();
    const fileName = docFileName.trim();
    if (!title || !fileName) {
      toast({ text: 'Provide a document title and choose or enter a file name.' });
      return;
    }
    uploadDocMut.mutate({
      regulation_ref: docRegRef.trim(),
      title,
      doc_type: docType,
      file_name: fileName,
      file_size_bytes: docFileSize,
      effective_date: docEffective || null,
    });
  };

  const hasIndex = summary.regulationsCount > 0 && Number.isFinite(summaryQ.data?.compliance_index);
  const reportReady = [summaryQ, regsQ, tasksQ, docsQ, auditQ].every(q => q.isSuccess && !q.isFetching);
  const handleExportFullReport = () => {
    if (!reportReady) return;
    const rows: (readonly unknown[])[] = [
      ['Section', 'Code / Ref', 'Title / Action', 'Jurisdiction / Actor', 'Status / Priority', 'Severity / Version', 'Date', 'Details'],
      [
        'Summary',
        'INDEX',
        hasIndex ? `Compliance Index ${summary.complianceIndex}% (${bandLabel(summary.band)})` : 'Compliance Index: Not assessed',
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
        STATUS_LABELS[r.status],
        SEVERITY_LABELS[r.gapSeverity],
        r.effectiveDate ?? '',
        `${r.category}; ${r.linkedRiskIds.length} linked risks${r.notes ? `; ${r.notes}` : ''}`,
      ]),
      ...tasks.map((t) => [
        'Task',
        t.regulationId ? (regById.get(t.regulationId)?.code ?? t.regulationId) : 'General',
        t.title,
        t.assigneeName ?? 'Unassigned',
        t.blocked ? 'Blocked' : t.status,
        PRIORITY_LABELS[t.priority],
        t.dueDate ?? '',
        t.evidenceNote ?? t.description ?? '',
      ]),
      ...documents.map((d) => [
        'Document',
        d.regulationRef,
        d.title,
        d.uploadedByName,
        d.docType,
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

  const handleExportAuditCsv = () => {
    const rows: (readonly unknown[])[] = [
      ['Timestamp', 'Actor', 'Email', 'Action', 'Target Type', 'Target ID', 'Details'],
      ...filteredAudit.map((a) => [
        a.createdAt,
        a.actorName,
        a.actorEmail ?? '',
        a.action,
        a.targetType,
        a.targetId ?? '',
        summarizeDetails(a.details, a.summary),
      ]),
    ];
    downloadCsv(`compliance-audit-trail-${todayIso()}.csv`, rows);
    toast({ text: 'Audit trail CSV exported.' });
  };

  // Ring geometry for Compliance Index (r = 29, circumference ≈ 182.21)
  const ringR = 29;
  const ringC = 2 * Math.PI * ringR;
  const ringOffset = ringC * (1 - summary.complianceIndex / 100);

  const loadError = summaryQ.error ?? regsQ.error;
  if (summaryQ.isError && regsQ.isError) {
    return (
      <div className="cpage" role="main" aria-label="Compliance & Governance">
        <div className="cwrap">
          <ErrorState
            error={loadError}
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

  return (
    <div className="cpage" role="main" aria-label="Compliance & Governance">
      <div className="cwrap">
        {/* Header */}
        <header className="chead">
          <div className="chead-text">
            <span className="chead-eyebrow">
              <span>Compliance &amp; Governance</span>
              <span>·</span>
              <span>{workspace.name}</span>
              {readOnly && <span className="cbadge ro">Read-Only View</span>}
            </span>
            <h1>{executive ? 'Compliance' : 'Compliance overview'}</h1>
            <p className="chead-sub">
              Review obligations, assign tasks and record evidence.
            </p>
          </div>
          <div className="chead-actions">
            <button type="button" className="cbtn" onClick={handleExportFullReport} disabled={!reportReady}
              title={reportReady ? undefined : 'Wait for all report sections to load'}>
              <Icon name="export" size={14} />
              Export Audit Report (CSV)
            </button>
            <button type="button" className="cbtn pri" onClick={() => window.print()}>
              <Icon name="spreadsheet" size={14} />
              Print / PDF
            </button>
          </div>
        </header>

        {/* Top Summary Strip */}
        {summaryQ.isError ? (
          <ErrorState title="Could not load the compliance summary" error={summaryQ.error} retry={() => void summaryQ.refetch()} />
        ) : summaryQ.isPending ? <SkeletonRows n={1} h={92} /> : (
        <section className="csummary" aria-label="Compliance summary">
          {!hasIndex ? (
            <div className="cindex">
              <div className="cindex-meta">
                <span className="cindex-label">Compliance Index</span>
                <strong>Not assessed</strong>
                <span className="cindex-sub">{summary.regulationsCount ? 'Score unavailable' : 'No regulations tracked'}</span>
              </div>
            </div>
          ) : (
          <div className={`cindex band-${summary.band}`}>
            <div className="cring" aria-label={`Compliance Index ${summary.complianceIndex}%`}>
              <svg viewBox="0 0 72 72" aria-hidden="true">
                <circle className="cring-track" cx="36" cy="36" r={ringR} />
                <circle
                  className="cring-arc"
                  cx="36"
                  cy="36"
                  r={ringR}
                  strokeDasharray={ringC.toFixed(2)}
                  strokeDashoffset={ringOffset.toFixed(2)}
                />
              </svg>
              <span className="cring-num">{summary.complianceIndex}%</span>
            </div>
            <div className="cindex-meta">
              <span className="cindex-label">Compliance Index</span>
              <span className="cindex-band">{bandLabel(summary.band)}</span>
              <span className="cindex-sub">
                {summary.band === 'green'
                  ? '≥ 85% target met'
                  : summary.band === 'amber'
                    ? '70–84% moderate gap'
                    : '< 70% immediate remediation'}
              </span>
            </div>
          </div>

          )}
          <div className="ckpi">
            <span className="ckpi-label">Active Regulations</span>
            <span className="ckpi-val">{fmtInt(summary.regulationsCount)}</span>
            <span className="ckpi-sub">
              <span className="cbadge ok">{regsQ.isSuccess ? `${fmtInt(compliantCount)} compliant` : 'Details unavailable'}</span>
            </span>
          </div>

          <div className="ckpi">
            <span className="ckpi-label">Open Gaps</span>
            <span className="ckpi-val">{fmtInt(summary.openGaps)}</span>
            <span className="ckpi-sub">
              {summary.criticalGaps > 0 ? (
                <span className="cbadge crit">{fmtInt(summary.criticalGaps)} critical</span>
              ) : (
                <span>{summary.regulationsCount ? 'No critical gaps' : 'Not assessed yet'}</span>
              )}
            </span>
          </div>

          <div className="ckpi">
            <span className="ckpi-label">Open / Overdue Tasks</span>
            <span className="ckpi-val">{fmtInt(summary.openTasks)}</span>
            <span className="ckpi-sub">
              {summary.overdueTasks > 0 ? (
                <span className="cbadge crit">{fmtInt(summary.overdueTasks)} overdue</span>
              ) : (
                <span>{summary.openTasks ? 'None overdue' : 'No open tasks'}</span>
              )}
            </span>
          </div>

          <div className="ckpi">
            <span className="ckpi-label">Versioned Documents</span>
            <span className="ckpi-val">{fmtInt(summary.documentsCount)}</span>
            <span className="ckpi-sub">
              <span>File names and versions</span>
            </span>
          </div>
        </section>
        )}

        {/* Tabbed Navigation */}
        <nav className="ctabs" role="tablist" aria-label="Compliance sections">
          {TABS.map((t) => {
            const count =
              t.id === 'overview'
                ? flaggedGaps.length
                : t.id === 'library'
                  ? regulations.length
                  : t.id === 'tasks'
                    ? summary.openTasks
                    : t.id === 'documents'
                      ? documents.length
                      : auditLogs.length;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                className={`ctab${tab === t.id ? ' on' : ''}`}
                onClick={() => setTab(t.id)}
              >
                <Icon name={t.icon} size={15} />
                <span>{t.label}</span>
                <span className="ctab-count">{fmtInt(count)}</span>
              </button>
            );
          })}
        </nav>

        {/* TAB 1: Overview & Gaps */}
        {tab === 'overview' && (
          <div className="cgrid-main" role="tabpanel" aria-label="Overview and Gaps">
            <section className="ccard">
              <div className="ccard-head">
                <h2>Open compliance gaps</h2>
                <span className="cbadge neutral">Ranked by severity</span>
              </div>
              {regsQ.isError ? (
                <ErrorState title="Could not load regulations" error={regsQ.error} retry={() => void regsQ.refetch()} />
              ) : regsQ.isPending ? (
                <SkeletonRows n={4} h={56} />
              ) : flaggedGaps.length === 0 ? (
                <p className="cempty">
                  {regulations.length ? 'No open gaps in the regulations reviewed.' : readOnly ? 'This workspace has no regulations yet.' : 'Open the Regulatory Library to add your first regulation.'}
                </p>
              ) : (
                <div className="cgaps">
                  {flaggedGaps.map((reg) => {
                    const isOpen = !!expandedGaps[reg.id];
                    const linkedRisks = reg.linkedRiskIds
                      .map((id) => riskById.get(id))
                      .filter((r): r is Risk => Boolean(r));
                    const info = explainGap(reg, linkedRisks);
                    return (
                      <article key={reg.id} className="cgap">
                        <div className="cgap-top">
                          <div className="cgap-title">
                            <div className="cgap-meta">
                              <span className="ccode">{reg.code}</span>
                              <span className={severityBadgeClass(reg.gapSeverity)}>
                                {SEVERITY_LABELS[reg.gapSeverity]}
                              </span>
                              <span className={statusBadgeClass(reg.status)}>{STATUS_LABELS[reg.status]}</span>
                            </div>
                            <strong>{reg.title}</strong>
                            <div className="cgap-meta">
                              <span>{reg.jurisdiction}</span>
                              <span>·</span>
                              <span>{reg.category}</span>
                              <span>·</span>
                              <span>{fmtInt(reg.linkedRiskIds.length)} linked risks</span>
                              {reg.effectiveDate && (
                                <>
                                  <span>·</span>
                                  <span>Effective {fmtShortDate(reg.effectiveDate)}</span>
                                </>
                              )}
                            </div>
                          </div>
                          <div className="cgap-actions">
                            <button
                              type="button"
                              className="cbtn sm"
                              aria-expanded={isOpen}
                              onClick={() =>
                                setExpandedGaps((prev) => ({ ...prev, [reg.id]: !prev[reg.id] }))
                              }
                            >
                              <Icon name="info" size={13} />
                              {isOpen ? 'Hide rationale' : 'Explain'}
                            </button>
                            {!readOnly && (
                              <button
                                type="button"
                                className="cbtn sm pri"
                                onClick={() => startTaskFromGap(reg)}
                              >
                                <Icon name="add" size={13} />
                                Create Task
                              </button>
                            )}
                          </div>
                        </div>
                        {isOpen && (
                          <div className="cgap-explain">
                            <p>
                              <b>Assessment:</b> {info.headline}
                            </p>
                            <p>
                              <b>Rationale:</b> {info.rationale}
                            </p>
                            <p>
                              <b>Recommended step:</b> {info.action}
                            </p>
                            {linkedRisks.length > 0 && (
                              <div className="cgap-meta">
                                <b>Linked workspace risks:</b>
                                {linkedRisks.map((lr) => (
                                  <span key={lr.id} className="cbadge neutral">
                                    {lr.entity.name} ({Math.round(lr.score)})
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="ccard">
              <div className="ccard-head">
                <h3>Recent Regulatory Updates</h3>
                <button type="button" className="cbtn sm" onClick={() => setTab('library')}>
                  Open Library
                </button>
              </div>
              {summaryQ.isError ? <p className="cempty">Updates unavailable.</p> : summaryQ.isPending ? (
                <SkeletonRows n={4} h={40} />
              ) : summary.recentUpdates.length === 0 ? (
                <p className="cempty">No regulatory updates recorded yet.</p>
              ) : (
                <ul className="cupdates">
                  {summary.recentUpdates.map((u) => (
                    <li key={u.id} className="cupdate">
                      <div className="cupdate-row">
                        <span className="ccode">{u.code}</span>
                        <span className={statusBadgeClass(u.status)}>{STATUS_LABELS[u.status]}</span>
                      </div>
                      <span className="cupdate-title">{u.title}</span>
                      <span className="cupdate-meta">
                        {u.jurisdiction} · Updated {ago(u.updatedAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}

        {/* TAB 2: Regulatory Library */}
        {tab === 'library' && (
          <section className="ccard" role="tabpanel" aria-label="Regulatory Library">
            <div className="ccard-head">
              <h2>Regulatory Library</h2>
              {!readOnly && (
                <button
                  type="button"
                  className="cbtn pri"
                  onClick={() => setShowAddReg((v) => !v)}
                >
                  <Icon name={showAddReg ? 'close' : 'add'} size={14} />
                  {showAddReg ? 'Close Form' : 'Add Regulation'}
                </button>
              )}
            </div>

            {showAddReg && !readOnly && (
              <form className="cdrawer" onSubmit={handleCreateReg}>
                <div className="cdrawer-head">
                  <h3>Add Regulatory Obligation</h3>
                </div>
                <div className="cform-grid">
                  <div className="field">
                    <label htmlFor="c-reg-code">Regulation Code</label>
                    <input
                      id="c-reg-code"
                      className="inp"
                      placeholder="e.g. EU-CSDDD-2026"
                      value={regCode}
                      onChange={(e) => setRegCode(e.target.value)}
                      required
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="c-reg-title">Regulation Title</label>
                    <input
                      id="c-reg-title"
                      className="inp"
                      placeholder="Corporate Sustainability Due Diligence"
                      value={regTitle}
                      onChange={(e) => setRegTitle(e.target.value)}
                      required
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="c-reg-jur">Jurisdiction</label>
                    <input
                      id="c-reg-jur"
                      className="inp"
                      placeholder="European Union, US, Global..."
                      value={regJur}
                      onChange={(e) => setRegJur(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="c-reg-cat">Category</label>
                    <select
                      id="c-reg-cat"
                      className="sel"
                      value={regCat}
                      onChange={(e) => setRegCat(e.target.value)}
                    >
                      <option value="trade">Trade &amp; Customs</option>
                      <option value="sanctions">Sanctions &amp; Export Control</option>
                      <option value="esg">ESG &amp; Supply Chain</option>
                      <option value="cyber">Cybersecurity &amp; Privacy</option>
                      <option value="financial">Financial &amp; Reporting</option>
                      <option value="labour">Labour &amp; Safety</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="c-reg-status">Status</label>
                    <select
                      id="c-reg-status"
                      className="sel"
                      value={regStatus}
                      onChange={(e) => setRegStatus(e.target.value as RegStatus)}
                    >
                      <option value="compliant">Compliant</option>
                      <option value="review">Under Review</option>
                      <option value="at_risk">At Risk</option>
                      <option value="non_compliant">Non-Compliant</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="c-reg-sev">Gap Severity</label>
                    <select
                      id="c-reg-sev"
                      className="sel"
                      value={regStatus === 'compliant' ? 'none' : regSeverity}
                      disabled={regStatus === 'compliant'}
                      onChange={(e) => setRegSeverity(e.target.value as GapSeverity)}
                    >
                      <option value="none">None</option>
                      <option value="low">Low</option>
                      <option value="medium">Medium</option>
                      <option value="high">High</option>
                      <option value="critical">Critical</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="c-reg-eff">Effective Date</label>
                    <input
                      id="c-reg-eff"
                      type="date"
                      className="inp"
                      value={regEffective}
                      onChange={(e) => setRegEffective(e.target.value)}
                    />
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="c-reg-notes">Compliance Notes</label>
                  <textarea
                    id="c-reg-notes"
                    className="ctextarea"
                    placeholder="Key requirements, controls, or open findings..."
                    value={regNotes}
                    onChange={(e) => setRegNotes(e.target.value)}
                  />
                </div>
                <div className="cform-foot">
                  <button type="button" className="cbtn" onClick={() => setShowAddReg(false)}>
                    Cancel
                  </button>
                  <button type="submit" className="cbtn pri" disabled={createRegMut.isPending}>
                    {createRegMut.isPending ? 'Saving...' : 'Save Regulation'}
                  </button>
                </div>
              </form>
            )}

            {linkingRegId && !readOnly && (
              <div className="cdrawer" role="region" aria-label="Link regulation to workspace risks">
                <div className="cdrawer-head">
                  <h3>
                    Link Workspace Risks — {regById.get(linkingRegId)?.code ?? 'Regulation'}
                  </h3>
                  <button type="button" className="cbtn sm" onClick={() => setLinkingRegId(null)}>
                    Close
                  </button>
                </div>
                {risksQ.isError ? (
                <ErrorState title="Could not load workspace risks" error={risksQ.error} retry={() => void risksQ.refetch()} />
              ) : risksQ.isPending ? (
                  <SkeletonRows n={3} h={42} />
                ) : workspaceRisks.length === 0 ? (
                  <p className="cempty">No active workspace risks available to link yet.</p>
                ) : (
                  <div className="crisk-list">
                    {workspaceRisks.map((r) => {
                      const checked = draftLinkedRisks.includes(r.id);
                      return (
                        <label key={r.id} className={`crisk-opt${checked ? ' on' : ''}`}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleDraftRisk(r.id)}
                          />
                          <span className="crisk-opt-text">
                            <strong>{r.entity.name}</strong>
                            <span>{r.title}</span>
                          </span>
                          <ScorePill score={r.score} small />
                        </label>
                      );
                    })}
                  </div>
                )}
                <div className="cform-foot">
                  <span className="cbadge neutral">{fmtInt(draftLinkedRisks.length)} selected</span>
                  <button type="button" className="cbtn" onClick={() => setLinkingRegId(null)}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="cbtn pri"
                    disabled={updateRegMut.isPending}
                    onClick={saveLinkedRisks}
                  >
                    {updateRegMut.isPending ? 'Saving...' : 'Save Links'}
                  </button>
                </div>
              </div>
            )}

            <div className="cfilters">
              <input
                type="search"
                className="inp csearch"
                aria-label="Search regulations"
                placeholder="Search code, regulation, jurisdiction, or notes..."
                value={regSearch}
                onChange={(e) => setRegSearch(e.target.value)}
              />
              <select
                className="sel"
                aria-label="Filter by status"
                value={regStatusFilter}
                onChange={(e) => setRegStatusFilter(e.target.value)}
              >
                <option value="">All statuses</option>
                <option value="compliant">Compliant</option>
                <option value="review">Under Review</option>
                <option value="at_risk">At Risk</option>
                <option value="non_compliant">Non-Compliant</option>
              </select>
              <select
                className="sel"
                aria-label="Filter by jurisdiction"
                value={regJurFilter}
                onChange={(e) => setRegJurFilter(e.target.value)}
              >
                <option value="">All jurisdictions</option>
                {jurisdictions.map((j) => (
                  <option key={j} value={j}>
                    {j}
                  </option>
                ))}
              </select>
            </div>

            {regsQ.isError ? (
                <ErrorState title="Could not load regulations" error={regsQ.error} retry={() => void regsQ.refetch()} />
              ) : regsQ.isPending ? (
              <SkeletonRows n={5} h={44} />
            ) : filteredRegulations.length === 0 ? (
              <p className="cempty">{regulations.length ? 'No regulations match these filters.' : 'No regulations yet.'}</p>
            ) : (
              <div className="ctable-wrap">
                <table className="ctable">
                  <thead>
                    <tr>
                      <th>Code</th>
                      <th>Regulation</th>
                      <th>Jurisdiction</th>
                      <th>Status</th>
                      <th>Linked Risks</th>
                      <th>Effective Date</th>
                      {!readOnly && <th>Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRegulations.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <span className="ccode">{r.code}</span>
                        </td>
                        <td>
                          <div>
                            <strong>{r.title}</strong>
                            <div className="cupdate-meta">{r.category}</div>
                          </div>
                        </td>
                        <td>{r.jurisdiction}</td>
                        <td>
                          {readOnly ? (
                            <span className={statusBadgeClass(r.status)}>{STATUS_LABELS[r.status]}</span>
                          ) : (
                            <select
                              className="csel-inline"
                              aria-label={`Status for ${r.code}`}
                              value={r.status}
                              disabled={updateRegMut.isPending}
                              onChange={(e) => handleRegStatusChange(r, e.target.value as RegStatus)}
                            >
                              <option value="compliant">Compliant</option>
                              <option value="review">Under Review</option>
                              <option value="at_risk">At Risk</option>
                              <option value="non_compliant">Non-Compliant</option>
                            </select>
                          )}
                        </td>
                        <td>
                          <span className="cbadge neutral tnum">
                            {fmtInt(r.linkedRiskIds.length)} {r.linkedRiskIds.length === 1 ? 'risk' : 'risks'}
                          </span>
                        </td>
                        <td className="tnum">{fmtShortDate(r.effectiveDate)}</td>
                        {!readOnly && (
                          <td>
                            <div className="cactions">
                              <button
                                type="button"
                                className="cbtn sm"
                                onClick={() => openRiskLinker(r)}
                              >
                                <Icon name="webhook" size={12} />
                                Link Risk
                              </button>
                              <button
                                type="button"
                                className="cbtn sm"
                                onClick={() => startTaskFromGap(r)}
                              >
                                <Icon name="add" size={12} />
                                Task
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {/* TAB 3: Compliance Tasks */}
        {tab === 'tasks' && (
          <section className="ccard" role="tabpanel" aria-label="Compliance Tasks">
            <div className="ccard-head">
              <h2>Compliance Tasks</h2>
              {!readOnly && (
                <button
                  type="button"
                  className="cbtn pri"
                  onClick={() => { setShowAddTask((v) => !v); dropTask(); }}
                >
                  <Icon name={showAddTask ? 'close' : 'add'} size={14} />
                  {showAddTask ? 'Close Form' : 'New Task'}
                </button>
              )}
            </div>

            {showAddTask && !readOnly && (
              <form className="cdrawer" onSubmit={handleCreateTask}>
                <div className="cdrawer-head">
                  <h3>Create &amp; Assign Compliance Task</h3>
                </div>
                <div className="cform-grid">
                  <div className="field">
                    <label htmlFor="c-task-title">Task Title</label>
                    <input
                      id="c-task-title"
                      className="inp"
                      placeholder="Complete supplier due diligence questionnaire"
                      value={taskTitle}
                      onChange={(e) => setTaskTitle(e.target.value)}
                      required
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="c-task-reg">Regulation</label>
                    <select
                      id="c-task-reg"
                      className="sel"
                      value={taskRegId}
                      onChange={(e) => setTaskRegId(e.target.value)}
                    >
                      <option value="">General compliance</option>
                      {regulations.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.code} — {r.title}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="c-task-assignee">Assignee</label>
                    <input
                      id="c-task-assignee"
                      className="inp"
                      placeholder="Owner name or email"
                      value={taskAssignee}
                      onChange={(e) => setTaskAssignee(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="c-task-prio">Priority</label>
                    <select
                      id="c-task-prio"
                      className="sel"
                      value={taskPriority}
                      onChange={(e) => setTaskPriority(e.target.value as TaskPriority)}
                    >
                      <option value="low">Low</option>
                      <option value="medium">Medium</option>
                      <option value="high">High</option>
                      <option value="critical">Critical</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="c-task-due">Due Date</label>
                    <input
                      id="c-task-due"
                      type="date"
                      className="inp"
                      value={taskDue}
                      onChange={(e) => setTaskDue(e.target.value)}
                    />
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="c-task-desc">Description</label>
                  <textarea
                    id="c-task-desc"
                    className="ctextarea"
                    placeholder="Remediation steps, controls to verify, or audit deliverables..."
                    value={taskDesc}
                    onChange={(e) => setTaskDesc(e.target.value)}
                  />
                </div>
                <div className="cform-foot">
                  <button type="button" className="cbtn" onClick={() => { setShowAddTask(false); dropTask(); }}>
                    Cancel
                  </button>
                  <button type="submit" className="cbtn pri" disabled={createTaskMut.isPending}>
                    {createTaskMut.isPending ? 'Creating...' : 'Create Task'}
                  </button>
                </div>
              </form>
            )}

            <div className="cfilters">
              {(['all', 'open', 'in_progress', 'blocked', 'complete', 'overdue'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  className={`cbtn sm${taskFilter === f ? ' pri' : ''}`}
                  onClick={() => setTaskFilter(f)}
                >
                  {f === 'all'
                    ? 'All'
                    : f === 'in_progress'
                      ? 'In Progress'
                      : f === 'complete'
                        ? 'Complete'
                        : f === 'blocked' ? 'Blocked' : f === 'overdue' ? 'Overdue' : 'Open'}
                </button>
              ))}
            </div>

            {tasksQ.isError ? (
                <ErrorState title="Could not load compliance tasks" error={tasksQ.error} retry={() => void tasksQ.refetch()} />
              ) : tasksQ.isPending ? (
              <SkeletonRows n={4} h={52} />
            ) : filteredTasks.length === 0 ? (
              <p className="cempty">{tasks.length ? 'No tasks match this filter.' : 'No compliance tasks yet.'}</p>
            ) : (
              <div className="ctable-wrap">
                <table className="ctable">
                  <thead>
                    <tr>
                      <th>Task</th>
                      <th>Regulation</th>
                      <th>Assignee</th>
                      <th>Priority</th>
                      <th>Due Date</th>
                      <th>Status</th>
                      {!readOnly && <th>Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredTasks.map((t) => {
                      const overdue = isTaskOverdue(t);
                      const reg = t.regulationId ? regById.get(t.regulationId) : null;
                      const isCompleting = completingTaskId === t.id;
                      return (
                        <tr key={t.id}>
                          <td>
                            <div>
                              <strong>{t.title}</strong>
                              {t.description && <div className="cupdate-meta">{t.description}</div>}
                              {t.evidenceNote && (
                                <div className="cupdate-meta">
                                  <b>Evidence:</b> {t.evidenceNote}
                                </div>
                              )}
                              {isCompleting && !readOnly && (
                                <div className="cevidence-inline">
                                  <label htmlFor={`ev-${t.id}`} className="ckpi-label">
                                    Completion Evidence Note (required)
                                  </label>
                                  <textarea
                                    id={`ev-${t.id}`}
                                    className="ctextarea"
                                    placeholder="Describe verified evidence, filing reference, or audit sign-off..."
                                    value={evidenceInput}
                                    onChange={(e) => {
                                      setEvidenceInput(e.target.value);
                                      if (evidenceError) setEvidenceError(null);
                                    }}
                                  />
                                  {evidenceError && <span className="err">{evidenceError}</span>}
                                  <div className="cactions">
                                    <button
                                      type="button"
                                      className="cbtn sm pri"
                                      disabled={updateTaskMut.isPending || !evidenceInput.trim()}
                                      onClick={() => handleConfirmCompleteTask(t)}
                                    >
                                      Confirm Complete
                                    </button>
                                    <button
                                      type="button"
                                      className="cbtn sm"
                                      onClick={() => {
                                        setCompletingTaskId(null);
                                        setEvidenceInput('');
                                        setEvidenceError(null);
                                      }}
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          </td>
                          <td>
                            {reg ? <span className="ccode">{reg.code}</span> : <span className="cupdate-meta">General</span>}
                          </td>
                          <td>{t.assigneeName ?? 'Unassigned'}</td>
                          <td>
                            <span className={priorityBadgeClass(t.priority)}>
                              {PRIORITY_LABELS[t.priority]}
                            </span>
                          </td>
                          <td className="tnum">
                            <div className="cactions">
                              <span>{fmtShortDate(t.dueDate)}</span>
                              {overdue && <span className="cbadge crit">Overdue</span>}
                            </div>
                          </td>
                          <td>
                            {t.status === 'complete' ? (
                              <span className="cbadge ok">Complete</span>
                            ) : t.blocked ? (
                              <span className="cbadge crit">Blocked</span>
                            ) : t.status === 'in_progress' ? (
                              <span className="cbadge warn">In Progress</span>
                            ) : (
                              <span className="cbadge neutral">Open</span>
                            )}
                          </td>
                          {!readOnly && (
                            <td>
                              {t.status !== 'complete' ? (
                                <div className="cactions">
                                  <button
                                    type="button"
                                    className="cbtn sm"
                                    disabled={updateTaskMut.isPending}
                                    onClick={() => handleMarkTaskInProgress(t)}
                                  >
                                    In Progress
                                  </button>
                                  <button
                                    type="button"
                                    className="cbtn sm danger"
                                    disabled={updateTaskMut.isPending}
                                    onClick={() => handleMarkTaskBlocked(t)}
                                  >
                                    Blocked
                                  </button>
                                  <button
                                    type="button"
                                    className="cbtn sm pri"
                                    disabled={updateTaskMut.isPending}
                                    onClick={() => {
                                      setCompletingTaskId(t.id);
                                      setEvidenceInput(t.evidenceNote ?? '');
                                      setEvidenceError(null);
                                    }}
                                  >
                                    Complete
                                  </button>
                                </div>
                              ) : (
                                <span className="cupdate-meta">Verified</span>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {/* TAB 4: Versioned Documents */}
        {tab === 'documents' && (
          <section className="ccard" role="tabpanel" aria-label="Versioned Documents">
            <div className="ccard-head">
              <h2>Document versions</h2>
              {!readOnly && (
                <button
                  type="button"
                  className="cbtn pri"
                  onClick={() => setShowUploadDoc((v) => !v)}
                >
                  <Icon name={showUploadDoc ? 'close' : 'upload'} size={14} />
                  {showUploadDoc ? 'Close form' : 'Record version'}
                </button>
              )}
            </div>

            {showUploadDoc && !readOnly && (
              <form className="cdrawer" onSubmit={handleUploadDoc}>
                <div className="cdrawer-head">
                  <h3>Record a document version</h3>
                </div>
                <div className="cform-grid two">
                  <div className="field">
                    <label htmlFor="c-doc-ref">Regulation Reference</label>
                    <input
                      id="c-doc-ref"
                      list="c-doc-reg-refs"
                      className="inp"
                      placeholder="e.g. EU-CSDDD-2026"
                      value={docRegRef}
                      onChange={(e) => setDocRegRef(e.target.value)}
                    />
                    <datalist id="c-doc-reg-refs">
                      {regulations.map((r) => (
                        <option key={r.id} value={r.code} />
                      ))}
                    </datalist>
                  </div>
                  <div className="field">
                    <label htmlFor="c-doc-title">Document Title (same title increments version)</label>
                    <input
                      id="c-doc-title"
                      className="inp"
                      placeholder="Annual Supplier Ethics Policy"
                      value={docTitle}
                      onChange={(e) => setDocTitle(e.target.value)}
                      required
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="c-doc-type">Document Type</label>
                    <select
                      id="c-doc-type"
                      className="sel"
                      value={docType}
                      onChange={(e) => setDocType(e.target.value)}
                    >
                      {DOC_TYPES.map((dt) => (
                        <option key={dt} value={dt}>
                          {dt.replace('_', ' ')}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="c-doc-eff">Effective Date</label>
                    <input
                      id="c-doc-eff"
                      type="date"
                      className="inp"
                      value={docEffective}
                      onChange={(e) => setDocEffective(e.target.value)}
                    />
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="c-doc-file">Choose a file to read its name and size. The file itself stays on your device.</label>
                  <div className="cfile-box">
                    <input id="c-doc-file" type="file" onChange={handleFileChange} />
                    <input
                      type="text"
                      className="inp"
                      style={{ flex: '1 1 200px', height: 34, fontSize: 13 }}
                      aria-label="Document file name"
                      placeholder="or enter file name, e.g. policy-2026.pdf"
                      value={docFileName}
                      onChange={(e) => setDocFileName(e.target.value)}
                      required
                    />
                    {docFileSize > 0 && <span className="cbadge neutral tnum">{fmtBytes(docFileSize)}</span>}
                  </div>
                </div>
                <div className="cform-foot">
                  <button type="button" className="cbtn" onClick={() => setShowUploadDoc(false)}>
                    Cancel
                  </button>
                  <button type="submit" className="cbtn pri" disabled={uploadDocMut.isPending}>
                    {uploadDocMut.isPending ? 'Saving...' : 'Save Document Version'}
                  </button>
                </div>
              </form>
            )}

            <div className="cfilters">
              <input
                type="search"
                className="inp csearch"
                aria-label="Search documents"
                placeholder="Search title, regulation ref, file name, or uploader..."
                value={docSearch}
                onChange={(e) => setDocSearch(e.target.value)}
              />
              <select
                className="sel"
                aria-label="Filter by document type"
                value={docTypeFilter}
                onChange={(e) => setDocTypeFilter(e.target.value)}
              >
                <option value="">All types</option>
                {DOC_TYPES.map((dt) => (
                  <option key={dt} value={dt}>
                    {dt.replace('_', ' ')}
                  </option>
                ))}
              </select>
            </div>

            {docsQ.isError ? (
                <ErrorState title="Could not load document records" error={docsQ.error} retry={() => void docsQ.refetch()} />
              ) : docsQ.isPending ? (
              <SkeletonRows n={4} h={44} />
            ) : filteredDocs.length === 0 ? (
              <p className="cempty">{documents.length ? 'No documents match these filters.' : 'No document records yet.'}</p>
            ) : (
              <div className="ctable-wrap">
                <table className="ctable">
                  <thead>
                    <tr>
                      <th>Regulation Ref</th>
                      <th>Title</th>
                      <th>Type</th>
                      <th>Version</th>
                      <th>File Name</th>
                      <th>Recorded by</th>
                      <th>Date</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredDocs.map((d) => (
                      <tr key={d.id}>
                        <td>
                          <span className="ccode">{d.regulationRef || 'General'}</span>
                        </td>
                        <td>
                          <strong>{d.title}</strong>
                        </td>
                        <td>
                          <span className="cbadge neutral">{d.docType.replace('_', ' ')}</span>
                        </td>
                        <td>
                          <span className="cbadge ver">v{d.version}</span>
                        </td>
                        <td>
                          <span>{d.fileName}</span>
                          {d.fileSizeBytes > 0 && (
                            <div className="cupdate-meta tnum">{fmtBytes(d.fileSizeBytes)}</div>
                          )}
                        </td>
                        <td>{d.uploadedByName}</td>
                        <td className="tnum">{fmtShortDate(d.effectiveDate ?? d.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {/* TAB 5: Immutable Audit Trail */}
        {tab === 'audit' && (
          <section className="ccard" role="tabpanel" aria-label="Audit Trail">
            <div className="ccard-head">
              <h2>Immutable System Audit Trail</h2>
              <button type="button" className="cbtn" onClick={handleExportAuditCsv}>
                <Icon name="export" size={14} />
                Export Audit CSV
              </button>
            </div>

            <div className="cfilters">
              <select
                className="sel"
                aria-label="Filter audit logs by action"
                value={auditActionFilter}
                onChange={(e) => setAuditActionFilter(e.target.value)}
              >
                {AUDIT_ACTION_FILTERS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <input
                type="search"
                className="inp csearch"
                aria-label="Search audit trail"
                placeholder="Search actor, action, target, or details..."
                value={auditSearch}
                onChange={(e) => setAuditSearch(e.target.value)}
              />
            </div>

            {auditQ.isError ? (
                <ErrorState title="Could not load audit history" error={auditQ.error} retry={() => void auditQ.refetch()} />
              ) : auditQ.isPending ? (
              <SkeletonRows n={5} h={42} />
            ) : filteredAudit.length === 0 ? (
              <p className="cempty">No audit events match your filter.</p>
            ) : (
              <div className="ctable-wrap">
                <table className="ctable">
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
                    {filteredAudit.map((entry) => {
                      const sev = entry.action.includes('delete') || entry.action.includes('fail')
                        ? 'crit'
                        : entry.action.includes('created') || entry.action.includes('uploaded')
                          ? 'ok'
                          : 'neutral';
                      return (
                        <tr key={entry.id}>
                          <td className="tnum">{fmtUtcTimestamp(entry.createdAt)}</td>
                          <td>
                            <div>
                              <strong>{entry.actorName}</strong>
                              {entry.actorEmail && entry.actorEmail !== entry.actorName && (
                                <div className="cupdate-meta">{entry.actorEmail}</div>
                              )}
                            </div>
                          </td>
                          <td>
                            <span className={`cbadge ${sev === 'ok' ? 'ok' : sev === 'crit' ? 'crit' : 'neutral'}`}>
                              {entry.action}
                            </span>
                          </td>
                          <td>
                            <span className="ccode">{entry.targetType}</span>
                            {entry.targetId && (
                              <div className="cupdate-meta tnum">{entry.targetId.slice(0, 12)}</div>
                            )}
                          </td>
                          <td>{summarizeDetails(entry.details, entry.summary)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
