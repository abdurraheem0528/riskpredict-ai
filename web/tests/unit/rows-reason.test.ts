import { describe, expect, it } from 'vitest';
import { rowReason } from '../../src/ui/rows';

const row = (name: string, reason: string | null) => ({ entity: { id: 'e', kind: 'supplier' as const, name, city: null }, reason });

describe('the reason line on a risk row', () => {
  it('drops the name the reach line already gives', () => {
    expect(rowReason(row('Formosa Microcircuits', 'Formosa Microcircuits is your only source of microcontrollers (27% of your spend), and a $380k delivery is due 23 Dec through Bab el-Mandeb.')))
      .toBe('Only source of microcontrollers (27% of your spend), and a $380k delivery is due 23 Dec through Bab el-Mandeb.');
  });
  it('keeps the AI rating and leaves your own rating and other sources to the risk page', () => {
    expect(rowReason(row('Hanbit Display', 'Hanbit Display is your only source of display panels (12% of your spend; rated high by AI).')))
      .toBe('Only source of display panels (12% of your spend; rated high by AI).');
    expect(rowReason(row('Penang Semicon Assembly', 'Penang Semicon Assembly supplies your packaged chips (17% of your spend; others can supply it too; you rated it high), and a $310k delivery is due 25 Dec.')))
      .toBe('Supplies your packaged chips (17% of your spend), and a $310k delivery is due 25 Dec.');
  });
  it('says nothing when all it has is a rating', () => {
    expect(rowReason(row('Busan to Rotterdam', 'Busan to Rotterdam (you rated it high).'))).toBeNull();
    expect(rowReason(row('Busan to Rotterdam', null))).toBeNull();
  });
  it('reads a share alone and the medium default', () => {
    expect(rowReason(row('Atlas', 'Atlas (12% of your spend; you rated it critical).'))).toBe('12% of your spend.');
    expect(rowReason(row('Delft Optics', "Delft Optics has no importance or spend set, so it's scored as medium."))).toBe('No importance or spend set, so it counts as medium.');
  });
});
