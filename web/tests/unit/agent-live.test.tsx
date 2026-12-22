// The heat map, the dashboard and the email: what they show, what a click does, and that nothing is ever sent.
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeQueryClient } from '../../src/App';
import { __resetAuth, refresh } from '../../src/api/auth';
import { ToastProvider } from '../../src/app/Toast';
import type { DocDetail, Screen, Tile, useDocumentEdits } from '../../src/screens/agent/api';
import { Dashboard } from '../../src/screens/agent/views/Dashboard';
import { EmailDraft } from '../../src/screens/agent/views/EmailDraft';
import { HeatMap, usual } from '../../src/screens/agent/views/HeatMap';
import { API, WS } from '../fixtures/data';
import { server } from '../setup';

type Heat = NonNullable<Screen['heatmap']>;
const ID = '7d1f3c2a-0000-4000-9000-0000000000aa';
const risk = (n: number, more: Partial<Heat['risks'][number]>): Heat['risks'][number] => ({
  id: `7d1f3c2a-0000-4000-9000-00000000010${n}`, name: `Risk ${n}`, category: 'cyber', kind: 'Cyber', score: 20, level: 'low', likelihood: 1, impact: 4,
  entity: 'Formosa', reach: '1 supplier', countries: ['Taiwan'], to: `/risks/${n}`, ...more,
});
const HEAT: Heat = {
  risks: [risk(1, {}), risk(2, { countries: ['Germany'] }), risk(3, { category: 'logistics', likelihood: 4, impact: 4, score: 64, level: 'high' })],
  categories: [{ key: 'cyber', name: 'Cyber' }, { key: 'logistics', name: 'Logistics' }], countries: ['Germany', 'Taiwan'], chosen: { categories: [], country: null }, left_out: null,
};
const base = (more: Partial<Screen>): Screen => ({ kind: 'dashboard', as_of: '2026-12-22T09:00:00Z', live: true, heatmap: HEAT, tiles: null, email: null, ...more });

function Map({ heat }: { heat: Heat }) {
  const [narrow, setNarrow] = useState(usual(heat));
  return <HeatMap heat={heat} narrow={narrow} onNarrow={setNarrow} />;
}

describe('the heat map', () => {
  it('starts on the most serious cell, and lists the risks of the one chosen', async () => {
    render(<Map heat={HEAT} />);
    const inside = screen.getByRole('region', { name: 'Risks in the chosen cell' });
    expect(screen.getByRole('button', { name: 'Likely, Major: 1 risk, Critical zone' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(inside).getByRole('link', { name: /Risk 3/ })).toHaveAttribute('href', '/risks/3');
    await userEvent.click(screen.getByRole('button', { name: 'Rare, Major: 2 risks, Low zone' }));
    expect(within(inside).getAllByRole('link')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Rare, Minor: 0 risks, Low zone' })).toBeDisabled();
  });
  it('is narrowed by kind and country, and says when nothing matches', () => {
    const { unmount } = render(<Map heat={{ ...HEAT, chosen: { categories: ['cyber'], country: 'Taiwan' } }} />);
    expect(screen.getByText('1 open risk')).toBeInTheDocument();
    unmount();
    render(<Map heat={{ ...HEAT, chosen: { categories: ['logistics'], country: 'Germany' } }} />);
    expect(screen.getByText('0 open risks')).toBeInTheDocument();
    expect(screen.getByText('No open risk matches this.')).toBeInTheDocument();
  });
});

describe('the dashboard', () => {
  const tile = (id: string, more: Partial<Tile>): Tile => ({ id, type: 'd_levels', name: 'Open risks by level', size: 'small', form: 'figure', to: '/risks', empty: null, value: '17', sub: 'open risks', was: 'A week ago: 15', level: null, ...more });
  const TILES = [tile('p1', {}), tile('p2', { type: 'd_team', name: 'Team tasks', form: 'list', empty: 'No team task is open.', rows: [] }), tile('p3', { type: 'd_map', name: 'Heat map', form: 'map', size: 'wide' })];
  const d = { versions: [{}, {}], add: [{ type: 'd_top', name: 'Top risks' }] } as unknown as DocDetail;
  const edits = () => {
    const mutate = vi.fn();
    return { mutate, edits: { change: { mutate, error: null, data: undefined }, restore: { mutate: vi.fn(), error: null, isPending: false } } as unknown as ReturnType<typeof useDocumentEdits> };
  };
  it('shows each figure beside last week’s, opens the page behind it and says why a tile is empty', () => {
    render(<Dashboard screen={base({ tiles: TILES })} />);
    expect(screen.getByText('A week ago: 15')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Open risks by level/ })).toHaveAttribute('href', '/risks');
    expect(screen.getByText('No team task is open.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Likely, Major: 1 risk, Critical zone' })).toBeEnabled();
  });
  it('is arranged with a keyboard: moved, removed, added to', async () => {
    const { mutate, edits: e } = edits();
    render(<Dashboard screen={base({ tiles: TILES })} d={d} edits={e} />);
    expect(screen.getByRole('button', { name: 'Move Open risks by level earlier' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Move Open risks by level later' }));
    expect(mutate).toHaveBeenLastCalledWith([{ do: 'move', part: 'p1', to: 2 }]);
    await userEvent.click(screen.getByRole('button', { name: 'Remove Team tasks' }));
    expect(mutate).toHaveBeenLastCalledWith([{ do: 'remove', part: 'p2' }]);
    await userEvent.click(screen.getByRole('button', { name: 'Add a tile' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Top risks' }));
    expect(mutate).toHaveBeenLastCalledWith([{ do: 'add', add: 'd_top' }]);
  });
});

describe('the email', () => {
  const EMAIL: NonNullable<Screen['email']> = { to: '', to_name: 'Formosa', subject: 'Delivery', body: 'On time?', language: 'English', mailto: 'mailto:?subject=Delivery', cut: false, note: 'No address on file for Formosa', address_from: null };
  beforeEach(async () => {
    localStorage.setItem('rp.refresh', 'test-refresh-token');
    localStorage.setItem('rp.workspace', WS);
    __resetAuth();
    await refresh();
  });
  it('saves what is typed when the box is left, and never says it was sent', async () => {
    const saved: unknown[] = [];
    server.use(http.patch(`${API}/v1/agent/documents/${ID}/email`, async ({ request }) => {
      const body = await request.json() as object;
      saved.push(body);
      return HttpResponse.json(base({ kind: 'supplier_email', live: false, heatmap: null, email: { ...EMAIL, ...body } }));
    }));
    render(<QueryClientProvider client={makeQueryClient()}><ToastProvider><EmailDraft ws={WS} id={ID} email={EMAIL} /></ToastProvider></QueryClientProvider>);
    expect(screen.getByText(/No address on file for Formosa/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('To'), 'sales@formosa.example.com');
    await userEvent.tab();
    await waitFor(() => expect(saved).toEqual([{ to: 'sales@formosa.example.com' }]));
    expect(screen.getByText('RiskPredict never sends it. You do.')).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText('Subject'));
    expect(screen.getByRole('button', { name: 'Open in your mail app' })).toBeDisabled();
  });
});
