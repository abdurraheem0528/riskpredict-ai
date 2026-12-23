// What the Export menu saves: today's data drawn by the server as a real file (GET /v1/agent/export), the same
// documents the Agent makes. Nothing is kept in Documents, and nothing is sent anywhere.
import type { S } from '../api/queries';
import { saveFile, timeZone } from '../screens/agent/api';

type Format = S['AgentFormat'];
export type ExportKind = 'executive_brief' | 'board_deck' | 'risk_register' | 'risk_heatmap';

export const FORMATS: Record<Format, { label: string; use: string }> = {
  pdf: { label: 'PDF', use: 'To read, print or send' },
  docx: { label: 'Word', use: 'To edit the text' },
  pptx: { label: 'PowerPoint', use: 'To present' },
  xlsx: { label: 'Excel', use: 'To sort and calculate' },
  csv: { label: 'CSV', use: 'For other tools' },
  png: { label: 'Picture (PNG)', use: 'To paste anywhere' },
};
/** The first format is the usual one. The server refuses any other pair. */
export const EXPORTS: readonly { kind: ExportKind; label: string; about: string; formats: readonly Format[] }[] = [
  { kind: 'executive_brief', label: 'Executive brief', about: 'The score, the top risks and what to do', formats: ['pdf', 'docx', 'pptx', 'xlsx'] },
  { kind: 'board_deck', label: 'Board deck', about: 'Slides for a meeting', formats: ['pptx', 'pdf'] },
  { kind: 'risk_register', label: 'Risk register', about: 'Every open risk, one per row', formats: ['xlsx', 'csv', 'pdf'] },
  { kind: 'risk_heatmap', label: 'Risk heat map', about: 'How likely by how harmful', formats: ['png', 'pdf'] },
];

export const exportFile = (ws: string, kind: ExportKind, format: Format) =>
  saveFile(ws, `/v1/agent/export?kind=${kind}&format=${format}&timezone=${encodeURIComponent(timeZone())}`);
