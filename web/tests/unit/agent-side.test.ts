// What may be shown beside the conversation: only the app's own pages and the person's documents, whatever a copied link says.
import { describe, expect, it } from 'vitest';
import { pagePath, sideOf, sideOfLink, sideTitle, withSide } from '../../src/screens/agent/side';
import { heard } from '../../src/lib/embed';

const DOC = '0b9c2f6e-8d2a-4a44-9b2a-2a1f0c0d1e2f';
const q = (side: string) => new URLSearchParams({ side });

describe('the panel’s address', () => {
  it('opens the app’s pages and documents', () => {
    expect(sideOf(q('page./register?level=crit'))).toEqual({ kind: 'page', path: '/register?level=crit' });
    expect(sideOf(q('page./'))).toEqual({ kind: 'page', path: '/dashboard' });
    expect(sideOf(q('page./sources'))).toEqual({ kind: 'page', path: '/connect' });
    expect(sideOf(q(`page./risks/${DOC}?view=executive&in=agent`))).toEqual({ kind: 'page', path: `/risks/${DOC}?view=executive` });
    expect(sideOf(q(`doc.${DOC}`))).toEqual({ kind: 'doc', id: DOC });
  });

  it('refuses another site, the Agent itself, sign-in and made-up values', () => {
    for (const bad of ['page.https://example.com/register', 'page.//example.com/register', 'page.\\\\example.com', 'page./agent', 'page./agent?side=page./register',
      'page./sign-in', 'page.javascript:alert(1)', 'page./register/../agent', 'page./v1/files', 'doc.../../x', 'doc.', 'other', ''])
      expect(sideOf(q(bad)), bad).toBeNull();
    expect(pagePath('https://example.com/dashboard')).toBeNull();
  });

  it('adds and removes itself without losing the conversation', () => {
    const open = withSide('/agent?chat=abc', { kind: 'page', path: '/register?category=weather' });
    expect(new URL(open, 'http://x').searchParams.get('chat')).toBe('abc');
    expect(sideOf(new URL(open, 'http://x').searchParams)).toEqual({ kind: 'page', path: '/register?category=weather' });
    expect(withSide(open, null)).toBe('/agent?chat=abc');
    expect(sideTitle({ kind: 'page', path: '/register?category=weather' })).toBe('Risks');
  });

  it('takes a document link only from a conversation, and leaves the Agent’s places alone', () => {
    expect(sideOfLink(`/agent?view=documents&id=${DOC}`, true)).toEqual({ kind: 'doc', id: DOC });
    expect(sideOfLink(`/agent?view=documents&id=${DOC}`, false)).toBeNull();
    expect(sideOfLink('/agent?view=tasks', true)).toBeNull();
    expect(sideOfLink('https://example.com/dashboard', true)).toBeNull();
    expect(sideOfLink('/scenarios?id=1', false)).toEqual({ kind: 'page', path: '/scenarios?id=1' });
  });

  it('hears only its own frame, from its own origin', () => {
    const frame = {} as Window;
    const say = (origin: string, source: unknown, data: unknown) => heard({ origin, source, data } as MessageEvent, frame);
    expect(say(location.origin, frame, { rp: 'side-ready' })).toEqual({ rp: 'side-ready' });
    expect(say('https://example.com', frame, { rp: 'side-ready' })).toBeNull();
    expect(say(location.origin, {}, { rp: 'side-ready' })).toBeNull();
    expect(say(location.origin, frame, 'side-ready')).toBeNull();
    expect(heard({ origin: location.origin, source: null, data: { rp: 'x' } } as MessageEvent, null)).toBeNull();
  });
});
