import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useSession } from './Session';
import { useDismiss } from './TopBar';
import { useToast } from './Toast';
import { exportManagerBrief, type ManagerExportFormat } from './exportBrief';
import { Icon } from '../ui/Icon';
import './rm-brief-actions.css';

const formats: { value: ManagerExportFormat; label: string; description: string }[] = [
  { value: 'pdf', label: 'PDF', description: 'Print or save this brief as a PDF' },
  { value: 'csv', label: 'CSV', description: 'Top risks as a spreadsheet' },
  { value: 'slides', label: 'Slides', description: 'A standalone HTML presentation for a meeting' },
];

export function ManagerExport() {
  const { workspace } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<ManagerExportFormat>('pdf');
  const [status, setStatus] = useState<'idle' | 'busy' | 'failed'>('idle');
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => { setOpen(false); }, []);
  const box = useDismiss(open, close);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) first.current?.focus(); }, [open]);
  const finish = () => { close(); trigger.current?.focus(); };
  const run = async () => {
    setStatus('busy');
    try {
      await exportManagerBrief(qc, workspace.id, workspace.name, format);
      setStatus('idle');
      finish();
      if (format !== 'pdf') toast({ text: 'Download started' });
    } catch {
      setStatus('failed');
    }
  };
  return (
    <div className="rm-brief-control" ref={box}>
      <button ref={trigger} type="button" className="btn pri exp" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? 'rm-brief-export' : undefined}
        onClick={() => setOpen(!open)}>{status === 'failed' && !open ? 'Try again' : 'Export brief'}</button>
      {open && <section className="rm-brief-popover" id="rm-brief-export" role="dialog" aria-labelledby="rm-export-heading"
        onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); finish(); } }}>
        <header><h2 id="rm-export-heading">Export brief</h2><button type="button" className="hib" aria-label="Close export" onClick={finish}><Icon name="close" /></button></header>
        <p>Today’s brief for {workspace.name}, ready to share on your terms.</p>
        <div className="rm-included"><b>What is included</b><ul><li>The briefing headline and summary</li><li>Top risks, with scores out of 100</li><li>Where the scores come from</li></ul></div>
        <fieldset disabled={status === 'busy'}><legend>File format</legend>
          {formats.map((option, i) => <label key={option.value}>
            <input ref={i === 0 ? first : undefined} type="radio" name="rm-brief-format" checked={format === option.value} value={option.value} onChange={() => setFormat(option.value)} />
            <span><b>{option.label}</b><small>{option.description}</small></span>
          </label>)}
        </fieldset>
        {status === 'failed' && <p role="alert">The brief did not load. Try again.</p>}
        <button type="button" className="btn pri" aria-busy={status === 'busy'} disabled={status === 'busy'} onClick={() => void run()}>
          {status === 'busy' ? 'Preparing brief' : status === 'failed' ? 'Try again' : format === 'pdf' ? 'Print / save PDF' : 'Download'}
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
