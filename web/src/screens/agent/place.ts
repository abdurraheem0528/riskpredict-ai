// Where the person is in the Agent. It is always in the address, so refresh, Back and a copied link work:
// /agent a new chat, ?chat=<id>, ?view=tasks|documents|memory|channels|activity (&id=), ?channel=<id>.
const VIEWS = ['tasks', 'documents', 'memory', 'channels', 'activity'] as const;
export type ViewName = (typeof VIEWS)[number];
export type Place = { at: 'chat'; id: string | null } | { at: 'view'; name: ViewName } | { at: 'channel'; id: string };

export function placeOf(query: URLSearchParams): Place {
  const channel = query.get('channel');
  if (channel) return { at: 'channel', id: channel };
  const name = VIEWS.find((v) => v === query.get('view'));
  return name ? { at: 'view', name } : { at: 'chat', id: query.get('chat') || null };
}

export const chatTo = (id: string | null) => (id ? `/agent?chat=${encodeURIComponent(id)}` : '/agent');
export const viewTo = (name: ViewName) => `/agent?view=${name}`;
export const channelTo = (id: string) => `/agent?channel=${encodeURIComponent(id)}`;

/** Where the person left the Agent, so the switch between the views comes back to it. */
let last: { who: string; href: string } | null = null;
export function rememberPlace(user: string, ws: string, href: string) {
  last = { who: `${user}:${ws}`, href };
}
export const lastPlace = (user: string, ws: string) => (last?.who === `${user}:${ws}` ? last.href : '/agent');
