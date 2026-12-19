import { useEffect, useId, useRef, useState } from 'react';
import { Icon } from '../ui/Icon';
import { DASHBOARD_PATH, navigate } from '../lib/router';
import './rm-workspace-states.css';

const JUMPS = [
  ['Map', 'M', DASHBOARD_PATH, false],
  ['Risks', 'R', '/register', true],
  ['Scenarios', 'S', '/scenarios', true],
  ['Sources', 'D', '/connect', false],
  ['Compliance', 'C', '/compliance', false],
] as const;

export function RiskManagerShortcuts({ enabled, ready, onSidebar }: { enabled: boolean; ready: boolean; onSidebar: () => void }) {
  const [open, setOpen] = useState(false);
  const sequenceUntil = useRef(0);
  const closeRef = useRef<HTMLButtonElement>(null);
  const title = useId();
  const onSidebarRef = useRef(onSidebar);
  useEffect(() => { onSidebarRef.current = onSidebar; }, [onSidebar]);
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    closeRef.current?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, [open]);
  useEffect(() => {
    if (!enabled) return;
    const handle = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat) return;
      if (open) {
        if (e.key === 'Escape') { e.preventDefault(); setOpen(false); }
        if (e.key === 'Tab') { e.preventDefault(); closeRef.current?.focus(); }
        return;
      }
      const editing = e.target instanceof Element && Boolean(e.target.closest('input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox]'));
      if (editing || document.querySelector('[aria-modal=true]') || e.altKey) {
        sequenceUntil.current = 0;
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.code === 'Backslash') {
        sequenceUntil.current = 0;
        e.preventDefault();
        onSidebarRef.current();
        return;
      }
      if (e.ctrlKey || e.metaKey) return;
      if (e.key === '?') {
        e.preventDefault();
        sequenceUntil.current = 0;
        setOpen(true);
      } else if (e.key.toLowerCase() === 'g') {
        sequenceUntil.current = Date.now() + 1200;
      } else {
        const allowed = Date.now() < sequenceUntil.current;
        sequenceUntil.current = 0;
        const entry = JUMPS.find(([, key]) => key.toLowerCase() === e.key.toLowerCase());
        if (allowed && entry && (!entry[3] || ready)) {
          e.preventDefault();
          navigate(entry[2]);
        }
      }
    };
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, [enabled, open, ready]);

  return enabled && open && (
    <div className="rm-state-scrim rm-key-scrim" onClick={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
      <section className="rm-state-dialog rm-key" role="dialog" aria-modal="true" aria-labelledby={title}>
        <header><Icon name="register" /><h2 id={title}>Keyboard shortcuts</h2>
          <button ref={closeRef} type="button" className="rm-state-button" aria-label="Close keyboard shortcuts" onClick={() => setOpen(false)}>
            <Icon name="close" size={20} />
          </button>
        </header>
        <div className="rm-key-body">
          <section><h3>Go to</h3><dl>
            <div><dt>Jump to anything</dt><dd><kbd>⌘</kbd> + <kbd>K</kbd></dd></div>
            {JUMPS.map(([label, key]) => <div key={key}><dt>{label}</dt><dd><kbd>G</kbd> then <kbd>{key}</kbd></dd></div>)}
          </dl></section>
          <div>
            <section><h3>Anywhere</h3><dl>
              <div><dt>Show this sheet</dt><dd><kbd>?</kbd></dd></div>
              <div><dt>Close a menu or dialog</dt><dd><kbd>Esc</kbd></dd></div>
              <div><dt>Hide or show the sidebar</dt><dd><kbd>⌘</kbd> + <kbd>{'\\'}</kbd></dd></div>
            </dl></section>
            <section><h3>In the assistant and lists</h3><dl>
              <div><dt>Send a message</dt><dd><kbd>Enter</kbd></dd></div>
              <div><dt>New line</dt><dd><kbd>Shift</kbd> + <kbd>Enter</kbd></dd></div>
              <div><dt>Move through search results</dt><dd><kbd>↑</kbd> <kbd>↓</kbd></dd></div>
            </dl></section>
          </div>
        </div>
        <footer>On Windows or Linux, use Ctrl in place of ⌘. Press ? to open this sheet again.</footer>
      </section>
    </div>
  );
}
