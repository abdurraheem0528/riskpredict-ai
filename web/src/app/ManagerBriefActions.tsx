import { useCallback, useEffect, useRef, useState } from 'react';
import { useSession } from './Session';
import { useDismiss } from './TopBar';
import { useToast } from './Toast';
import { EXPORTS, FORMATS, exportFile } from './exportFile';
import { Icon } from '../ui/Icon';
import './rm-brief-actions.css';

/** "Export" in the toolbar of the Risk manager and Executive views: which document, and in what format. */
export function ExportMenu() {
  const { workspace } = useSession();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [doc, setDoc] = useState(EXPORTS[0]);
  const [format, setFormat] = useState(EXPORTS[0].formats[0]);
  const [status, setStatus] = useState<'idle' | 'busy' | 'failed'>('idle');
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => { setOpen(false); }, []);
  const box = useDismiss(open, close);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) first.current?.focus(); }, [open]);
  const finish = () => { close(); trigger.current?.focus(); };
  const busy = status === 'busy';
  const run = async () => {
    setStatus('busy');
    try {
      await exportFile(workspace.id, doc.kind, format);
      setStatus('idle');
      finish();
      toast({ text: `${doc.label} downloaded as ${FORMATS[format].label}` });
    } catch {
      setStatus('failed');
    }
  };
  return (
    <div className="rm-brief-control" ref={box}>
      <button ref={trigger} type="button" className="btn pri exp" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? 'rm-brief-export' : undefined}
        onClick={() => { setStatus((s) => (s === 'failed' ? 'idle' : s)); setOpen(!open); }}>Export</button>
      {open && <section className="rm-brief-popover" id="rm-brief-export" role="dialog" aria-labelledby="rm-export-heading"
        onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); finish(); } }}>
        <header><h2 id="rm-export-heading">Export</h2><button type="button" className="hib" aria-label="Close export" onClick={finish}><Icon name="close" /></button></header>
        <fieldset disabled={busy}><legend>Document</legend>
          {EXPORTS.map((option, i) => <label key={option.kind}>
            <input ref={i === 0 ? first : undefined} type="radio" name="rm-export-document" checked={doc === option} value={option.kind}
              onChange={() => { setDoc(option); setFormat(option.formats[0]); }} />
            <span><b>{option.label}</b><small>{option.about}</small></span>
          </label>)}
        </fieldset>
        <fieldset disabled={busy} className="rm-formats"><legend>Format</legend>
          {doc.formats.map((f) => <label key={f} title={FORMATS[f].use}>
            <input type="radio" name="rm-export-format" checked={format === f} value={f} onChange={() => setFormat(f)} /><span>{FORMATS[f].label}</span>
          </label>)}
        </fieldset>
        {status === 'failed' && <p role="alert">The file could not be made. Try again.</p>}
        <button type="button" className="btn pri" aria-busy={busy} disabled={busy} onClick={() => void run()}>
          {busy ? 'Making the file' : status === 'failed' ? 'Try again' : 'Download'}
        </button>
      </section>}
    </div>
  );
}

export function ManagerCopyLink() {
  const [manual, setManual] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const dismiss = useCallback(() => setManual(false), []);
  const box = useDismiss(manual, dismiss);
  useEffect(() => { if (manual) { field.current?.focus(); field.current?.select(); } }, [manual]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setManual(false);
      toast({ text: 'Link copied' });
    } catch {
      setManual(true);
    }
  };
  return (
    <div className="rm-brief-control" ref={box}>
      <button type="button" className="hib" aria-label="Copy a link to this page" title="Copy link" onClick={() => void copy()}><svg aria-hidden="true" focusable="false" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M10 13.5a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 1 0-6.4-6.4l-1.5 1.5m2.5 5a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 1 0 6.4 6.4l1.5-1.5" /></svg></button>
      {manual && <section className="rm-brief-popover" role="dialog" aria-label="Copy link">
        <p>Copy this link manually.</p><input className="inp" aria-label="Page link" ref={field} value={window.location.href} readOnly />
      </section>}
    </div>
  );
}
