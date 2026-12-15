// "What I watch": the risk categories the briefing and the assistant bring up by default
// (`Workspace.interests`). Every category is still scored; this only changes what is shown
// first. Admins change it (PATCH /v1/workspaces/{id}); editors and viewers see it read-only.
import { useEffect, useRef, useState } from 'react';
import { canAdmin, useSession } from '../app/Session';
import { errorText } from '../api/errors';
import { Icon } from '../ui/Icon';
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
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function InterestsSheet() {
  const open = useInterestsOpen();
  return open ? <Sheet /> : null;
}

function Sheet() {
  const { workspace, role, portalRole } = useSession();
  const admin = canAdmin(role, portalRole);
  const briefing = useBriefing(workspace.id);
  const save = useSaveInterests(workspace.id);
  const [all, setAll] = useState(workspace.interests === null);
  const [chosen, setChosen] = useState<Set<Category>>(() => new Set(workspace.interests ?? ALL));
  const ref = useRef<HTMLDivElement>(null);

  // The API's own names where the briefing carries them.
  const names = { ...CATEGORY_NAMES };
  for (const c of briefing.data?.interests.categories ?? []) names[c.category] = c.name;
  for (const card of briefing.data?.cards ?? []) if (card.kind === 'risks') for (const c of card.left_out_by_category) names[c.category] = c.name;

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('input:not([disabled]), button')?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && closeInterests();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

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
      <div className="scrim" style={{ position: 'fixed' }} onClick={closeInterests} aria-hidden="true" />
      <div className="isheet mat" role="dialog" aria-modal="true" aria-labelledby="ish" ref={ref}>
        <div className="ihead">
          <h2 id="ish" className="h3">What I watch</h2>
          <button type="button" className="cib" aria-label="Close" onClick={closeInterests}><Icon name="close" size={18} stroke={1.75} /></button>
        </div>
        <p className="csec">The briefing and the assistant bring these up first. Every kind of risk is still checked.</p>
        {!admin && <p className="csec ro">Ask an admin to change this.</p>}
        <div className="agroup ilist">
          <label className="irow every">
            <span>Everything</span>
            <input type="checkbox" role="switch" className="iswitch" checked={all} disabled={!admin} onChange={(e) => { setAll(e.target.checked); if (!e.target.checked) setChosen(new Set(workspace.interests ?? ALL)); }} />
          </label>
          {ALL.map((c) => {
            const on = all || chosen.has(c);
            const last = !all && on && chosen.size === 1;
            return (
              <label key={c} className="irow">
                <span>{cap(names[c])}</span>
                <input
                  type="checkbox"
                  role="switch"
                  className="iswitch"
                  checked={on}
                  disabled={!admin || all || last}
                  aria-describedby={last ? 'ilast' : undefined}
                  onChange={() => toggle(c)}
                />
              </label>
            );
          })}
        </div>
        {!all && chosen.size === 1 && <p id="ilast" className="csec">Watch at least one kind of risk.</p>}
        {save.isError && <p className="csec err" role="alert">{errorText(save.error)}</p>}
        {admin && (
          <div className="ifoot">
            <button type="button" className="b sec2" onClick={closeInterests}>Cancel</button>
            <button
              type="button"
              className="b pri"
              disabled={same || save.isPending}
              onClick={() => save.mutate(value, { onSuccess: closeInterests })}
            >
              {save.isPending && <span className="spin" />}Save
            </button>
          </div>
        )}
      </div>
    </>
  );
}
