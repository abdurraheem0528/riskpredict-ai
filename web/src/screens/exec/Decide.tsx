// Deciding on a recommendation: Accept, or Decline with an optional reason, and Undo for 24
// hours. Used by the Overview's decision card and each row of the Brief's recommendations.
// Decisions are kept in this browser until the API stores an executive's decisions.
import { useEffect, useRef, useState } from 'react';
import { shortAgo } from './model';
import { DAY, canUndo, type DecisionState } from './overview';
import { Check, Clock, Cross } from './parts';

export function agoWords(iso: string): string {
  const t = shortAgo(iso);
  return /^\d+ s$/.test(t) ? 'just now' : `${t} ago`;
}

const stamp = (ms: number) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(ms));

export function DecisionActions({ id, state, due, onDecide, wide = true }: {
  id: string; state: DecisionState | undefined; due: string; onDecide: (v: DecisionState | null) => void; wide?: boolean;
}) {
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');
  const undoRef = useRef<HTMLButtonElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const acceptRef = useRef<HTMLButtonElement>(null);
  const acted = useRef(false);
  const now = Date.now();
  useEffect(() => { if (state && acted.current) undoRef.current?.focus(); }, [state]);
  useEffect(() => { if (declining) reasonRef.current?.focus(); }, [declining]);
  const act = (v: DecisionState | null) => {
    acted.current = true;
    onDecide(v);
    if (!v) setTimeout(() => acceptRef.current?.focus(), 0);
  };

  if (state) {
    const undoable = canUndo(state, now);
    return <>
      <p className="stl" role="status">{state.status === 'accepted' ? <Check /> : <Cross />}
        <span>{state.status === 'accepted' ? 'Accepted by you' : 'Declined by you'} {agoWords(new Date(state.at).toISOString())}.
          {state.status === 'declined' && state.reason ? ` Your reason: “${state.reason}”` : ''}
          {!undoable && ' The 24-hour undo has passed.'}</span>
      </p>
      {undoable && <div className="ra2"><button ref={undoRef} type="button" className="btn" onClick={() => act(null)}>Undo until {stamp(state.at + DAY)}</button></div>}
    </>;
  }
  if (declining)
    return <form onSubmit={(e) => { e.preventDefault(); act({ status: 'declined', at: Date.now(), reason: reason.trim() || undefined }); setDeclining(false); }}>
      <label className="fl" htmlFor={'reason-' + id}>Reason, optional</label>
      <textarea id={'reason-' + id} ref={reasonRef} className="ta" rows={3} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
      <div className={wide ? 'da' : 'ra2'}>
        <button type="submit" className={wide ? 'btn pri' : 'btn'}>Decline</button>
        <button type="button" className="btn" onClick={() => setDeclining(false)}>Cancel</button>
      </div>
    </form>;
  return <>
    <p className="stl"><Clock /><span>Under review. Decide by {due}.</span></p>
    <div className={wide ? 'da' : 'ra2'}>
      <button ref={acceptRef} type="button" className={wide ? 'btn pri' : 'btn'} onClick={() => act({ status: 'accepted', at: Date.now() })}>Accept</button>
      <button type="button" className="btn" onClick={() => setDeclining(true)}>Decline…</button>
    </div>
    {wide && <p className="dc">You can undo for 24 hours.</p>}
  </>;
}
