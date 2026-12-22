// The parts of a document, by hand: move, remove, add, shorter or fuller, rename, and the person's
// own words. Every action is one change and one new version; typing is saved once it pauses.
import { useEffect, useRef, useState } from 'react';
import { errorText } from '../../../api/errors';
import type { S } from '../../../api/queries';
import type { DocDetail, useDocumentEdits } from '../api';
import { Btn, MenuButton, Sym, useGrow, type MenuItem } from './kit';

type Part = S['AgentPart'];
type Change = S['AgentPartChange'];

export function DocEdit({ d, edits }: { d: DocDetail; edits: ReturnType<typeof useDocumentEdits> }) {
  const [dragged, setDragged] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const shown = d.parts.filter((p) => !p.removed);
  const run = (...changes: Change[]) => edits.change.mutate(changes);
  const move = (p: Part, to: number) => {
    if (!p.fixed && to >= 1 && to <= shown.length && shown[to - 1] !== p) run({ do: 'move', part: p.id, to });
  };
  const failed = edits.change.error ?? edits.restore.error;
  const said = edits.change.data?.not_done.join(' ');
  const adds: MenuItem[] = d.add.map((a) => ({
    label: a.name,
    run: () => run(a.type === 'text' ? { do: 'add', add: 'text', title: 'Note', text: 'Write here.' } : { do: 'add', add: a.type }),
  }));
  const menu = (p: Part, at: number): MenuItem[] => p.removed ? [{ label: 'Put back', run: () => run({ do: 'restore', part: p.id }) }] : [
    ...(p.fixed ? [] : [
      { label: 'Move up', off: at <= 1 || shown[at - 2]?.fixed, run: () => move(p, at - 1) },
      { label: 'Move down', off: at >= shown.length, run: () => move(p, at + 1) },
      { label: 'Rename', run: () => setRenaming(p.id) },
    ]),
    ...(p.can_shorten ? [{ label: 'Make it shorter', line: true, run: () => run({ do: 'shorter', part: p.id }) }] : []),
    ...(p.can_fill ? [{ label: 'Make it fuller', run: () => run({ do: 'fuller', part: p.id }) }] : []),
    ...(p.rows ? [
      { label: 'Show more rows', off: p.rows.value >= p.rows.max, run: () => run({ do: 'rows', part: p.id, rows: Math.min(p.rows!.max, p.rows!.value + 3) }) },
      { label: 'Show fewer rows', off: p.rows.value <= p.rows.min, run: () => run({ do: 'rows', part: p.id, rows: Math.max(p.rows!.min, p.rows!.value - 3) }) },
    ] : []),
    ...(p.fixed ? [] : [{ label: 'Remove', line: true, danger: true, run: () => run({ do: 'remove', part: p.id }) }]),
  ];
  return (
    <div className="dparts">
      <div className="dbar">
        <Btn disabled={d.versions.length < 2 || edits.restore.isPending} onClick={() => edits.restore.mutate(null)}>Undo</Btn>
        <MenuButton label="Add a part" className="btn ak-btn" items={adds} disabled={!adds.length}><Sym name="plus" size={16} pen={1.9} />Add</MenuButton>
      </div>
      {d.look_differs && <p className="dsay">The company look has changed. <button type="button" className="lnk" onClick={() => run({ do: 'look' })}>Apply it</button></p>}
      <p className="dsay" role="status">{failed ? errorText(failed) : said}</p>
      <ol>
        {d.parts.map((p) => {
          const at = shown.indexOf(p) + 1;
          return (
            <li key={p.id} className={p.removed ? 'off' : undefined} draggable={!p.removed && !p.fixed && renaming !== p.id && p.type !== 'text'}
              onDragStart={(e) => { setDragged(p.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', p.id); }}
              onDragEnd={() => setDragged(null)}
              onDragOver={(e) => { if (dragged && !p.removed && !p.fixed) e.preventDefault(); }}
              onDrop={(e) => { e.preventDefault(); const from = d.parts.find((x) => x.id === dragged); if (from && at) move(from, at); setDragged(null); }}>
              <div className="dline">
                <span className="dn" aria-hidden="true">{p.number ?? ''}</span>
                <span className="dw">
                  {renaming === p.id
                    ? <Typed label={`Heading of ${p.name}`} value={p.title ?? p.heading ?? p.name} max={120} focus onSave={(title) => { if (title !== (p.title ?? p.heading ?? p.name)) run({ do: 'rename', part: p.id, title }); }} onDone={() => setRenaming(null)} />
                    : <b>{p.name}</b>}
                  <small>{p.removed ? 'Removed' : p.empty ? 'Nothing to show yet' : p.type !== 'text' ? p.heading : 'In your words'}</small>
                </span>
                <MenuButton label={`Change ${p.name}`} items={menu(p, at)} />
              </div>
              {p.type === 'text' && !p.removed && (
                <div className="dtext">
                  <Typed label="Heading" value={p.title ?? ''} max={120} onSave={(title) => title && run({ do: 'set_text', part: p.id, title })} />
                  <Typed label="Text" area value={p.text ?? ''} max={4000} onSave={(text) => text && run({ do: 'set_text', part: p.id, text })} />
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** A box that saves what was typed when it pauses or is left: one version for a burst, not one a letter. */
function Typed({ label, value, max, area, focus, onSave, onDone }: { label: string; value: string; max: number; area?: boolean; focus?: boolean; onSave: (v: string) => void; onDone?: () => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const line = useRef<HTMLInputElement>(null);
  const pending = useRef<ReturnType<typeof setTimeout>>(undefined);
  const now = typed ?? value;
  useGrow(box, now);
  useEffect(() => { if (focus) (line.current ?? box.current)?.select(); }, [focus]);
  useEffect(() => () => clearTimeout(pending.current), []);
  const save = (v: string) => { clearTimeout(pending.current); if (v.trim() !== value.trim()) onSave(v.trim()); };
  const type = (v: string) => {
    setTyped(v);
    clearTimeout(pending.current);
    // A rename is one short line: it saves on Enter or on leaving.
    if (!onDone) pending.current = setTimeout(() => save(v), 1200);
  };
  const leave = () => { if (typed !== null) save(typed); setTyped(null); onDone?.(); };
  return area
    ? <textarea ref={box} className="ak-input" aria-label={label} rows={3} maxLength={max} value={now} onChange={(e) => type(e.target.value)} onBlur={leave} />
    : <input ref={line} className="ak-input" type="text" aria-label={label} maxLength={max} value={now} onChange={(e) => type(e.target.value)} onBlur={leave}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.stopPropagation(); setTyped(null); onDone?.(); } }} />;
}
