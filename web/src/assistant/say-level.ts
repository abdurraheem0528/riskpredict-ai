// The colour of a level where a sentence names a risk (DESIGN.md: colour means severity only).
export type Level3 = 'low' | 'medium' | 'high' | 'critical';
export const SEV_COLOR: Record<Level3, string> = { low: '#8E8E93', medium: '#FFD600', high: '#FF9230', critical: '#FF4245' };
