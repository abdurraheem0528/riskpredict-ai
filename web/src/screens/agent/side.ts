// What is open beside the conversation. It is in the address (&side=doc.<id> or &side=page.<path>), so refresh,
// Back and a copied link work. A copied link is someone else's text: only the app's own pages are ever shown.
import { createContext } from 'react';
import { canonical } from '../../lib/router';

export type Side = { kind: 'doc'; id: string } | { kind: 'page'; path: string };

const PAGE = /^\/(dashboard|register|risks(\/[\w-]+)?|connect|sources\/[\w-]+\/confirm|compliance|scenarios|executive|admin)$/;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The page an address of this app means, or null for anything else (the Agent itself, sign-in, another site). */
export function pagePath(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href, window.location.origin);
  } catch {
    return null;
  }
  if (url.origin !== window.location.origin) return null;
  const path = canonical(url.pathname);
  if (!PAGE.test(path)) return null;
  url.searchParams.delete('in');
  const query = url.searchParams.toString();
  return path + (query ? `?${query}` : '');
}

export function sideOf(query: URLSearchParams): Side | null {
  const value = query.get('side') ?? '';
  if (value.startsWith('doc.')) return ID.test(value.slice(4)) ? { kind: 'doc', id: value.slice(4) } : null;
  if (!value.startsWith('page.')) return null;
  const path = pagePath(value.slice(5));
  return path ? { kind: 'page', path } : null;
}

export const sideKey = (side: Side) => (side.kind === 'doc' ? `doc.${side.id}` : `page.${side.path}`);

/** The same Agent address with this beside it, or with nothing beside it. */
export function withSide(href: string, side: Side | null): string {
  const url = new URL(href, 'http://x');
  if (side) url.searchParams.set('side', sideKey(side));
  else url.searchParams.delete('side');
  const query = url.searchParams.toString();
  return url.pathname + (query ? `?${query}` : '');
}

/** What a link would open beside the conversation; null when it is followed as usual. `documents` also opens a
 * document there, which is right from a conversation and wrong from the list of documents. */
export function sideOfLink(href: string, documents: boolean): Side | null {
  const url = new URL(href, window.location.origin);
  if (url.origin !== window.location.origin) return null;
  if (url.pathname === '/agent') {
    const id = url.searchParams.get('id') ?? '';
    return documents && url.searchParams.get('view') === 'documents' && ID.test(id) ? { kind: 'doc', id } : null;
  }
  const path = pagePath(href);
  return path ? { kind: 'page', path } : null;
}

const TITLES: [RegExp, string][] = [
  [/^\/dashboard/, 'Map'], [/^\/register/, 'Risks'], [/^\/risks\//, 'Risk'], [/^\/(connect|sources)/, 'Sources'],
  [/^\/compliance/, 'Compliance'], [/^\/scenarios/, 'Scenarios'], [/^\/executive\?.*panel=brief/, 'Executive brief'],
  [/^\/executive/, 'Overview'], [/^\/admin/, 'Admin'],
];
export const sideTitle = (side: Side) => (side.kind === 'doc' ? 'Document' : TITLES.find(([re]) => re.test(side.path))?.[1] ?? 'Page');

/** Cards ask this to say what is already showing beside them. */
export const ShownContext = createContext<(to: string) => boolean>(() => false);
