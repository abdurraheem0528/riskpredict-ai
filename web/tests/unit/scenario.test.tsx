// The what-if screen opening a saved what-if (?id=): the form, title and map show the saved
// event; what the form can't show is shown as saved and rerun exactly as saved. Fixtures:
// tests/fixtures/data.ts (the invented company).
import { describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../setup';
import { App, makeQueryClient } from '../../src/App';
import { __resetAuth } from '../../src/api/auth';
import { API, WS, entities, scenarioFor } from '../fixtures/data';
import { describeShocks, formOf, shockPoints, sliderSeverity, type Lists } from '../../src/screens/scenarioForm';
import type { S } from '../../src/api/queries';

const ID_A = '7d1f3c2a-0000-4000-8000-0000000005a1';
const ID_B = '7d1f3c2a-0000-4000-8000-0000000005b1';
const formosa = entities.find((e) => e.name === 'Formosa Microcircuits')!;
type Shock = NonNullable<S['ScenarioInputs']['shocks']>[number];
const BAB: Shock & { type: 'event' } = { type: 'event', category: 'logistics', severity: 1, chokepoints: ['bab_el_mandeb'], label: 'Bab el-Mandeb closes' };
const SUEZ: Shock = { type: 'event', category: 'logistics', severity: 0.6, chokepoints: ['suez'] };

function saved(id: string, name: string, inputs: S['ScenarioInputs']): S['Scenario'] {
  return { ...scenarioFor(name, inputs), id };
}

/** The API holds these saved what-ifs: GET by id, and the "Saved what-ifs" list. */
function serve(...items: S['Scenario'][]) {
  const posted: { name: string; inputs: unknown }[] = [];
  server.use(
    http.get(`${API}/v1/scenarios/:id`, ({ params }) => {
      const s = items.find((x) => x.id === params.id);
      return s ? HttpResponse.json(s) : HttpResponse.json({ type: 'about:blank', title: 'Not found', status: 404, code: 'not_found', detail: 'Not found' }, { status: 404 });
    }),
    http.get(`${API}/v1/scenarios`, () =>
      HttpResponse.json({ items: items.map(({ id, name, description, status, created_at, completed_at }) => ({ id, name, description, status, created_at, completed_at })), next_cursor: null }),
    ),
    http.post(`${API}/v1/scenarios`, async ({ request }) => {
      const b = (await request.json()) as { name: string; inputs: S['ScenarioInputs'] };
      posted.push(b);
      return HttpResponse.json({ ...saved(items[0]?.id ?? ID_A, b.name, b.inputs) }, { status: 201 });
    }),
  );
  return posted;
}

function boot(path: string) {
  localStorage.clear();
  localStorage.setItem('rp.refresh', 'test-refresh-token');
  localStorage.setItem('rp.workspace', WS);
  __resetAuth();
  window.history.replaceState(null, '', path);
  const client = makeQueryClient();
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
  return render(<App client={client} />);
}

const checked = () => screen.getAllByRole('radio').filter((r) => r.getAttribute('aria-checked') === 'true').map((r) => r.querySelector('b')?.textContent);
const pick = () => screen.getByLabelText<HTMLSelectElement>(/^(Choke point|Country, from your entities|Currency you pay or sell in|Entity)$/);
const slider = () => screen.getByRole<HTMLInputElement>('slider');

/** Waits until the form shows `value` in its picker (the lists arrive after the result). */
async function pickerShows(value: string) {
  await waitFor(() => expect(pick().value).toBe(value));
}

describe('a saved what-if opens with its own event', () => {
  it('a Bab el-Mandeb closure at severity 1: the title, the picker, the slider at 100% and the marker', async () => {
    serve(saved(ID_A, 'Bab el-Mandeb closes', { shocks: [BAB] }));
    boot(`/scenarios?id=${ID_A}`);
    expect(await screen.findByRole('heading', { name: 'Bab el-Mandeb closes' })).toBeInTheDocument();
    await pickerShows('bab_el_mandeb');
    expect(screen.getByLabelText('Choke point')).toHaveDisplayValue(/^Bab el-Mandeb/);
    expect(checked()).toEqual(['Choke point closes']);
    expect(slider().value).toBe('100');
    expect(screen.getByText('100%')).toBeInTheDocument();
    expect(screen.getByText('Who feels it first')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run again' })).toBeEnabled();
  });

  it('a Suez closure at 60% (not the first choke point, not the default 80%)', async () => {
    serve(saved(ID_A, 'Suez Canal closes', { shocks: [SUEZ] }));
    boot(`/scenarios?id=${ID_A}`);
    expect(await screen.findByRole('heading', { name: 'Suez Canal closes' })).toBeInTheDocument();
    await pickerShows('suez');
    expect(slider().value).toBe('60');
  });

  it('a country event', async () => {
    serve(saved(ID_A, 'Labour crisis in Taiwan', { shocks: [{ type: 'event', category: 'labour', severity: 0.5, countries: ['TWN'] }] }));
    boot(`/scenarios?id=${ID_A}`);
    expect(await screen.findByRole('heading', { name: 'Labour crisis in Taiwan' })).toBeInTheDocument();
    await pickerShows('TWN');
    expect(checked()).toEqual(['Event in a country']);
    expect(screen.getByLabelText<HTMLSelectElement>('Kind of event').value).toBe('labour');
    expect(slider().value).toBe('50');
  });

  it('an FX move', async () => {
    serve(saved(ID_A, 'New Taiwan dollar falls 20%', { shocks: [{ type: 'fx', currency: 'TWD', pct_change: -20, base_currency: 'EUR' }] }));
    boot(`/scenarios?id=${ID_A}`);
    expect(await screen.findByRole('heading', { name: 'New Taiwan dollar falls 20%' })).toBeInTheDocument();
    await pickerShows('TWD');
    expect(checked()).toEqual(['Currency moves']);
    expect(slider().value).toBe('-20');
  });

  it('a sanction', async () => {
    serve(saved(ID_A, 'Formosa Microcircuits is sanctioned', { shocks: [{ type: 'sanction', entity_id: formosa.id }] }));
    boot(`/scenarios?id=${ID_A}`);
    expect(await screen.findByRole('heading', { name: 'Formosa Microcircuits is sanctioned' })).toBeInTheDocument();
    await pickerShows(formosa.id);
    expect(checked()).toEqual(['Entity sanctioned']);
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
  });

  it('switching between two saved what-ifs in the list updates the form each time', async () => {
    serve(saved(ID_A, 'Suez Canal closes', { shocks: [SUEZ] }), saved(ID_B, 'Bab el-Mandeb closes', { shocks: [BAB] }));
    boot(`/scenarios?id=${ID_A}`);
    await pickerShows('suez');
    expect(slider().value).toBe('60');
    await userEvent.click(screen.getByRole('button', { name: /^Bab el-Mandeb closes/ }));
    expect(await screen.findByRole('heading', { name: 'Bab el-Mandeb closes' })).toBeInTheDocument();
    await pickerShows('bab_el_mandeb');
    expect(slider().value).toBe('100');
    await userEvent.click(screen.getByRole('button', { name: /^Suez Canal closes/ }));
    expect(await screen.findByRole('heading', { name: 'Suez Canal closes' })).toBeInTheDocument();
    await pickerShows('suez');
    expect(slider().value).toBe('60');
    expect(screen.getByText('Who feels it first')).toBeInTheDocument();
  });
});

describe('a saved what-if the form cannot show', () => {
  const TWO = { shocks: [BAB, { type: 'event', category: 'logistics', severity: 1, chokepoints: ['suez'], label: 'Suez closes' }] } as S['ScenarioInputs'];

  it('shows its name and a read-only line; Run again sends the saved shocks unchanged', async () => {
    const posted = serve(saved(ID_A, 'Red Sea and Suez close', TWO));
    boot(`/scenarios?id=${ID_A}`);
    expect(await screen.findByRole('heading', { name: 'Red Sea and Suez close' })).toBeInTheDocument();
    expect(await screen.findByText(/^2 events: Bab el-Mandeb and Suez Canal close\. Run again reruns it as saved/)).toBeInTheDocument();
    // no form control pretends to show it
    expect(checked()).toEqual([]);
    expect(screen.queryByLabelText('Choke point')).not.toBeInTheDocument();
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Run again' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({ name: 'Red Sea and Suez close', inputs: TWO });
    expect(await screen.findByText('Who feels it first')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Red Sea and Suez close' })).toBeInTheDocument();
  });

  it('picking an event goes back to the form and clears the result', async () => {
    serve(saved(ID_A, 'Red Sea and Suez close', TWO));
    boot(`/scenarios?id=${ID_A}`);
    await screen.findByText(/^2 events:/);
    await userEvent.click(screen.getByRole('radio', { name: /Choke point closes/ }));
    expect(checked()).toEqual(['Choke point closes']);
    expect(screen.getByLabelText('Choke point')).toBeInTheDocument();
    expect(screen.queryByText('Who feels it first')).not.toBeInTheDocument();
    expect(screen.queryByText(/^2 events:/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run what-if' })).toBeInTheDocument();
  });
});

describe('?risk= seeding', () => {
  it('a risk link with no id still seeds the form from the risk', async () => {
    serve();
    boot('/scenarios?risk=7d1f3c2a-0000-4000-8000-0000000f0007'); // geopolitical, Formosa, Taiwan
    await pickerShows('TWN');
    expect(checked()).toEqual(['Event in a country']);
    expect(screen.getByLabelText<HTMLSelectElement>('Kind of event').value).toBe('geopolitical');
    expect(screen.getByRole('heading', { name: 'Geopolitical crisis in Taiwan' })).toBeInTheDocument();
  });

  it('with both, the saved what-if (?id=) wins', async () => {
    serve(saved(ID_A, 'Suez Canal closes', { shocks: [SUEZ] }));
    boot(`/scenarios?risk=7d1f3c2a-0000-4000-8000-0000000f0007&id=${ID_A}`);
    expect(await screen.findByRole('heading', { name: 'Suez Canal closes' })).toBeInTheDocument();
    await pickerShows('suez');
    expect(checked()).toEqual(['Choke point closes']);
  });
});

describe('scenarioForm: saved inputs and the form', () => {
  const lists: Lists = { chokepoints: ['bab_el_mandeb', 'suez'], countries: ['TWN', 'NLD'], currencies: ['TWD'], entities: [formosa.id], base: 'EUR' };

  it('reads what the form can show, with the severity on the slider’s steps', () => {
    expect(formOf({ shocks: [BAB] }, lists)).toEqual({ kind: 'route', choke: 'bab_el_mandeb', severity: 100 });
    expect(formOf({ shocks: [{ type: 'event', category: 'natural_hazard', severity: 0.66, countries: ['NLD'] }] }, lists)).toEqual({ kind: 'country', country: 'NLD', eventCat: 'natural_hazard', severity: 70 });
    expect(formOf({ shocks: [{ type: 'fx', currency: 'TWD', pct_change: 12 }] }, lists)).toEqual({ kind: 'fx', currency: 'TWD', move: 10 });
    expect(formOf({ shocks: [{ type: 'sanction', entity_id: formosa.id }] }, lists)).toEqual({ kind: 'sanction', entityId: formosa.id });
    expect([0, 0.04, 0.25, 0.8, 1].map(sliderSeverity)).toEqual([10, 10, 30, 80, 100]);
  });

  it('leaves the rest as saved', () => {
    const no = (inputs: S['ScenarioInputs']) => expect(formOf(inputs, lists)).toBeNull();
    no({ shocks: [] });
    no({ shocks: [BAB, SUEZ] }); // two shocks
    no({ shocks: [{ ...BAB, chokepoints: ['bab_el_mandeb', 'suez'] }] }); // two choke points
    no({ shocks: [{ ...BAB, ports: ['NLRTM'] }] });
    no({ shocks: [{ type: 'event', category: 'logistics', severity: 1, countries: ['TWN'] }] }); // a category the country form has no option for
    no({ shocks: [{ type: 'event', category: 'cyber', severity: 1, countries: ['TWN'] }] });
    no({ shocks: [{ type: 'event', category: 'geopolitical', severity: 1, countries: ['YEM'] }] }); // not in the picker
    no({ shocks: [{ type: 'event', category: 'geopolitical', severity: 1, lat: 1, lon: 2, radius_km: 50 }] });
    no({ shocks: [{ type: 'fx', currency: 'TWD', pct_change: 80 }] });
    no({ shocks: [{ type: 'fx', currency: 'TWD', pct_change: 10, base_currency: 'USD' }] });
    no({ shocks: [{ type: 'sanction', entity_id: '7d1f3c2a-0000-4000-8000-000000000999' }] });
    no({ shocks: [BAB], entity_overrides: [{ entity_id: formosa.id, exclude: true }] });
  });

  it('describes what a saved what-if ran', () => {
    const names = { chokepoint: (id: string) => ({ bab_el_mandeb: 'Bab el-Mandeb', suez: 'Suez Canal' })[id], entity: (id: string) => (id === formosa.id ? formosa.name : undefined) };
    expect(describeShocks({ shocks: [BAB] }, names)).toBe('Bab el-Mandeb closes');
    expect(describeShocks({ shocks: [{ ...BAB, chokepoints: ['bab_el_mandeb', 'suez'] }] }, names)).toBe('Bab el-Mandeb and Suez Canal close');
    expect(describeShocks({ shocks: [SUEZ, { type: 'event', category: 'geopolitical', severity: 1, countries: ['YEM'], ports: ['NLRTM'] }, { type: 'sanction', entity_id: formosa.id }] }, names)).toBe(
      '3 events: Suez Canal closes; geopolitical event in Yemen and NLRTM; Formosa Microcircuits is sanctioned',
    );
    expect(describeShocks({ shocks: [{ type: 'fx', currency: 'TWD', pct_change: -15 }] }, names)).toBe('TWD falls 15%');
  });

  it('marks the form’s place, or every place a saved what-if names', () => {
    const chokepointAt = (id: string) => (({ bab_el_mandeb: [43.33, 12.58], suez: [32.35, 30.6] }) as Record<string, [number, number]>)[id] ?? null;
    const base = { kind: 'route' as const, choke: 'bab_el_mandeb', country: '', entityId: '', chokepointAt, entityAt: () => null };
    expect(shockPoints({ ...base, saved: null })).toEqual([[43.33, 12.58]]);
    expect(shockPoints({ ...base, saved: { shocks: [BAB, SUEZ, { type: 'event', category: 'geopolitical', severity: 1, countries: ['YEM'] }] } })).toEqual([[43.33, 12.58], [32.35, 30.6], [47.6, 15.9]]);
  });
});

it('the default fixture what-if (the assistant’s "Open what-if") opens as a Bab el-Mandeb closure at 100%', async () => {
  boot('/scenarios?id=7d1f3c2a-0000-4000-8000-0000000005c1');
  expect(await screen.findByRole('heading', { name: 'Bab el-Mandeb closes' })).toBeInTheDocument();
  await pickerShows('bab_el_mandeb');
  expect(slider().value).toBe('100');
  expect(within(screen.getByRole('complementary', { name: 'What if' })).getByText('Who feels it first')).toBeInTheDocument();
});
