// Status and severity marks for the Risk manager's page boards (design/rm/RM-Compliance*.dc.html,
// RM-Admin*.dc.html). Shape carries the meaning as well as colour: octagon critical, triangle
// high, filled circle medium, ring low, clock ring waiting, green tick done.
import type { ReactNode } from 'react';

export type SevKind = 'crit' | 'high' | 'med' | 'low' | 'wait' | 'ok' | 'off' | 'stop';

export function Sev({ kind, size }: { kind: SevKind; size?: number }) {
  const s = size ?? (kind === 'crit' || kind === 'high' ? 16 : 14);
  const common = { className: 'p-sev', width: s, height: s, viewBox: '0 0 20 20', 'aria-hidden': true } as const;
  switch (kind) {
    case 'crit':
      return (
        <svg {...common}>
          <path d="M7 2.5h6l4.5 4.5v6L13 17.5H7L2.5 13V7z" fill="#FF4245" />
          <path d="M10 6.2v4.6M10 13.4h.01" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );
    case 'high':
      return (
        <svg {...common}>
          <path d="M10 2.6l8 14H2z" fill="#FF9230" stroke="#FF9230" strokeWidth="1.5" strokeLinejoin="round" />
          <path d="M10 7.6v3.8M10 14h.01" stroke="#1c1c1e" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );
    case 'med':
      return (
        <svg {...common}>
          <circle cx="10" cy="10" r="7.5" fill="#FFD60A" />
          <path d="M6.6 10h6.8" stroke="#1c1c1e" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );
    case 'low':
      return (
        <svg {...common}>
          <circle cx="10" cy="10" r="6.8" fill="none" stroke="#8E8E93" strokeWidth="1.8" />
        </svg>
      );
    case 'wait':
      return (
        <svg {...common}>
          <circle cx="10" cy="10" r="6.8" fill="none" stroke="rgba(235,235,245,.78)" strokeWidth="1.8" />
          <path d="M10 6.4V10l2.4 1.5" fill="none" stroke="rgba(235,235,245,.78)" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      );
    case 'ok':
      return (
        <svg {...common}>
          <circle cx="10" cy="10" r="7.5" fill="#30D158" />
          <path d="M6.6 10.3l2.4 2.4 4.4-4.8" fill="none" stroke="#1c1c1e" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'off':
      return (
        <svg {...common} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <circle cx="10" cy="10" r="7.5" />
          <path d="M10 6v4.3l2.8 1.7" />
        </svg>
      );
    case 'stop':
      return (
        <svg {...common} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <circle cx="10" cy="10" r="7.5" />
          <path d="M5 15L15 5" />
        </svg>
      );
  }
}

/** A status word with its mark, as `.st` on the boards. `mut` dims the word. */
export function St({ kind, children, mut }: { kind: SevKind; children: ReactNode; mut?: boolean }) {
  return (
    <span className={mut ? 'p-st mut' : 'p-st'}>
      <Sev kind={kind} />
      {children}
    </span>
  );
}

/** The 0–100 risk score bands used across the app. */
export function scoreKind(score: number): SevKind {
  if (score >= 80) return 'crit';
  if (score >= 60) return 'high';
  if (score >= 40) return 'med';
  return 'low';
}

export const SCORE_LEVEL: Record<SevKind, string> = {
  crit: 'Critical', high: 'High', med: 'Medium', low: 'Low', wait: 'Under review', ok: 'Done', off: 'Off', stop: 'Stopped',
};
