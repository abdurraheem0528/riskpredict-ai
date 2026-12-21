import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { errorText } from '../../api/errors';
import { useRisks } from '../../api/queries';
import { Link } from '../../lib/router';
import { previewJSON } from './previewApi';

const base = '/v1/agent/everything';
type Choice = { id: string; name: string };
type RiskView = { id: string; title: string; score: number };
type Citation = { ref: string; source: string; title: string | null; published_at: string | null; href: string };
type Plan = {
  status: 'reviewable' | 'insufficient_risk_evidence';
  objective: string; as_of: string;
  top_stories: RiskView[]; selected_risk: RiskView | null; evidence: Citation[];
  source_coverage: { total: number; errors: number; without_recorded_sync: number; sampling: string };
  comparison: { state: string; baseline_at?: string; baseline_score?: number; current_score?: number; points_change?: number };
  scenario_draft: { name: string; state: 'draft_needs_severity'; limitations: string[] } | null;
  steps: { label: string; href: string; basis: string[] }[];
  limitations: string[]; executes_action: false; persisted: false;
};
type Request = { objective: string; risk_id?: string; baseline_at?: string; scenario_catalog_id?: string };
function safePath(path: string) {
  return /^(?:\/risks\/[0-9a-f-]{36}|\/sources|\/scenarios)$/.test(path) ? path : null;
}

export function PlanPanel({ ws, user }: { ws: string; user: string }) {
  const [risk, setRisk] = useState('');
  const [formError, setFormError] = useState('');
  const choices = useQuery({ queryKey: ['agent-plan-catalog', ws, user], retry:false,
    queryFn: ({signal}) => previewJSON<{items: Choice[]}>(ws, base + '/scenario-catalog', 'GET', undefined, signal),
  });
  const risks = useRisks(ws, { limit:100 });
  const query = useMutation({ mutationFn: (request: Request) => previewJSON<Plan>(ws, base + '/plan', 'POST', request) });
  const plan = query.data;
  return <section className="ag-feature" aria-label="Workspace review plan">
    <h3>Workspace review plan</h3>
    <p>Outline what to check using stored workspace evidence. Nothing is saved or run.</p>
    <form onSubmit={e => {
      e.preventDefault(); setFormError('');
      if (query.isPending) return;
      const f = new FormData(e.currentTarget);
      const objective = String(f.get('objective') ?? '').trim();
      const baseline = String(f.get('baseline') ?? '');
      const cut = baseline ? new Date(baseline) : null;
      if (!objective) { setFormError('Enter a review objective.'); return; }
      if (cut && (!risk || !Number.isFinite(cut.getTime()) || cut.getTime() > Date.now())) {
        setFormError('Choose a risk and a past comparison time.'); return;
      }
      const scenario = String(f.get('scenario') ?? '');
      query.mutate({ objective, ...(risk ? {risk_id:risk} : {}), ...(cut ? {baseline_at:cut.toISOString()} : {}),
        ...(scenario ? {scenario_catalog_id:scenario} : {}) });
    }}>
      <label>Review objective <textarea name="objective" required maxLength={600} rows={3} /></label>
      <label>Workspace risk <select value={risk} onChange={e => setRisk(e.target.value)}>
        <option value="">Review highest-scored open risks</option>
        {risks.data?.pages.flatMap(page => page.items).map(r => <option key={r.id} value={r.id}>{r.title}</option>)}
      </select></label>
      {risks.isError && <p role="alert">{errorText(risks.error)} <button type="button" onClick={() => void risks.refetch()}>Retry risks</button></p>}
      {risk && <label>Compare to a recorded score before (optional) <input name="baseline" type="datetime-local" /></label>}
      <label>Hypothetical closure (optional) <select name="scenario" disabled={!choices.data}>
        <option value="">No scenario outline</option>
        {choices.data?.items.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select></label>
      {choices.isError && <p role="alert">{errorText(choices.error)} <button type="button" onClick={() => void choices.refetch()}>Retry choices</button></p>}
      <button disabled={query.isPending}>{query.isPending ? 'Checking stored evidence…' : 'Build review plan'}</button>
    </form>
    {formError && <p role="alert">{formError}</p>}
    {query.isError && <p role="alert">{errorText(query.error)}</p>}
    {plan && <article aria-label="Read-only review result">
      <h4>{plan.status === 'reviewable' ? 'Review plan' : 'Not enough stored risk evidence'}</h4>
      <p>{plan.objective} · {new Date(plan.as_of).toLocaleString()}</p>
      <p>Read-only outline. No changes were saved and no scenario ran.</p>
      {plan.selected_risk && <p>{plan.selected_risk.title} · score {plan.selected_risk.score}</p>}
      {!plan.selected_risk && !!plan.top_stories.length && <ul>{plan.top_stories.map(r =>
        <li key={r.id}><Link to={'/risks/' + r.id}>{r.title}</Link> · score {r.score}</li>)}</ul>}
      {!!plan.evidence.length && <ul>{plan.evidence.map(c => {
        const to = safePath(c.href);
        return <li key={c.ref}>{to ? <Link to={to}>{c.title || c.source}</Link> : c.title || c.source}
          {' · '}{c.source}{c.published_at ? ' · ' + c.published_at : ''}</li>;
      })}</ul>}
      <p>Connected sources: {plan.source_coverage.total}. Errors: {plan.source_coverage.errors}. Without recorded sync: {plan.source_coverage.without_recorded_sync}.</p>
      <p>{plan.source_coverage.sampling}</p>
      {plan.comparison.state === 'recorded_baseline' && plan.comparison.baseline_at && <p>
        Recorded score {plan.comparison.baseline_score} on {new Date(plan.comparison.baseline_at).toLocaleString()}.
        Current score {plan.comparison.current_score}. Change: {plan.comparison.points_change} points.
      </p>}
      {plan.scenario_draft && <section aria-label="Hypothetical outline">
        <h4>{plan.scenario_draft.name}</h4><ul>{plan.scenario_draft.limitations.map(line => <li key={line}>{line}</li>)}</ul>
      </section>}
      <ol>{plan.steps.map(step => {
        const to = safePath(step.href);
        return <li key={step.label}>{to ? <Link to={to}>{step.label}</Link> : step.label}
          <details><summary>Basis</summary>{step.basis.join(' · ')}</details></li>;
      })}</ol>
      {!!plan.limitations.length && <details><summary>Coverage limits</summary>
        <ul>{plan.limitations.map(line => <li key={line}>{line}</li>)}</ul>
      </details>}
    </article>}
  </section>;
}
