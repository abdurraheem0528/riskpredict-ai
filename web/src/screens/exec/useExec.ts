// The numbers the executive pages share (Overview and Executive brief), so both always agree:
// the score and its series, spend and exposure, the five decisions and what was decided.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import {
  riskDetailQuery, useDisruptions, useEntities, useMapEntities, useRiskSummary, useRisks, type Risk, type RiskDetail,
} from '../../api/queries';
import { useSession } from '../../app/Session';
import { countryName } from '../../map/geo';
import { useLanes } from '../../map/lanes';
import { useGazetteer } from '../../map/data';
import { rowReason } from '../../ui/rows';
import { riskSpendByEntity } from '../RiskFeed';
import * as demo from './demo';
import { chooseStep, money, riskStatement, spendAtRisk, spendAtRiskBySupplier, spendOf, storySpend, suppliersExposed, yearlySpend } from './model';
import { DAY, operationsAtRisk, ageInDays, pastSeries, readDecisions, reputationIndex, trimPast, writeDecisions, type DecisionState } from './overview';

export type Decision = { risk: Risk; step: string; why: string; cut: number; due: Date; owner: string | null; rank: number };

const EVENT = 'rp-decisions';

export function useExec() {
  const { workspace } = useSession();
  const ws = workspace.id;
  useGazetteer();
  const summary = useRiskSummary(ws);
  const risks = useRisks(ws, { category: null, sort: '-score', limit: 200, entityId: null, group: 'story' });
  const list = useEntities(ws);
  const mapEntities = useMapEntities(ws);
  const disruptions = useDisruptions();
  const lanes = useLanes(mapEntities.data, disruptions.data);
  const now = useMemo(() => new Date(), []);

  const stories = useMemo(() => risks.data?.pages.flatMap((p) => p.items) ?? [], [risks.data]);
  const score = useMemo(() => {
    const top = stories.map((s) => s.score).sort((a, b) => b - a).slice(0, 5);
    return top.length ? Math.round(top.reduce((a, b) => a + b, 0) / top.length) : 0;
  }, [stories]);
  const ageDays = ageInDays(workspace.created_at, now.getTime());
  const past = useMemo(() => trimPast(pastSeries(score), ageDays), [score, ageDays]);
  const hasHistory = ageDays >= 30;

  const suppliers = useMemo(() => (list.data?.items ?? []).filter((e) => e.kind === 'supplier')
    .map((e) => ({ id: e.id, spend: spendOf(e.exposure.annual_spend), currency: e.exposure.spend_currency ?? null })), [list.data]);
  const spend = yearlySpend(suppliers, workspace.base_currency || 'USD');
  const spendBy = useMemo(() => riskSpendByEntity(list.data?.items), [list.data]);
  const storyAt = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of stories) if (r.where?.match_type === 'chokepoint') m.set(r.where.match_value, Math.max(m.get(r.where.match_value) ?? 0, r.score));
    return m;
  }, [stories]);
  const supplierIds = useMemo(() => new Set(suppliers.map((s) => s.id)), [suppliers]);
  const byRoutes = lanes ? spendAtRisk(lanes.passes, storyAt, spend.total) : 0;
  const bySuppliers = spendAtRiskBySupplier(stories, suppliers, spend.currency);
  const atRisk = byRoutes > 0 ? byRoutes : bySuppliers;
  const atRiskBasis: 'routes' | 'suppliers' | 'none' = byRoutes > 0 ? 'routes' : bySuppliers > 0 ? 'suppliers' : 'none';
  const exposed = suppliersExposed(stories, supplierIds);
  const ops = operationsAtRisk(stories, suppliers.length, exposed);
  const rep = reputationIndex(stories, score);

  // one decision per top risk, worded from the model's advice when it has some
  const five = stories.slice(0, demo.DECISIONS.length);
  const details = useQueries({ queries: five.map((r) => riskDetailQuery(ws, r.id)) });
  const taken = new Set<string>();
  const decisions: Decision[] = five.map((r, i) => {
    const meta = demo.DECISIONS[i];
    const det = details[i]?.data as RiskDetail | undefined;
    const step = chooseStep(r, det?.advice, taken, countryName);
    taken.add(step);
    const s = storySpend(r, spendBy);
    return {
      risk: r, step, owner: meta.owner, rank: i + 1, cut: atRisk * meta.cutShare, due: new Date(now.getTime() + meta.dueDays * DAY),
      why: (rowReason(r) && r.reason) || `${riskStatement(r, countryName).replace(/\.$/, '')}${s ? `, ${money(s.total, s.currency)} a year with them` : ''}.`,
    };
  });

  // decisions are kept in this browser (the API refuses an executive's writes for now)
  const [decided, setDecided] = useState<Record<string, DecisionState>>(() => readDecisions(ws));
  const [saveFailed, setSaveFailed] = useState(false);
  useEffect(() => {
    const sync = () => setDecided(readDecisions(ws));
    window.addEventListener(EVENT, sync);
    window.addEventListener('storage', sync);
    return () => { window.removeEventListener(EVENT, sync); window.removeEventListener('storage', sync); };
  }, [ws]);
  const decide = useCallback((id: string, v: DecisionState | null) => {
    const all = { ...readDecisions(ws) };
    if (v) all[id] = v; else delete all[id];
    setSaveFailed(!writeDecisions(ws, all));
    setDecided(all);
    window.dispatchEvent(new Event(EVENT));
  }, [ws]);

  return {
    ws, workspace, now, summary, risks, stories, score, past, ageDays, hasHistory, spend, atRisk, atRiskBasis, suppliers, exposed, ops, rep,
    decisions, decided, decide, saveFailed, storyCount: summary.data?.story_count ?? stories.length,
  };
}
