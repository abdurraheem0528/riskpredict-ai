import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const saveFile = vi.hoisted(() => vi.fn());
vi.mock('../../src/screens/agent/api', () => ({ saveFile, timeZone: () => 'Asia/Karachi' }));
vi.mock('../../src/app/Session', () => ({ useSession: () => ({ workspace: { id: 'w1', name: 'Kestrel Components' } }) }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('../../src/app/Toast', () => ({ useToast: () => toast }));

import { ExportMenu } from '../../src/app/ManagerBriefActions';
import { EXPORTS } from '../../src/app/exportFile';

const open = () => {
  render(<ExportMenu />);
  fireEvent.click(screen.getByRole('button', { name: 'Export' }));
  return within(screen.getByRole('dialog', { name: 'Export' }));
};

describe('the Export menu', () => {
  beforeEach(() => { saveFile.mockReset().mockResolvedValue(undefined); toast.mockReset(); });

  it('saves the executive brief as a PDF unless something else is chosen', async () => {
    const menu = open();
    fireEvent.click(menu.getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(saveFile).toHaveBeenCalledWith('w1', '/v1/agent/export?kind=executive_brief&format=pdf&timezone=Asia%2FKarachi'));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ text: 'Executive brief downloaded as PDF' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('offers Word for the brief, and each document only in its own formats', async () => {
    const menu = open();
    fireEvent.click(menu.getByRole('radio', { name: 'Word' }));
    fireEvent.click(menu.getByRole('radio', { name: /Board deck/ }));
    expect(menu.queryByRole('radio', { name: 'Word' })).toBeNull();
    expect(menu.getByRole('radio', { name: 'PowerPoint' })).toBeChecked();
    fireEvent.click(menu.getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(saveFile.mock.calls[0][1]).toContain('kind=board_deck&format=pptx'));
    expect(EXPORTS.flatMap((e) => e.formats)).not.toContain('txt');
  });

  it('says when a file could not be made, and tries again', async () => {
    saveFile.mockRejectedValueOnce(new Error('no'));
    const menu = open();
    fireEvent.click(menu.getByRole('button', { name: 'Download' }));
    expect(await menu.findByRole('alert')).toHaveTextContent('could not be made');
    fireEvent.click(menu.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
  });
});
