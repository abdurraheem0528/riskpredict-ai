// An email to a supplier: written here, sent from the person's own mail app. Typing is saved once it pauses. Nothing on
// this screen sends anything, and nothing says it did.
import { useEffect, useRef, useState } from 'react';
import { useToast } from '../../../app/Toast';
import { useScreen, useEmailEdit, type Screen } from '../api';
import { Btn, Field, FormError, useGrow } from './kit';
import './live.css';

type Email = NonNullable<Screen['email']>;
const words = (e: { subject: string; body: string }) => `Subject: ${e.subject}\n\n${e.body}`;

function useCopy() {
  const toast = useToast();
  return async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast({ text: 'Copied' });
    } catch {
      toast({ text: 'Select the text to copy it' });
    }
  };
}
const openMail = (link: string) => { window.location.href = link; };

export function EmailDraft({ ws, id, email, fixed }: { ws: string; id: string; email: Email; fixed?: boolean }) {
  const edit = useEmailEdit(ws, id);
  const copy = useCopy();
  const toast = useToast();
  const [typed, setTyped] = useState<{ to?: string; subject?: string; body?: string }>({});
  const area = useRef<HTMLTextAreaElement>(null);
  const later = useRef<ReturnType<typeof setTimeout>>(undefined);
  const now = { to: typed.to ?? email.to, subject: typed.subject ?? email.subject, body: typed.body ?? email.body };
  useGrow(area, now.body, 40);
  const latest = useRef(typed);
  latest.current = typed;
  /** Saves what was typed, if anything; the draft as it then is, or null when it was not accepted. */
  const save = async (): Promise<Email | null> => {
    clearTimeout(later.current);
    const mine = latest.current;
    const given = Object.fromEntries(Object.entries(mine).filter(([k, v]) => v.trim() !== email[k as keyof typeof mine]));
    if (!Object.keys(given).length) return email;
    if (given.subject === '' || given.body?.trim() === '') return null;
    try {
      const out = await edit.mutateAsync(given);
      // What was typed since stays; the rest is the saved draft.
      setTyped((t) => Object.fromEntries(Object.entries(t).filter(([k, v]) => v !== mine[k as keyof typeof mine])));
      return out.email;
    } catch {
      return null;
    }
  };
  const type = (part: Partial<typeof now>) => {
    setTyped((t) => ({ ...t, ...part }));
    edit.reset();
    clearTimeout(later.current);
    if (part.to === undefined) later.current = setTimeout(() => void save(), 1500); // an address is saved when it is finished
  };
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => () => { clearTimeout(later.current); void saveRef.current(); }, []);
  const send = async () => {
    const e = await save();
    if (!e) return;
    if (e.cut) toast({ text: 'The email is too long for a link, so your mail app gets the first part. Copy the text for the rest.' });
    openMail(e.mailto);
  };
  const missing = !now.subject.trim() || !now.body.trim();
  return (
    <div className="lv-mail">
      <Field label="To" hint={email.to ? email.address_from ?? undefined : `${email.note}. Type one, or add it in your mail app.`}>{(p) => <input {...p} className="ak-input" type="email" dir="ltr" value={now.to} readOnly={fixed} maxLength={254} autoComplete="off" placeholder="name@company.com" onChange={(e) => type({ to: e.target.value })} onBlur={() => void save()} />}</Field>
      <Field label="Subject">{(p) => <input {...p} className="ak-input" type="text" dir="auto" value={now.subject} readOnly={fixed} maxLength={200} onChange={(e) => type({ subject: e.target.value })} onBlur={() => void save()} />}</Field>
      <Field label="Email">{(p) => <textarea {...p} ref={area} className="ak-input" dir="auto" rows={8} value={now.body} readOnly={fixed} maxLength={6000} onChange={(e) => type({ body: e.target.value })} onBlur={() => void save()} />}</Field>
      {missing && <p className="lv-was" role="alert">An email needs a subject and some words.</p>}
      {edit.isError && <FormError error={edit.error} />}
      <div className="ak-acts">
        <Btn pri busy={edit.isPending} disabled={missing} onClick={() => void send()}>Open in your mail app</Btn>
        <Btn icon="copy" onClick={() => void copy(words(now))}>Copy</Btn>
        <p className="lv-was">RiskPredict never sends it. You do.</p>
      </div>
    </div>
  );
}

/** The draft on its card in a conversation: to read, copy or open, with the rest one click away. */
export function EmailInCard({ ws, id, version }: { ws: string; id: string; version: number }) {
  const found = useScreen(ws, id, version);
  const copy = useCopy();
  const e = found.data?.email;
  if (!e) return null;
  return (
    <div className="gc-mail">
      <p><span>To</span>{e.to || e.note}</p>
      <p dir="auto"><b>{e.subject}</b></p>
      <div dir="auto" className="gc-words" tabIndex={0} role="group" aria-label="The email">{e.body}</div>
      <div className="gc-acts">
        <button type="button" className="gc-btn gc-pri" onClick={() => openMail(e.mailto)}>Open in your mail app</button>
        <button type="button" className="gc-btn" onClick={() => void copy(words(e))}>Copy</button>
      </div>
      {e.cut && <p><span>It is too long for a link: your mail app gets the first part. Copy the text for the rest.</span></p>}
    </div>
  );
}
