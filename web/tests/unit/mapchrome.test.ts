import { describe, expect, it } from 'vitest';
import { totalSpend } from '../../src/screens/home/MapChrome';

describe('the map note’s spend', () => {
  it('adds up one currency', () => {
    expect(totalSpend([{ spend: 1_000_000, currency: 'USD' }, { spend: 500_000, currency: 'USD' }, { spend: null, currency: null }])).toEqual({ amount: 1_500_000, currency: 'USD' });
  });
  it('leaves the figure out when currencies differ or nothing is priced', () => {
    expect(totalSpend([{ spend: 1, currency: 'USD' }, { spend: 1, currency: 'EUR' }])).toBeNull();
    expect(totalSpend([{ spend: null, currency: 'USD' }])).toBeNull();
  });
});
