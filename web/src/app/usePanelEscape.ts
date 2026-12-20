import { useEffect } from 'react';

// A menu or dialog above the page owns Escape until it closes.
export function usePanelEscape(enabled: boolean, close: () => void) {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.repeat) return;
      // Google Picker keeps its dialog in the document with display:none after selection.
      const overlays = document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"], [aria-haspopup][aria-expanded="true"]');
      for (const overlay of overlays) {
        if (overlay.closest('[hidden], [aria-hidden="true"]')) continue;
        const style = getComputedStyle(overlay);
        if (style.display !== 'none' && style.visibility !== 'hidden' && overlay.checkVisibility?.() !== false) return;
      }
      event.preventDefault();
      close();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [enabled, close]);
}
