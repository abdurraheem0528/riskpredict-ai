// Stroke icons at the same optical size as the controls in the workspace.
const strokes = {
  sidebar: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2M9 4v16',
  search: 'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0Zm-2 5 5.5 5.5',
  left: 'm15 4-8 8 8 8',
  right: 'm9 4 8 8-8 8',
  down: 'm6 9 6 6 6-6',
  all: 'm1 7 11-5 11 5-11 5ZM1 12l11 5 11-5M1 17l11 5 11-5',
  tasks: 'm2 5 2.8 2.8L9 3M13 6h8M2.5 17a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0ZM13 17h8',
  make: 'm4.5 8.5 6-1a2 2 0 0 1 2.2 1.7l1.2 8.3a2 2 0 0 1-1.7 2.3l-6 1a2 2 0 0 1-2.3-1.7l-1.2-8.4a2 2 0 0 1 1.8-2.2ZM9 5V4a2 2 0 0 1 2.4-1.8l8 1.6a2 2 0 0 1 1.5 2.4l-1.6 8a2 2 0 0 1-2.3 1.5',
  channel: 'M2 12h4v9H2zM10 8h4v13h-4zM18 3h4v18h-4z',
  session: 'm7.5 7-5 5 5 5m9-10 5 5-5 5M14 3l-4 18',
  grid: 'M3 4h7v7H3zM3 14h7v7H3zM13 14h7v7h-7zM16.5 3v8m-4-4h8',
  announcements: 'M3 10a2 2 0 0 1 2-2h5l9-5v17l-9-5H5a2 2 0 0 1-2-2ZM6 15l1 6h3l-1-6M10 8v7',
  mic: 'M8 6a4 4 0 1 1 8 0v6a4 4 0 1 1-8 0ZM4 11v1a8 8 0 0 0 16 0v-1M12 20v3',
  wave: 'M2 11v2m4-6v10m4-15v20m4-16v12m4-9v6m4-4v2',
  plus: 'M12 4v16M4 12h16',
  send: 'M12 20V4m-7 7 7-7 7 7',
  copy: 'M8 8h12v12H8zM15 5V3H3v12h2',
  reply: 'm10 5-7 6 7 6v-4c6 0 9 1 11 6-1-8-4-10-11-10Z',
  smile: 'M20.5 11A8.5 8.5 0 1 1 13 3.6M9 10h.01M15 10h.01M8.5 15q3.5 4 7 0M19 2v6m-3-3h6',
  close: 'm5 5 14 14M19 5 5 19',
  new: 'M13 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-8M9 15l1-4 9-9 3 3-9 9Z',
  check: 'm4 12 5 5L20 6',
  stop: 'M6 6h12v12H6z',
};

export type AgentGlyph = keyof typeof strokes;
export function AgentIcon({ name, size = 18 }: { name: AgentGlyph; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill={name === 'stop' ? 'currentColor' : 'none'}
    stroke="currentColor" strokeWidth={name === 'send' ? 2.1 : 1.55} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={strokes[name]} />
  </svg>;
}

export function AgentMark() {
  return <svg width="26" height="22" viewBox="0 0 26 22" aria-hidden="true" fill="none">
    <circle cx="13" cy="11" r="7.5" fill="#e67e50" />
    <path d="M1 11h5c2.9 0 3.4-3.5 6.8 0s4.4 1.8 6.5.5c1-.6 2-.5 5.7-.5" stroke="#faf3ed" strokeWidth="1.9" strokeLinecap="round" />
  </svg>;
}
