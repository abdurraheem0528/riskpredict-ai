// The Agent's symbols, drawn like the sidebar's (24 × 24, one 1.7 stroke, round ends; exec/Frame.tsx).
const paths = {
  compose: 'M11 4.5H6.5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V13M17.6 4.9a1.6 1.6 0 0 1 2.3 2.3L12.5 14.6l-3 .9.9-3z',
  tasks: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17M8.2 12.3l2.6 2.6 5-5.4',
  documents: 'M9 3.5h6.5L19 7v9.5H9zM15 3.5v4h4M5.5 7.5v13H15',
  memory: 'M7 4h10v16l-5-3.6L7 20z',
  channel: 'M9.6 4.5l-1.9 15M16.3 4.5l-1.9 15M5 9.3h15M4 14.7h15',
  lock: 'M6 10.5h12v9.5H6zM8.5 10.5V7.8a3.5 3.5 0 0 1 7 0v2.7',
  chats: 'M4.8 5.4h14.4a1.2 1.2 0 0 1 1.2 1.2v8.4a1.2 1.2 0 0 1-1.2 1.2h-8.4l-4.2 3.6v-3.6H4.8A1.2 1.2 0 0 1 3.6 15V6.6a1.2 1.2 0 0 1 1.2-1.2',
  history: 'M4.2 9.4a8.3 8.3 0 1 1-.4 3.8M3.6 4.8v4.8h4.8M12 7.8v4.6l3.1 1.8',
  search: 'M3.8 10.6a6.8 6.8 0 1 0 13.6 0 6.8 6.8 0 1 0-13.6 0m11.6 4.8 5 5',
  plus: 'M12 5.5v13M5.5 12h13',
  more: 'M6 12h.01M12 12h.01M18 12h.01',
  close: 'M6.8 6.8l10.4 10.4M17.2 6.8L6.8 17.2',
  check: 'M5.5 12.6l4.3 4.3 8.7-9.4',
  down: 'M7 10l5 5 5-5',
  right: 'M9.8 7l5 5-5 5',
  arrow: 'M5.5 12h13M13 6.5l5.5 5.5-5.5 5.5',
  up: 'M12 19V5.5M6.2 11.2L12 5.4l5.8 5.8',
  arrowdown: 'M12 5v13.5M6.2 12.8l5.8 5.8 5.8-5.8',
  warning: 'M10.3 4.8L3.6 16.6a2 2 0 0 0 1.7 3h13.4a2 2 0 0 0 1.7-3L13.7 4.8a2 2 0 0 0-3.4 0zM12 9.6v3.9M12 16.4h.01',
  open: 'M8 16.5l8.2-8.2M9.3 7.8h7.4v7.4',
  download: 'M12 4v11M7.6 11l4.4 4.4 4.4-4.4M5 19.5h14',
  play: 'M8 5.2l10.5 6.8L8 18.8z',
  pause: 'M9 5.5v13M15 5.5v13',
  undo: 'M8.4 5.2L4.4 9.2l4 4M4.6 9.2h9.2a5 5 0 0 1 0 10H10',
  pin: 'M9 4h6l-.7 6.1 2.9 2.7v1.6H6.8v-1.6l2.9-2.7zM12 14.6V20',
  pencil: 'M4.5 19.5l1-4.1L15.9 5a2 2 0 0 1 3.1 3.1L8.6 18.5zM14 7l3 3',
  trash: 'M5 7h14M9.8 7V4.5h4.4V7M7 7l.8 12.5h8.4L17 7M10.4 10.8v5.6M13.6 10.8v5.6',
  copy: 'M9 9h10.5v10.5H9zM15 9V4.5H4.5V15H9',
  speaker: 'M4.2 9.6v4.8h3.3l4.5 3.8V5.8L7.5 9.6zM15.4 9.2a4 4 0 0 1 0 5.6M17.9 6.7a7.5 7.5 0 0 1 0 10.6',
  mic: 'M12 3.8a2.9 2.9 0 0 0-2.9 2.9v4.8a2.9 2.9 0 0 0 5.8 0V6.7A2.9 2.9 0 0 0 12 3.8M5.6 11.6a6.4 6.4 0 0 0 12.8 0M12 18v2.7',
  wave: 'M4.5 10.2v3.6M8.2 7.4v9.2M12 4.6v14.8M15.8 7.4v9.2M19.5 10.2v3.6',
  attach: 'M18.9 11.4l-7.3 7.3a4.4 4.4 0 0 1-6.2-6.2l7.9-7.9a3 3 0 0 1 4.2 4.2l-7.8 7.8a1.5 1.5 0 0 1-2.1-2.1l7-7',
  globe: 'M3.5 12a8.5 8.5 0 1 0 17 0 8.5 8.5 0 0 0-17 0M8 12a4 8.5 0 1 0 8 0 4 8.5 0 0 0-8 0M4.2 9.2h15.6M4.2 14.8h15.6',
  calendar: 'M4.8 5.8h14.4v13.7H4.8zM4.8 10h14.4M8.8 3.5v4M15.2 3.5v4M8.6 13.4h2.6v2.6H8.6z',
  watch: 'M2.8 12S6.2 6 12 6s9.2 6 9.2 6-3.4 6-9.2 6-9.2-6-9.2-6M12 9.4a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2',
  change: 'M3.8 17.2l5.4-5.6 3.8 3.8 7.2-7.8M15 7.6h5.2v5.2',
  approve: 'M12 3l7.5 3.2v5.6c0 4.7-3.2 8-7.5 9.2-4.3-1.2-7.5-4.5-7.5-9.2V6.2zM8.8 12l2.3 2.3 4.2-4.6',
  file: 'M6.5 3.5h7.8l4.2 4.2v12.8h-12zM14 3.5v4.4h4.4',
  // One for each kind of document.
  executive_brief: 'M6.5 3.5h7.8l4.2 4.2v12.8h-12zM14 3.5v4.4h4.4M9.4 12.4h6.2M9.4 16.2h4.4',
  board_deck: 'M3.8 4.6h16.4v11H3.8zM12 15.6V18M8.6 20.6L12 18l3.4 2.6M8.4 12.3v-2M12 12.3V7.9M15.6 12.3V9.4',
  risk_register: 'M4 5h16v14H4zM4 9.7h16M4 14.4h16M9.2 9.7V19',
  supplier_report: 'M4 19.8V10.4l5 3v-3l5 3V5.4h5.8v14.4zM8.2 16.6h.01M12 16.6h.01M15.8 16.6h.01',
  mitigation_plan: 'M4.2 6.8l1.4 1.4 2.6-2.8M4.2 13l1.4 1.4 2.6-2.8M4.2 19.2l1.4 1.4 2.6-2.8M12 6.8h8M12 13h8M12 19.2h8',
  compliance_report: 'M12 2.8l7.7 3.4v5.7c0 4.8-3.3 8.2-7.7 9.4-4.4-1.2-7.7-4.6-7.7-9.4V6.2zM8.7 11.9l2.4 2.4 4.2-4.7',
  continuity_plan: 'M20.2 12a8.2 8.2 0 1 1-2.4-5.8M18.2 2.8v3.6h-3.6M8.8 12.2l2.3 2.3 4.2-4.5',
  incident_playbook: 'M12 4.2l8.8 15.3H3.2zM12 10v4.4M12 17h.01',
  supplier_comparison: 'M4 5h6.5v14H4zM13.5 5H20v14h-6.5zM6.4 9h1.8M6.4 12.5h1.8M15.8 9h1.8M15.8 12.5h1.8',
  financial_exposure: 'M3.8 12a8.2 8.2 0 1 0 16.4 0 8.2 8.2 0 0 0-16.4 0M14.6 9.2c-.5-.9-1.4-1.3-2.6-1.3-1.5 0-2.5.8-2.5 2s1 1.7 2.5 2 2.7.8 2.7 2.1-1.1 2.1-2.7 2.1c-1.3 0-2.3-.5-2.8-1.5M12 6.3v1.6M12 16.1v1.6',
  research_report: 'M13.5 3.5H6v17h12V8zM13.5 3.5V8H18M11 11.4a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2M12.9 15.9l2 2',
  scenario_report: 'M6.2 3.5v11.2M6.2 14.7a2.9 2.9 0 1 0 0 5.8 2.9 2.9 0 0 0 0-5.8M17.8 9.3a2.9 2.9 0 1 0 0-5.8 2.9 2.9 0 0 0 0 5.8M17.8 9.3c0 5.6-11.6 2.8-11.6 5.4',
};
export type AgentIconName = keyof typeof paths;

export function AgentIcon({ name, size = 18, stroke = 1.7 }: { name: AgentIconName; size?: number; stroke?: number }) {
  return (
    <svg aria-hidden="true" focusable="false" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={name === 'more' ? 2.8 : stroke} strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  );
}
