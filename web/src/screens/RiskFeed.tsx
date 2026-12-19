import type { AnchorHTMLAttributes } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { prefetchRiskDetail, type Entity, type Risk } from '../api/queries';
import { useSession } from '../app/Session';
import { LEVELS, levelOf, scoreText } from '../lib/format';
import { Link } from '../lib/router';
import { countryName } from '../map/geo';
import { money, reachWords, riskStatement, shortAgo, spendOf, storySpend } from './exec/model';
import './risk-feed.css';

export type SpendBy = ReadonlyMap<string, { spend: number | null; currency: string | null }>;

export function riskSpendByEntity(entities: readonly Entity[] | undefined): SpendBy {
  return new Map(entities?.map((e) => [e.id, { spend: spendOf(e.exposure.annual_spend), currency: e.exposure.spend_currency ?? null }]));
}

/** A score in a ring: the arc is the score out of 100, in its level's colour. */
export function Ring({ score, size = 36 }: { score: number; size?: number }) {
  const lvl = levelOf(score);
  const r = size / 2 - 2.5;
  const c = 2 * Math.PI * r;
  return (
    <span className="xring" style={{ width: size, height: size }} data-lvl={lvl}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} className="xr-track" />
        <circle
          cx={size / 2} cy={size / 2} r={r} className="xr-arc"
          strokeDasharray={`${(c * Math.min(100, score)) / 100} ${c}`}
          style={{ ['--c' as string]: `${c}` }}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <span className="xr-n tnum">{scoreText(score)}</span>
    </span>
  );
}

type ContentProps = { r: Risk; now: number; spendBy: SpendBy; transitionTitle?: boolean };

export function RiskFeedContent({ r, now, spendBy, transitionTitle }: ContentProps) {
  const statement = riskStatement(r, countryName);
  const spend = storySpend(r, spendBy);
  const reach = `Reaches ${reachWords(r)}${spend ? `, ${money(spend.total, spend.currency)} a year` : ''}`;
  const lvl = levelOf(r.score);
  return (
    <>
      <Ring score={r.score} size={38} />
      <span className="xf-t">
        <span className="xf-h" title={statement} data-vt-title={transitionTitle ? r.id : undefined}>{statement}</span>
        <span className="xf-s" title={`${LEVELS[lvl].name} · ${reach}`}>
          <i className={`xf-sev lv-${lvl}`} aria-hidden="true" />
          <span className="xf-lv">{LEVELS[lvl].name} · </span>{reach}
        </span>
      </span>
      <span className="xf-w tnum">{shortAgo(r.last_seen_at, now)}</span>
    </>
  );
}

export function RiskFeedRow({ r, now, spendBy, transitionTitle, className = '', ...props }: ContentProps & AnchorHTMLAttributes<HTMLAnchorElement>) {
  const qc = useQueryClient();
  const { workspace } = useSession();
  const prefetch = () => prefetchRiskDetail(qc, workspace.id, r.id);
  return (
    <Link to={`/risks/${r.id}`} className={`xfeed-i ${className}`} onPointerEnter={prefetch} onFocusCapture={prefetch} {...props}>
      <RiskFeedContent r={r} now={now} spendBy={spendBy} transitionTitle={transitionTitle} />
    </Link>
  );
}
