// The Agent's messages (src/assistant/say.tsx): what becomes a bubble, a label, a list or a link.
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { blocksOf, messagesOf, Said, wordsOf } from '../../src/assistant/say';

const TEXT = 'Nothing is urgent.\n- **Taiwan Strait:** 37 (Low)\n- **China:** 36 (Low)\n---\nTwo things need you:\n1. Approve the deck\n2. Pick a date\nWant me to ask Bilal?';

describe('what RiskPredict says', () => {
  it('splits into messages at the line between them, and sets a closing question apart', () => {
    expect(messagesOf(TEXT)).toEqual(['Nothing is urgent.\n- **Taiwan Strait:** 37 (Low)\n- **China:** 36 (Low)', 'Two things need you:\n1. Approve the deck\n2. Pick a date', 'Want me to ask Bilal?']);
    expect(messagesOf('Shall I?')).toEqual(['Shall I?']); // a question on its own stays one message
    expect(messagesOf('One.\n\n---\n\n')).toEqual(['One.']);
    expect(wordsOf(TEXT)).not.toMatch(/\*|---/);
  });
  it('reads bullets and numbers as lists', () => {
    expect(blocksOf('a\n- b\n- c\n1. d\n2) e')).toEqual([{ k: 'p', text: 'a' }, { k: 'ul', items: ['b', 'c'] }, { k: 'ol', items: ['d', 'e'] }]);
    expect(blocksOf('It cost 3.5 million.')).toEqual([{ k: 'p', text: 'It cost 3.5 million.' }]);
  });
  it('draws labels in bold and links each name once, inside a label too', () => {
    render(<Said text="**Board deck** is ready. The Board deck opens with shipping through the Taiwan Strait. *See* https://a.b"
      links={[{ text: 'Board deck', to: '/agent?view=documents&id=1', kind: 'document' }, { text: 'shipping through the Taiwan Strait', to: '/risks/2', kind: 'risk', level: 'high' }]} />);
    const deck = screen.getAllByRole('link', { name: 'Board deck' });
    expect(deck).toHaveLength(1);
    expect(deck[0].closest('b')).not.toBeNull();
    expect(screen.getByRole('link', { name: 'shipping through the Taiwan Strait' })).toHaveAttribute('href', '/risks/2');
  });
  it('opens a web page outside the app, and never shows a lone pair of stars', () => {
    const { container } = render(<Said text="**Late** says Reuters, 10 Dec. A ** b" links={[{ text: 'Reuters', to: 'https://reuters.com/x', kind: 'web' }]} />);
    expect(within(container).getByRole('link')).toHaveAttribute('rel', 'noopener noreferrer');
    expect(container.textContent).not.toContain('**');
  });
});
