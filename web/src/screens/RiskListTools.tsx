import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, unwrap } from '../api/client';
import { wsh } from '../api/workspace';
import type { RiskSort } from '../api/queries';
import { useToast } from '../app/Toast';
import { errorText } from '../api/errors';
import { CATEGORIES, LEVELS, fmtInt, plural, type Level, type RiskCategory } from '../lib/format';
import { Icon } from '../ui/Icon';
import './risks-filters.css';

/** The kinds of risk the Filters menu can show, highest first. */
export const LEVEL_ORDER: Level[] = ['crit', 'high', 'med', 'low'];
/** What a risk manager can filter the list to, by status. The first three are the usual list. */
export const STATUS_ORDER = ['open', 'acknowledged', 'mitigating', 'dismissed'] as const;
export type ListStatus = (typeof STATUS_ORDER)[number];
export const DEFAULT_STATUSES: ListStatus[] = ['open', 'acknowledged', 'mitigating'];
const STATUS_NAME: Record<ListStatus, string> = { open: 'Open', acknowledged: 'Acknowledged', mitigating: 'Mitigating', dismissed: 'Dismissed' };

export const sortName = (s: RiskSort) => (s === '-last_seen_at' ? 'Newest first' : 'Highest first');

/** Up and down move between a menu's items; Home and End jump to the ends. */
function arrows(e: KeyboardEvent<HTMLDivElement>) {
  const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button.mi')];
  const i = items.indexOf(document.activeElement as HTMLButtonElement);
  const go = (n: number) => { e.preventDefault(); items[(n + items.length) % items.length]?.focus(); };
  if (e.key === 'ArrowDown') go(i + 1);
  else if (e.key === 'ArrowUp') go(i - 1);
  else if (e.key === 'Home') go(0);
  else if (e.key === 'End') go(items.length - 1);
}

function Menu({ label, role = 'menu', className = '', children }: { label: string; role?: 'menu' | 'dialog'; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // Focus moves into the menu: the chosen item, or the first.
  useEffect(() => {
    const el = ref.current;
    (el?.querySelector<HTMLButtonElement>('button.mi[aria-checked="true"]') ?? el?.querySelector<HTMLButtonElement>('button.mi'))?.focus();
  }, []);
  return (
    <div ref={ref} className={`menu rf-menu ${className}`} role={role} aria-label={label} onKeyDown={arrows}>
      {children}
    </div>
  );
}

const Tick = () => <span className="ck" aria-hidden="true"><Icon name="done" size={14} stroke={2.2} /></span>;

export function CategoryMenu({ value, counts, total, onPick }: { value: RiskCategory | null; counts: [RiskCategory, number][]; total: number; onPick: (c: RiskCategory | null) => void }) {
  return (
    <Menu label="Category" className="rf-cat">
      <p className="mh">Category</p>
      <button type="button" className="mi" role="menuitemradio" aria-checked={!value} onClick={() => onPick(null)}>
        {!value ? <Tick /> : <span className="ck" />}All categories<small className="tnum">{fmtInt(total)}</small>
      </button>
      {counts.map(([c, n]) => (
        <button key={c} type="button" className="mi" role="menuitemradio" aria-checked={value === c} onClick={() => onPick(c)}>
          {value === c ? <Tick /> : <span className="ck" />}{CATEGORIES[c].name}<small className="tnum">{fmtInt(n)}</small>
        </button>
      ))}
    </Menu>
  );
}

export function SortMenu({ value, onPick }: { value: RiskSort; onPick: (s: RiskSort) => void }) {
  return (
    <Menu label="Sort" className="rf-sort">
      <p className="mh">Sort</p>
      {(['-score', '-last_seen_at'] as RiskSort[]).map((s) => (
        <button key={s} type="button" className="mi" role="menuitemradio" aria-checked={value === s} onClick={() => onPick(s)}>
          {value === s ? <Tick /> : <span className="ck" />}{sortName(s)}
        </button>
      ))}
    </Menu>
  );
}

function Box({ on }: { on: boolean }) {
  return <span className={`bx${on ? ' on' : ''}`} aria-hidden="true">{on && <Icon name="done" size={12} stroke={2.6} />}</span>;
}

type FiltersProps = {
  levels: ReadonlySet<Level>;
  levelCounts: Partial<Record<Level, number>>;
  statuses: readonly ListStatus[];
  statusCounts: Partial<Record<ListStatus, number>>;
  partial: boolean;
  onLevel: (l: Level) => void;
  onStatus: (s: ListStatus) => void;
  onClear: () => void;
};

/** Severity and status in one menu. The list changes as each box is ticked. */
export function FiltersMenu({ levels, levelCounts, statuses, statusCounts, partial, onLevel, onStatus, onClear }: FiltersProps) {
  return (
    <Menu label="Filters" role="dialog" className="rf-filters">
      <p className="fh">Severity</p>
      {LEVEL_ORDER.map((l) => (
        <button key={l} type="button" className="mi fm" role="menuitemcheckbox" aria-checked={levels.has(l)} onClick={() => onLevel(l)}>
          <Box on={levels.has(l)} /><i className={`xf-sev lv-${l}`} aria-hidden="true" />{LEVELS[l].name}{levelCounts[l] != null && <small className="tnum">{fmtInt(levelCounts[l]!)}</small>}
        </button>
      ))}
      {partial && <p className="mh">Counts cover the risks loaded so far.</p>}
      <hr />
      <p className="fh">Status</p>
      {STATUS_ORDER.map((s) => (
        <button key={s} type="button" className="mi fm" role="menuitemcheckbox" aria-checked={statuses.includes(s)} onClick={() => onStatus(s)}>
          <Box on={statuses.includes(s)} />{STATUS_NAME[s]}{statusCounts[s] != null && <small className="tnum">{fmtInt(statusCounts[s]!)}</small>}
        </button>
      ))}
      <hr />
      <button type="button" className="mi rf-clear" onClick={onClear}>Clear filters</button>
    </Menu>
  );
}

/** How many kinds of filter are on: severity, and status when it is not the usual three. */
export function filterCount(levels: ReadonlySet<Level>, statuses: readonly ListStatus[]) {
  const usual = statuses.length === DEFAULT_STATUSES.length && DEFAULT_STATUSES.every((s) => statuses.includes(s));
  return (levels.size ? 1 : 0) + (usual ? 0 : 1);
}

/** The bar at the bottom in select mode. It acts on the chosen risks and asks before dismissing. */
export function BulkBar({ ws, ids, onDone, onCancel }: { ws: string; ids: string[]; onDone: () => void; onCancel: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState<null | 'acknowledged' | 'dismissed'>(null);
  const n = ids.length;
  const act = async (status: 'acknowledged' | 'dismissed') => {
    setBusy(status);
    try {
      await Promise.all(ids.map((id) => unwrap(api.PATCH('/v1/risks/{risk_id}', { params: { header: wsh(ws), path: { risk_id: id } }, body: { status } }))));
      void qc.invalidateQueries({ queryKey: [ws] });
      toast({ text: `${status === 'acknowledged' ? 'Acknowledged' : 'Dismissed'} ${plural(n, 'risk')}` });
      onDone();
    } catch (e) {
      toast({ text: errorText(e) });
    } finally {
      setBusy(null);
      setAsking(false);
    }
  };
  if (asking) {
    return (
      <div className="bulk rf-bulk ask" role="alertdialog" aria-label={`Dismiss ${plural(n, 'risk')}?`} aria-describedby="rf-ask-d">
        <span className="rf-ask">
          <b>Dismiss {plural(n, 'risk')}?</b>
          <small id="rf-ask-d">They leave the list. You can find them again under Filters, Dismissed.</small>
        </span>
        <button type="button" className="btn red" onClick={() => void act('dismissed')} disabled={!!busy} autoFocus>
          {busy === 'dismissed' && <span className="spin" />}Dismiss
        </button>
        <button type="button" className="btn" onClick={() => setAsking(false)} disabled={!!busy}>Keep</button>
      </div>
    );
  }
  return (
    <div className="bulk rf-bulk" role="region" aria-label="Selected risks">
      <b aria-live="polite">{fmtInt(n)} selected</b>
      <button type="button" className="btn pri" onClick={() => void act('acknowledged')} disabled={!n || !!busy}>
        {busy === 'acknowledged' && <span className="spin" />}Acknowledge
      </button>
      <button type="button" className="btn" onClick={() => setAsking(true)} disabled={!n || !!busy}>Dismiss</button>
      <button type="button" className="ib" aria-label="Cancel selection" title="Cancel selection" onClick={onCancel}>
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}

/** Skeleton rows that hold the list's shape while the first page loads. */
export function ListSkeleton({ n = 7 }: { n?: number }) {
  return (
    <ul className="rf-sk" aria-busy="true" aria-label="Loading risks">
      <li className="vh" role="status">Loading risks</li>
      {Array.from({ length: n }, (_, i) => (
        <li key={i} className="rf-sk-r" style={{ animationDelay: `${i * 60}ms` }}>
          <i className="c" /><span><i style={{ width: '88%' }} /><i style={{ width: '60%', height: 10 }} /></span>
        </li>
      ))}
    </ul>
  );
}

/** The empty list: it says what was searched or filtered, and offers a way back. */
export function NoMatches({ q, open, filtered, onClearSearch, onClearFilters }: { q: string; open: number; filtered: boolean; onClearSearch: () => void; onClearFilters: () => void }) {
  return (
    <div className="rk-e" role="status">
      <span className="eic"><Icon name={q ? 'search' : 'filter'} size={20} stroke={1.8} /></span>
      {q ? (
        <>
          <h3>No risks match “{q}”</h3>
          <p>Nothing in your {plural(open, 'open risk')} uses those words. Try a place, a supplier or a kind of risk.</p>
          <button type="button" className="btn" onClick={onClearSearch}>Clear search</button>
        </>
      ) : (
        <>
          <h3>No risks with these filters</h3>
          <p>{filtered ? 'Nothing open matches the severity and status you chose.' : 'Nothing to show.'}</p>
          <button type="button" className="btn" onClick={onClearFilters}>Clear filters</button>
        </>
      )}
    </div>
  );
}
