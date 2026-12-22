// The page's end of the panel beside the Agent's conversation (lib/embed.ts): the page without the app's frame,
// which says when it is drawn and where it is, and goes where the Agent asks.
import { useEffect, useState, type ReactNode } from 'react';
import { heard, toAgent } from '../../lib/embed';
import { navigate, useLocation } from '../../lib/router';
import { ExecutiveFrame } from '../exec/Frame';
import './embedded.css';

const OVERLAY = '[role="dialog"], [role="menu"], [role="listbox"], .scrim, .rm-key-scrim';

export function EmbeddedPage({ executive, children }: { executive: boolean; children: ReactNode }) {
  const { href } = useLocation();
  const [visit, setVisit] = useState(0); // a page the Agent asks for starts afresh, the map behind it stays

  useEffect(() => {
    const message = (e: MessageEvent) => {
      const m = heard(e, window.parent);
      if (m?.rp !== 'side-go') return;
      setVisit((n) => n + 1);
      navigate(m.href, { replace: true });
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector(OVERLAY)) return;
      if ((e.target as Element | null)?.closest?.('input, textarea, select')) return;
      toAgent({ rp: 'side-close' });
    };
    window.addEventListener('message', message);
    window.addEventListener('keydown', key);
    toAgent({ rp: 'side-ready' });
    return () => { window.removeEventListener('message', message); window.removeEventListener('keydown', key); };
  }, []);
  useEffect(() => toAgent({ rp: 'side-at', href }), [href]);

  return <ExecutiveFrame key={visit} bare mode={executive ? 'executive' : 'manager'} onJump={() => undefined}>{children}</ExecutiveFrame>;
}
