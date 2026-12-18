// The theme (src/lib/theme.ts) and the pre-paint script (public/theme-init.js). DESIGN.md's
// "Quiet Instrument" is dark only, so whatever was stored, the app resolves to dark.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import initScript from '../../public/theme-init.js?raw';

async function load() {
  vi.resetModules();
  return import('../../src/lib/theme');
}

const root = () => document.documentElement;
const meta = () => document.querySelector('meta[name="theme-color"]')!.getAttribute('content');

beforeEach(() => {
  const m = document.createElement('meta');
  m.name = 'theme-color';
  m.content = '#f4f6f8';
  document.head.append(m);
});
afterEach(() => {
  document.head.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.remove());
  root().removeAttribute('data-theme');
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('theme', () => {
  it('resolves to dark whatever was chosen before', async () => {
    const t = await load();
    expect(t.resolveTheme('light', false)).toBe('dark');
    expect(t.resolveTheme('system', false)).toBe('dark');
    expect(t.resolveTheme('dark', true)).toBe('dark');
  });

  it('sets the dark theme on <html> at start-up, even with Light stored', async () => {
    localStorage.setItem('rp.theme', 'light');
    const t = await load();
    t.initTheme();
    expect(root().getAttribute('data-theme')).toBe('dark');
    expect(t.getTheme()).toBe('dark');
    expect(meta()).toBe('#111214');
  });

  it('the pre-paint script sets dark before the app starts', () => {
    localStorage.setItem('rp.theme', 'light');
    new Function(initScript)();
    expect(root().getAttribute('data-theme')).toBe('dark');
    expect(meta()).toBe('#111214');
  });
});
