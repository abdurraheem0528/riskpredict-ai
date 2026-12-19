// Jump to · ⌘K (System-Nav): risks, entities and actions in one search. Dims the map,
// never replaces it. ↑↓ to move, ↵ to open, esc to close.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Icon, type IconName } from '../ui/Icon';
import { DASHBOARD_PATH, executivePath, navigate, useLocation } from '../lib/router';
import { useEntities, useRisks } from '../api/queries';
import { KINDS, LEVELS, levelOf, scoreText } from '../lib/format';
import { useSession } from './Session';
import { useWorkspaceState } from './TopBar';
import { useChokepoints } from '../map/Chokepoints';
import './rm-jump.css';

type Row = { key: string; group: string; label: string; hint?: string; icon?: IconName; pill?: number; go: () => void };

function highlight(label: string, needle: string) {
  const at = needle ? label.toLowerCase().indexOf(needle) : -1;
  if (at < 0) return label;
  return <>{label.slice(0, at)}<mark>{label.slice(at, at + needle.length)}</mark>{label.slice(at + needle.length)}</>;
}

export function JumpTo({ onClose }: { onClose: () => void }) {
  const { workspace } = useSession();
  const { path, query } = useLocation();
  const manager = !executivePath(path, query);
  const chokepoints = useChokepoints();
  const { ready } = useWorkspaceState();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const term = q.trim();
  useEffect(() => {
    const t = setTimeout(() => setDebounced(term), 180);
    return () => clearTimeout(t);
  }, [term]);
  useEffect(() => {
    const prior = document.activeElement;
    input.current?.focus();
    return () => { if (prior instanceof HTMLElement && prior.isConnected) prior.focus(); };
  }, []);

  const risks = useRisks(workspace.id, { limit: 50 });
  const canSearchEntities = ready && term.length > 1 && term.length <= 100;
  const entitySearchReady = canSearchEntities && term === debounced;
  const entities = useEntities(workspace.id, entitySearchReady ? debounced : '', entitySearchReady);
  const entityResults = entitySearchReady ? entities.data?.items : undefined;
  const searchingEntities = canSearchEntities && (!entitySearchReady || entities.isPending);
  const entitySearchFailed = entitySearchReady && entities.isLoadingError;

  const needle = term.toLowerCase();
  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    const rs = (risks.data?.pages.flatMap((p) => p.items) ?? [])
      .filter((r) => !needle || r.title.toLowerCase().includes(needle) || r.entity.name.toLowerCase().includes(needle))
      .slice(0, needle ? 6 : 4);
    for (const r of rs) out.push({ key: `r:${r.id}`, group: 'Risks', label: r.title, hint: r.entity.name, icon: 'warning', pill: r.score, go: () => navigate(`/risks/${r.id}`) });
    for (const e of (entityResults ?? []).slice(0, 5))
      out.push({
        key: `e:${e.id}`,
        group: manager ? 'Suppliers and other entities' : 'Your entities',
        icon: 'overview',
        label: e.name,
        hint: `${KINDS[e.kind].one}${e.open_risk_count ? ` · ${e.open_risk_count} open ${e.open_risk_count === 1 ? 'risk' : 'risks'}` : ''}`,
        go: () => navigate(`/register?entity=${e.id}`),
      });
    const places = manager && ready && needle.length > 1 ? chokepoints.filter((cp) => cp.name.toLowerCase().includes(needle)).slice(0, 4) : [];
    for (const cp of places) out.push({ key: `p:${cp.id}`, group: 'Places', label: cp.name, hint: 'Chokepoint · show on the map', icon: 'fit', go: () => navigate(`${DASHBOARD_PATH}?gate=${encodeURIComponent(cp.id)}`) });
    const actions: Row[] = [
      { key: 'a:connect', group: 'Actions', label: 'Connect a source', go: () => navigate('/connect') },
      ...(ready
        ? [
            { key: 'a:whatif', group: 'Actions', label: 'Run a what-if', go: () => navigate('/scenarios') },
            { key: 'a:register', group: 'Actions', label: 'Open the register', go: () => navigate('/register') },
            { key: 'a:exec', group: 'Actions', label: 'Open the Executive brief', go: () => navigate('/executive') },
          ]
        : []),
    ];
    out.push(...actions.filter((a) => !needle || a.label.toLowerCase().includes(needle)));
    for (const cp of places.slice(0, 2)) out.push({ key: `whatif:${cp.id}`, group: 'Pages', label: `Run a what-if for ${cp.name}`, hint: 'Scenarios', icon: 'scenarios', go: () => navigate(`/scenarios?gate=${encodeURIComponent(cp.id)}`) });
    if (manager && ready && needle.length > 1) out.push({
      key: 'ask', group: 'Ask RiskPredict AI', label: `Ask RiskPredict AI “${term}”`, hint: 'Send this question to the assistant', icon: 'signals',
      go: () => navigate(`${DASHBOARD_PATH}?ask=${encodeURIComponent(term.slice(0, 1000))}`),
    });
    return out;
  }, [term, needle, risks.data, entityResults, ready, chokepoints, manager]);

  useEffect(() => setSel(0), [q]);
  const selected = Math.min(sel, Math.max(0, rows.length - 1));
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [selected]);

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      if (document.activeElement === input.current) dismiss.current?.focus();
      else input.current?.focus();
    } else if (e.key === 'ArrowDown' && e.target === input.current) {
      e.preventDefault();
      setSel((s) => Math.min(Math.max(0, rows.length - 1), s + 1));
    } else if (e.key === 'ArrowUp' && e.target === input.current) {
      e.preventDefault();
      setSel((s) => Math.max(0, s - 1));
    } else if (e.key === 'Enter' && e.target === input.current) {
      e.preventDefault();
      const r = rows[selected];
      if (r) {
        onClose();
        r.go();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  let lastGroup = '';
  return (
    <>
      <div className="scrim" onClick={onClose} aria-hidden="true" />
      <div className={`palette${manager ? " rm-jump" : ""}`} role="dialog" aria-modal="true" aria-label="Jump to" onKeyDown={onKey}>
        <div className="ph">
          <Icon name="search" size={20} stroke={1.25} />
          <input
            ref={input}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Risks, suppliers and actions"
            aria-label="Search"
            role="combobox"
            aria-expanded="true"
            aria-controls="jump-list"
            maxLength={1000}
            aria-activedescendant={rows[selected] ? `jump-${selected}` : undefined}
          />
          <button ref={dismiss} type="button" className="jump-dismiss" aria-label="Close Jump to" onClick={onClose}><span className="kbd" aria-hidden="true">esc</span><Icon name="close" size={16} /></button>
        </div>
        <div ref={list} className="pl" id="jump-list" role="listbox" aria-label="Results" aria-busy={searchingEntities}>
          {rows.length === 0 && <div className="t13" style={{ padding: '14px 18px' }}>
            {searchingEntities ? 'Searching…' : entitySearchFailed ? 'Entity search is unavailable.' : `Nothing matches “${term}”.`}
          </div>}
          {rows.map((r, i) => {
            const head = r.group !== lastGroup ? <div className="mh" key={`h:${r.group}`}>{r.group}</div> : null;
            lastGroup = r.group;
            return [
              head,
              <button
                key={r.key}
                id={`jump-${i}`}
                type="button"
                role="option"
                aria-selected={i === selected}
                tabIndex={-1}
                className="mi"
                onMouseMove={() => setSel(i)}
                onClick={() => {
                  onClose();
                  r.go();
                }}
              >
                {manager && <Icon name={r.icon ?? 'register'} size={18} />}
                <span className="mt">
                  <span title={r.label}>{manager ? highlight(r.label, needle) : r.label}</span>
                  {r.hint && <small title={r.hint}>{manager ? highlight(r.hint, needle) : r.hint}</small>}
                </span>
                <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center', flex: 'none' }}>
                  {r.pill != null && <span className={`pill sm l-${levelOf(r.pill)}`}>{scoreText(r.pill)}{manager && ` ${LEVELS[levelOf(r.pill)].name}`}</span>}
                  {i === selected && <span className="kbd">↵</span>}
                </span>
              </button>,
            ];
          })}
        </div>
        {manager && <div className="jump-keys" aria-hidden="true"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>↵</kbd> open</span><span><kbd>esc</kbd> close</span></div>}
      </div>
    </>
  );
}
