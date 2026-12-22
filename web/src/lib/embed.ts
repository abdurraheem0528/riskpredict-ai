// A page of the app shown beside the Agent's conversation: the same app in a same-origin frame, without the frame
// around it (App.tsx), talking to the Agent around it by postMessage. Both ends check the origin and the sender.

export const SIDE_FRAME = 'rp-side';

export type SideMessage =
  | { rp: 'side-ready' } // the page is drawn
  | { rp: 'side-at'; href: string } // where it is now
  | { rp: 'side-go'; href: string } // Agent to page: show this
  | { rp: 'side-close' } // Escape was pressed in the page
  | { rp: 'agent-go'; href: string }; // a link in the page leads back to the Agent

let found = false;
/** True in the frame beside the conversation. It stays true there: the frame's name survives reloads. */
export function embedded(): boolean {
  if (found) return true;
  if (typeof window === 'undefined' || window.parent === window) return false;
  found = window.name === SIDE_FRAME || new URLSearchParams(window.location.search).get('in') === 'agent';
  return found;
}
/** For tests only. */
export const __resetEmbed = () => { found = false; };

export const tell = (to: Window | null | undefined, message: SideMessage) => to?.postMessage(message, window.location.origin);
export const toAgent = (message: SideMessage) => tell(window.parent, message);

/** The message, if it is one of ours and came from `from`. */
export function heard(e: MessageEvent, from: Window | null | undefined): SideMessage | null {
  if (e.origin !== window.location.origin || !from || e.source !== from) return null;
  const data = e.data as Partial<SideMessage> | null;
  return data && typeof data === 'object' && typeof data.rp === 'string' ? (data as SideMessage) : null;
}
