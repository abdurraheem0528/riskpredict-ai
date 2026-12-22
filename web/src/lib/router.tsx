// A small History API router: the dashboard has eight routes and no nested layouts.
import { useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from 'react';
import { withTransition } from '../live/transitions';
import { embedded, toAgent } from './embed';

const EVT = 'rp:navigate';
const snapshot = () => window.location.pathname + window.location.search;

// One set of listeners and one popstate handler, so Back and Forward can run the screen
// change inside a single view transition (src/live/transitions.ts).
const listeners = new Set<() => void>();
let shown = typeof window === 'undefined' ? '' : snapshot();
const notify = () => {
  shown = snapshot();
  for (const l of [...listeners]) l();
};
let wired = false;
function wire() {
  if (wired) return;
  wired = true;
  window.addEventListener('popstate', () => {
    replaceAlias();
    withTransition(shown, snapshot(), notify);
  });
  window.addEventListener(EVT, notify);
}
const subscribe = (l: () => void) => {
  wire();
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/**
 * Other addresses for a route. The nav calls the Connect screen "Sources", so `/sources`
 * opens it too, and `/overview` opens the dashboard (Cloudflare Pages redirects it too). `/risks` and `/register` are both the Risks list.
 */
export const DASHBOARD_PATH = '/dashboard';

// Existing app navigation to `/` still points to the dashboard. The public landing page
// is a separate document, outside the app router.
export const ALIASES: Record<string, string> = {
  '/': DASHBOARD_PATH,
  '/sources': '/connect',
  '/overview': DASHBOARD_PATH,
};

/** `/sources?x=1` → `/connect?x=1`, `/register/` → `/register`; anything else unchanged. */
export function canonical(href: string): string {
  const m = /^([^?#]*)(.*)$/.exec(href)!;
  const path = m[1].length > 1 ? m[1].replace(/\/+$/, '') || '/' : m[1];
  return (ALIASES[path] ?? path) + m[2];
}

function replaceAlias() {
  if (typeof window === 'undefined') return;
  const { pathname, search, hash } = window.location;
  const to = canonical(pathname);
  if (to !== pathname) window.history.replaceState(window.history.state, '', to + search + hash);
}
// An alias typed or bookmarked is replaced before the first render.
replaceAlias();

// Executive uses the same authenticated tools and IDs. Keep its navigation
// context in the URL, including on refresh and browser history traversal.
export function executivePath(path: string, query: URLSearchParams) {
  return path === '/executive' || (query.get('view') === 'executive' &&
    /^\/(register|risks|scenarios|connect|sources|admin|compliance)(\/|$)/.test(path));
}

/** The Agent (/agent) belongs to neither view: pages opened from it open in the Executive one for people who only have that. */
let agentOpensExecutive = false;
export function openFromAgent(executive: boolean) {
  agentOpensExecutive = executive;
}

export function destination(href: string) {
  if (typeof window === 'undefined') return canonical(href);
  const agent = location.pathname === '/agent';
  if (agent && href === '/') return '/agent';
  if (agent ? !agentOpensExecutive : !executivePath(location.pathname, new URLSearchParams(location.search))) return canonical(href);
  if (href === '/') return '/executive';
  const url = new URL(canonical(href), location.origin);
  if (/^\/(register|risks|scenarios|connect|sources|admin|compliance)(\/|$)/.test(url.pathname)) {
    url.searchParams.set('view', 'executive');
    return url.pathname + url.search + url.hash;
  }
  return canonical(href);
}

export function navigate(href: string, opts: { replace?: boolean; keepState?: boolean } = {}) {
  const to = destination(href);
  // Beside the Agent's conversation: the Agent's own places open around the page, not inside it, and moving about
  // adds nothing to the history, so Back leaves the panel as a whole.
  if (embedded()) {
    if (/^\/agent(\?|#|$)/.test(to)) return toAgent({ rp: 'agent-go', href: to });
    opts = { ...opts, replace: true };
  }
  const from = snapshot();
  if (to === from) return;
  // List ↔ risk morphs the title and slides the sheet; anything else swaps at once.
  withTransition(from, to, () => {
    if (opts.replace) window.history.replaceState(opts.keepState ? window.history.state : null, '', to);
    else window.history.pushState(null, '', to);
    window.dispatchEvent(new Event(EVT));
  });
}

export function useLocation() {
  const href = useSyncExternalStore(subscribe, snapshot, snapshot);
  const url = new URL(href, 'http://x');
  return { path: canonical(url.pathname), query: url.searchParams, href };
}

/** Match `/risks/:id` style patterns. */
export function match(pattern: string, path: string): Record<string, string> | null {
  const p = pattern.split('/').filter(Boolean);
  const s = path.split('/').filter(Boolean);
  if (p.length !== s.length) return null;
  const out: Record<string, string> = {};
  for (let i = 0; i < p.length; i++) {
    if (p[i].startsWith(':')) out[p[i].slice(1)] = decodeURIComponent(s[i]);
    else if (p[i] !== s[i]) return null;
  }
  return out;
}

export function Link({ to, onClick, ...rest }: { to: string } & AnchorHTMLAttributes<HTMLAnchorElement>) {
  const go = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(to);
  };
  return <a href={destination(to)} onClick={go} {...rest} />;
}
