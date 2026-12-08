// "What I watch": opened from the chat header's menu and from the account menu.
import { useSyncExternalStore } from 'react';

let open = false;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
export const openInterests = () => {
  open = true;
  emit();
};
export const closeInterests = () => {
  open = false;
  emit();
};
export function useInterestsOpen(): boolean {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => open,
    () => false,
  );
}
