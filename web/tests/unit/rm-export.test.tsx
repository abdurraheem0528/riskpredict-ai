import { describe, expect, it } from 'vitest';
import { briefCsv, briefSlides } from '../../src/app/exportBrief';
import { briefing } from '../fixtures/assistant';

describe('Risk Manager brief formats', () => {
  it('quotes CSV fields and makes spreadsheet formulas inert', () => {
    const b = briefing();
    const c = b.cards.find((item) => item.kind === 'risks')!;
    c.items = c.items.map((item, i) => i === 0 ? { ...item, title: ' =SUM(A1, B1)', place: 'He said "yes"' } : item);
    const csv = briefCsv(b);
    expect(csv).toContain('"Risk","Place","Score out of 100"');
    expect(csv).toContain('"\' =SUM(A1, B1)","He said ""yes"""');
    expect(csv.split('\r\n').length).toBeGreaterThan(2);
  });

  it('generates standalone slides without executable or remote markup', () => {
    const b = briefing();
    const content = briefSlides('Kestrel <script>broken()</script>', { ...b, text: '<img src="https://example.com/no">' });
    const deck = new DOMParser().parseFromString(content, 'text/html');
    expect(deck.body.querySelector('h1')?.textContent).toBe('Kestrel <script>broken()</script>');
    expect(deck.body.textContent).toContain('<img src="https://example.com/no">');
    expect(deck.querySelector('script, img, link, iframe')).toBeNull();
    expect(deck.querySelectorAll('section').length).toBeGreaterThan(1);
  });
});
