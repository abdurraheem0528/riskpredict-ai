import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../setup';
import { App, makeQueryClient } from '../../src/App';
import { __resetAuth } from '../../src/api/auth';
import { API, PENDING, WS } from '../fixtures/data';

// jsdom has no canvas: a file's pages are made up here, one per file, named for the file.
vi.mock('../../src/lib/pages', async (load) => {
  const real = await load<typeof import('../../src/lib/pages')>();
  return {
    ...real,
    renderFile: async (file: File) => {
      if (/locked/.test(file.name)) throw new real.UnreadableFile('This PDF has a password. Save it without one and add it again.');
      return { name: file.name, pages: [`data:image/jpeg;base64,${btoa(file.name)}`], total: /long/.test(file.name) ? 9 : 1 };
    },
  };
});

// jsdom's File has no arrayBuffer(); browsers' does.
if (!('arrayBuffer' in File.prototype)) {
  Object.defineProperty(File.prototype, 'arrayBuffer', {
    value(this: File) {
      return new Promise<ArrayBuffer>((resolve) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result as ArrayBuffer);
        r.readAsArrayBuffer(this);
      });
    },
  });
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

async function openUpload() {
  boot('/connect');
  await userEvent.click(await screen.findByRole('button', { name: /Upload files/ }));
  return screen.getByRole('region', { name: 'Upload files' });
}

const pdf = (name: string) => new File(['%PDF-1.4'], name, { type: 'application/pdf' });

describe('uploads', () => {
  it('a supplier list goes up as the raw file and opens the confirm screen', async () => {
    let sent: { type: string | null; name: string | null; body: string } | null = null;
    server.use(
      http.post(`${API}/v1/uploads/spreadsheet`, async ({ request }) => {
        sent = { type: request.headers.get('Content-Type'), name: new URL(request.url).searchParams.get('file_name'), body: await request.text() };
        return HttpResponse.json({ id: PENDING, name: 'suppliers', kind: 'upload' }, { status: 201 });
      }),
    );
    const panel = await openUpload();
    expect(within(panel).getByText('CSV or Excel (.xlsx), up to 4 MB')).toBeInTheDocument();
    await userEvent.upload(within(panel).getByLabelText(/Supplier list/), new File(['Name,Country\nA,Taiwan\n'], 'suppliers.csv', { type: 'text/csv' }));
    await vi.waitFor(() => expect(window.location.pathname).toBe(`/sources/${PENDING}/confirm`));
    expect(sent).toEqual({ type: 'application/octet-stream', name: 'suppliers.csv', body: 'Name,Country\nA,Taiwan\n' });
  });

  it('says what to do with a file it cannot take, before sending it', async () => {
    const panel = await openUpload();
    await userEvent.upload(within(panel).getByLabelText(/Supplier list/), new File(['x'], 'old.xls'), { applyAccept: false });
    expect(within(panel).getByRole('alert')).toHaveTextContent('This is an older Excel file (.xls). Save it as .xlsx or .csv and upload it again.');
    expect(window.location.pathname).toBe('/connect');
  });

  it('shows the server’s reason when a sheet cannot be read', async () => {
    server.use(
      http.post(`${API}/v1/uploads/spreadsheet`, () =>
        HttpResponse.json({ type: 'about:blank', title: 'x', status: 422, code: 'validation_failed', detail: 'The file has no rows under its header.' }, { status: 422, headers: { 'Content-Type': 'application/problem+json' } }),
      ),
    );
    const panel = await openUpload();
    await userEvent.upload(within(panel).getByLabelText(/Supplier list/), new File(['Name\n'], 'empty.csv', { type: 'text/csv' }));
    expect(await within(panel).findByRole('alert')).toHaveTextContent('no rows under its header');
  });

  it('invoices and orders: read, checked, fixed and saved as one source', async () => {
    let saved: { name: string; files: unknown[]; documents: { supplier: string; number: string; total: number | null }[]; model: string } | null = null;
    server.use(
      http.post(`${API}/v1/uploads/documents`, async ({ request }) => {
        saved = (await request.json()) as typeof saved;
        return HttpResponse.json({ id: PENDING, name: 'Invoices and orders', kind: 'upload' }, { status: 201 });
      }),
    );
    const panel = await openUpload();
    await userEvent.upload(within(panel).getByLabelText(/Invoices and purchase orders/), [pdf('anatolia.pdf'), pdf('pearl-river.pdf'), pdf('locked.pdf')]);
    const dialog = await screen.findByRole('dialog', { name: 'Check what we read' });
    expect(await within(dialog).findByText('3 documents from 1 supplier. Fix anything misread, then save.')).toBeInTheDocument();
    expect(within(dialog).getByText('This PDF has a password. Save it without one and add it again.')).toBeInTheDocument();
    expect(within(dialog).getByText('2 documents')).toBeInTheDocument();

    // the circuit-board invoice came back without its supplier
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save 3 documents' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Name the supplier on 1 document to save.');
    const board = within(dialog).getByRole('region', { name: 'Invoice PR-88210' });
    expect(within(board).getByLabelText('Supplier')).toHaveAttribute('aria-invalid', 'true');
    await userEvent.type(within(board).getByLabelText('Supplier'), 'Pearl River Boards');
    await userEvent.clear(within(board).getByLabelText('Total'));
    await userEvent.type(within(board).getByLabelText('Total'), '241,500');
    // one of the duplicates is left out
    await userEvent.click(within(dialog).getByRole('button', { name: 'Leave out Invoice AN-24163' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save 2 documents' }));

    await vi.waitFor(() => expect(window.location.pathname).toBe(`/sources/${PENDING}/confirm`));
    expect(saved!.name).toBe('Invoices and orders');
    expect(saved!.model).toBe('groq:vision-test');
    expect(saved!.files).toEqual([{ name: 'anatolia.pdf', pages: 1 }, { name: 'pearl-river.pdf', pages: 1 }]);
    // the document that needed a supplier was shown first
    expect(saved!.documents.map((d) => [d.supplier, d.number, d.total])).toEqual([
      ['Pearl River Boards', 'PR-88210', 241500],
      ['Anatolia Fasteners', 'AN-24117', 360660],
    ]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('says when only the first pages of a long file were read, and when nothing was found', async () => {
    server.use(http.post(`${API}/v1/uploads/documents/read`, () => HttpResponse.json({ documents: [], model: 'groq:vision-test' })));
    const panel = await openUpload();
    await userEvent.upload(within(panel).getByLabelText(/Invoices and purchase orders/), [pdf('long.pdf')]);
    const dialog = await screen.findByRole('dialog', { name: 'Check what we read' });
    expect(await within(dialog).findByText('No invoice or order found · first 1 of 9 pages')).toBeInTheDocument();
    expect(within(dialog).getByText('No invoice or purchase order was found in these files.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
