// Shared by the Risks list, the Overview and the risk page: a story's place phrase and lead
// headline, and the two-row receipt behind its score.
import type { Risk } from '../api/queries';
import { placePhrase } from '../lib/format';
import { countryName } from '../map/geo';

/** The row's first line: the place phrase (lib/format.ts), with country names from the map's gazetteer. */
export function rowPlace(r: Pick<Risk, 'category' | 'where' | 'entity' | 'lead' | 'title'>): string {
  return placePhrase(r.category, r.where, { city: r.entity.city, leadType: r.lead?.type, country: countryName, fallback: r.title });
}

/** The row's second line: the lead report's headline; a market move has none, so its title says what moved. */
export const rowHeadline = (r: Pick<Risk, 'lead' | 'title'>) => r.lead?.title ?? r.title;

/**
 * The engine's reason line (engine/texts.py `reason`) for a list row, where the reach line
 * above it already names the entity: "Formosa Microcircuits is your only source of …" reads
 * "Only source of …". Null when all it would say is a rating, which tells the row nothing new.
 */
export function rowReason(r: Pick<Risk, 'reason' | 'entity'>): string | null {
  // the row keeps the facts that set the score apart; a rating you gave and "others can
  // supply it too" stay on the risk page
  const text = r.reason
    ?.trim()
    .replace(/; (you rated it \w+|others can supply it too)/g, '')
    .replace(/\((you rated it \w+|others can supply it too); /g, '(')
    .replace(/ \((you rated it \w+|others can supply it too)\)/g, '');
  if (!text) return null;
  const name = r.entity.name;
  if (!text.startsWith(name)) return text;
  let rest = text.slice(name.length);
  const swaps: [RegExp, string][] = [
    [/^ is your only source of /, 'Only source of '],
    [/^ is your only supplier for what it makes/, 'Only supplier for what it makes'],
    [/^ supplies your /, 'Supplies your '],
    [/^ has no importance or spend set, so it's scored as medium\./, 'No importance or spend set, so it counts as medium.'],
    [/^ has /, 'Has '],
  ];
  const hit = swaps.find(([re]) => re.test(rest));
  if (hit) return rest.replace(hit[0], hit[1]);
  const notes = /^ \(([^)]*)\)(.*)$/.exec(rest);
  if (!notes) return null; // the name alone, or a rating the row needs no line for
  rest = notes[1] + notes[2];
  if (/^you rated it \w+\.$/.test(rest)) return null;
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/** Label, value (right, tabular) and reason, per row: Likely, then Impact. */
export function Receipt({ rows, large = false }: { rows: readonly { label: string; value: string; reason: string }[]; large?: boolean }) {
  return (
    <div className={`rcpt${large ? ' lg' : ''}`}>
      {rows.map((x) => (
        <div className="rl" key={x.label}>
          <span>{x.label}</span>
          <span>{x.value}</span>
          <span title={x.reason}>{x.reason}</span>
        </div>
      ))}
    </div>
  );
}
