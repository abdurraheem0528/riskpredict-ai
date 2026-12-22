// The company look, saving a template, and looking after one's own templates.
import { useRef, useState } from 'react';
import { useToast } from '../../../app/Toast';
import type { S } from '../../../api/queries';
import { useLook, useLookActions, useTemplateActions, useTemplates, type Doc } from '../api';
import { Btn, Field, FormError, Sheet, Spin, Switch, Trouble } from './kit';
import './docedit.css';

export function SaveTemplateSheet({ ws, d, onClose }: { ws: string; d: Doc; onClose: () => void }) {
  const toast = useToast();
  const { save } = useTemplateActions(ws);
  const [name, setName] = useState(d.title);
  const [shared, setShared] = useState(false);
  const go = () => name.trim() && save.mutate({ document_id: d.id, name: name.trim(), shared }, { onSuccess: (t) => { toast({ text: `Saved the template “${t.name}”` }); onClose(); } });
  return (
    <Sheet title="Save as template" onClose={onClose} busy={save.isPending} foot={<><Btn onClick={onClose}>Cancel</Btn><Btn pri busy={save.isPending} disabled={!name.trim()} onClick={go}>Save</Btn></>}>
      <Field label="Name" hint="It keeps the parts and your own words, not the data.">{(p) => <input {...p} data-first className="ak-input" type="text" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') go(); }} />}</Field>
      <div className="dswitch"><span>Share with the team</span><Switch label="Share with the team" on={shared} onChange={setShared} /></div>
      {save.isError && !save.isPending && <FormError error={save.error} />}
    </Sheet>
  );
}

export function TemplatesSheet({ ws, onClose }: { ws: string; onClose: () => void }) {
  const list = useTemplates(ws);
  const act = useTemplateActions(ws);
  const mine = list.data?.items.filter((t) => t.mine) ?? [];
  const error = act.update.error ?? act.remove.error;
  return (
    <Sheet title="Your templates" onClose={onClose} foot={<Btn pri onClick={onClose}>Done</Btn>}>
      {!mine.length && <p>You have no templates. Save a document as one from its menu.</p>}
      {mine.map((t) => (
        <div key={t.id} className="dtpl">
          <input className="ak-input" type="text" aria-label={`Name of ${t.name}`} defaultValue={t.name} maxLength={80}
            onBlur={(e) => { const name = e.target.value.trim(); if (name && name !== t.name) act.update.mutate({ id: t.id, name }); }} />
          <small>{t.parts.join(', ')}</small>
          <div className="dswitch"><span>Shared with the team</span><Switch label={`Share ${t.name} with the team`} on={t.shared} onChange={(shared) => act.update.mutate({ id: t.id, shared })} /></div>
          <Btn danger busy={act.remove.isPending && act.remove.variables === t.id} onClick={() => act.remove.mutate(t.id)}>Delete</Btn>
        </div>
      ))}
      {error && <FormError error={error} />}
    </Sheet>
  );
}

export function LookSheet({ ws, onClose }: { ws: string; onClose: () => void }) {
  const look = useLook(ws);
  if (look.data) return <LookForm ws={ws} look={look.data} onClose={onClose} />;
  return <Sheet title="Company look" onClose={onClose}>{look.isError ? <Trouble error={look.error} retry={() => void look.refetch()} title="The company look did not load" /> : <p role="status"><Spin size={16} /> Loading</p>}</Sheet>;
}

/** Whether a colour can be read as text on white (the server refuses the others and says which would do). */
function pale(hex: string): boolean {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) < 4.5;
}

function LookForm({ ws, look, onClose }: { ws: string; look: S['AgentLook']; onClose: () => void }) {
  const { save, remove } = useLookActions(ws);
  const [name, setName] = useState(look.name ?? '');
  const [accent, setAccent] = useState(look.accent ?? '');
  const [logo, setLogo] = useState<string | null>(look.logo);
  const [wrong, setWrong] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const hex = /^#?[0-9a-f]{6}$/i.test(accent.trim()) ? `#${accent.trim().replace('#', '')}` : null;
  const colourError = accent.trim() && !hex ? 'Write it as six figures, like #1B7F4D.' : hex && pale(hex) ? 'Too pale to read on white. Choose a darker one.' : null;
  const change: S['AgentLookInput'] = {
    ...(name.trim() !== (look.name ?? '') ? { name: name.trim() || null } : {}),
    ...((hex?.toUpperCase() ?? null) !== look.accent ? { accent: hex } : {}),
    ...(logo !== look.logo ? { logo } : {}),
  };
  const dirty = Object.keys(change).length > 0;
  const pick = (f: File | undefined) => {
    if (!f) return;
    if (!['image/png', 'image/jpeg'].includes(f.type) || f.size > 512 * 1024) return setWrong('Choose a PNG or JPEG of 512 KB or less.');
    setWrong('');
    const read = new FileReader();
    read.onload = () => setLogo(String(read.result));
    read.readAsDataURL(f);
  };
  return (
    <Sheet title="Company look" sub={look.can_edit ? 'On every new document in this workspace.' : 'A workspace admin sets this.'} onClose={onClose} busy={save.isPending}
      foot={look.can_edit ? <>
        {(look.name || look.accent || look.logo) && <Btn busy={remove.isPending} onClick={() => remove.mutate(undefined, { onSuccess: onClose })}>Remove</Btn>}
        <Btn onClick={onClose}>Cancel</Btn>
        <Btn pri busy={save.isPending} disabled={!dirty || !!colourError} onClick={() => save.mutate(change, { onSuccess: onClose })}>Save</Btn>
      </> : <Btn pri onClick={onClose}>Done</Btn>}>
      <div className="dsample" aria-label="Sample of a document" role="img">
        {logo && <img src={logo} alt="" />}
        <b>Board risk update</b>
        <span>{name.trim() || look.company}</span>
        <i style={{ background: hex && !colourError ? hex : '#1d1d1f' }} />
      </div>
      {look.can_edit && <>
        <Field label="Name to print">{(p) => <input {...p} className="ak-input" type="text" value={name} maxLength={80} placeholder={look.company} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label="Accent colour" error={colourError}>{(p) => <input {...p} className="ak-input" type="text" value={accent} maxLength={7} placeholder="#1B7F4D" spellCheck={false} onChange={(e) => setAccent(e.target.value)} />}</Field>
        <div className="dlogo">
          <input ref={file} type="file" accept="image/png,image/jpeg" hidden onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
          <Btn onClick={() => file.current?.click()}>{logo ? 'Change the logo' : 'Add a logo'}</Btn>
          {logo && <Btn onClick={() => setLogo(null)}>Take the logo off</Btn>}
        </div>
        {wrong && <p className="dsay" role="alert">{wrong}</p>}
      </>}
      {(save.isError || remove.isError) && <FormError error={save.error ?? remove.error} />}
    </Sheet>
  );
}
