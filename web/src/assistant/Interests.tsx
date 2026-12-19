// "What I watch": the risk categories the briefing and the assistant bring up by default
// (`Workspace.interests`). Every category is still scored; this only changes what is shown
// first. Admins change it (PATCH /v1/workspaces/{id}); editors and viewers see it read-only.
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { canAdmin, useSession } from '../app/Session';
import { errorText } from '../api/errors';
import { Icon } from '../ui/Icon';
import { executivePath, useLocation } from '../lib/router';
import './rm-watch.css';
import { closeInterests, useInterestsOpen } from './interests';
import { useBriefing, useSaveInterests, type Category } from './api';

/** The categories in the API's order, with the names the API shows (api/assistant/names.py). */
export const CATEGORY_NAMES: Record<Category, string> = {
  natural_hazard: 'natural hazards',
  logistics: 'shipping and logistics',
  geopolitical: 'geopolitics',
  sanctions: 'sanctions',
  trade_policy: 'trade policy',
  cyber: 'cyber',
  financial: 'financial',
  labour: 'labour',
  other: 'other',
};
export const ALL = Object.keys(CATEGORY_NAMES) as Category[];
const DETAILS: Record<Category, string> = {
  natural_hazard: 'Storms, floods and earthquakes',
  logistics: 'Ports, straits, carriers and delays',
  geopolitical: 'Conflict and political tension',
  sanctions: 'Embargoes and restricted parties',
  trade_policy: 'Tariffs, export curbs and new rules',
  cyber: 'Attacks on ports, suppliers and systems',
  financial: 'Currency, credit and prices',
  labour: 'Strikes and shortages',
  other: 'Anything that fits none of the above',
};
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function InterestsSheet() {
  const open = useInterestsOpen();
  const { path, query } = useLocation();
  return open ? <Sheet manager={!executivePath(path, query)} /> : null;
}

function Sheet({ manager }: { manager: boolean }) {
  const { workspace, role, portalRole } = useSession();
  const admin = canAdmin(role, portalRole);
  const briefing = useBriefing(workspace.id);
  const save = useSaveInterests(workspace.id);
  const [all, setAll] = useState(workspace.interests === null);
  const [chosen, setChosen] = useState<Set<Category>>(() => new Set(workspace.interests ?? ALL));
  const ref = useRef<HTMLDivElement>(null);
  const heading = useId();
  const description = useId();
  const lastHint = useId();

  // The API's own names where the briefing carries them.
  const names = { ...CATEGORY_NAMES };
  for (const c of briefing.data?.interests.categories ?? []) names[c.category] = c.name;
  for (const card of briefing.data?.cards ?? []) if (card.kind === 'risks') for (const c of card.left_out_by_category) names[c.category] = c.name;

  useEffect(() => {
    const previous = document.activeElement;
    const dialog = ref.current;
    (dialog?.querySelector<HTMLElement>('input:not([disabled]), button:not([disabled])') ?? dialog)?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);

  const close = () => { if (!save.isPending) closeInterests(); };
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Tab') {
      const controls = Array.from(ref.current?.querySelectorAll<HTMLElement>('input:not([disabled]), button:not([disabled])') ?? []);
      const first = controls[0], last = controls.at(-1);
      if (!first || !last || !ref.current?.contains(document.activeElement)) return;
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  };

  const toggle = (c: Category) =>
    setChosen((s) => {
      const n = new Set(s);
      if (n.has(c)) {
        if (n.size > 1) n.delete(c);
      } else n.add(c);
      return n;
    });

  const value: Category[] | null = all ? null : ALL.filter((c) => chosen.has(c));
  const same = JSON.stringify(value) === JSON.stringify(workspace.interests === null ? null : ALL.filter((c) => workspace.interests!.includes(c)));

  return (
    <>
      <div className={'scrim' + (manager ? ' rm-watch-scrim' : '')} style={{ position: 'fixed' }} onClick={close} aria-hidden="true" />
      <div className={'isheet mat' + (manager ? ' rm-watch' : '')} role="dialog" aria-modal="true"
        aria-labelledby={heading} aria-describedby={description} ref={ref} tabIndex={-1} onKeyDown={onKey}>
        <div className="rm-watch-head">
          <div className="ihead">
            <h2 id={heading} className="h3">What I watch</h2>
            {(!manager || !admin) && <button type="button" className="cib" aria-label="Close" onClick={close}><Icon name="close" size={18} stroke={1.75} /></button>}
          </div>
          <p id={description} className="csec">The briefing and the assistant bring these up first. Every kind of risk is still checked.</p>
          {!admin && <p className="csec ro">Ask an admin to change this.</p>}
        </div>
        <div className="agroup ilist">
          <label className="irow every">
            <span className="rm-watch-label"><b>Everything</b>{manager && <small>Turn on to bring every kind of risk up first.</small>}</span>
            <input type="checkbox" role="switch" className="iswitch" checked={all} disabled={!admin || save.isPending}
              aria-label="Everything" onChange={(e) => setAll(e.target.checked)} />
          </label>
          {ALL.map((c) => {
            const on = all || chosen.has(c);
            const last = !all && on && chosen.size === 1;
            const name = cap(names[c]);
            return (
              <label key={c} className="irow">
                <span className="rm-watch-label"><b>{name}</b>{manager && <small>{DETAILS[c]}</small>}</span>
                <input
                  type="checkbox"
                  role="switch"
                  className="iswitch"
                  checked={on}
                  disabled={!admin || all || last || save.isPending}
                  aria-label={name}
                  aria-describedby={last ? lastHint : undefined}
                  onChange={() => toggle(c)}
                />
              </label>
            );
          })}
        </div>
        {!all && chosen.size === 1 && <p id={lastHint} className="csec rm-watch-notice">Watch at least one kind of risk.</p>}
        {save.isError && <p className="csec err rm-watch-notice" role="alert">{errorText(save.error)}</p>}
        {(manager || admin) && (
          <div className="ifoot">
            {manager && <p className="rm-watch-count" aria-live="polite">{all ? ALL.length : chosen.size} of {ALL.length} kinds selected</p>}
            {admin && <>
              <button type="button" className="b sec2" disabled={save.isPending} onClick={close}>Cancel</button>
              <button
                type="button"
                className="b pri"
                disabled={same || save.isPending}
                onClick={() => save.mutate(value, { onSuccess: closeInterests })}
              >
                {save.isPending && <span className="spin" aria-hidden="true" />}Save
              </button>
            </>}
          </div>
        )}
      </div>
    </>
  );
}
