import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../lib/api', () => ({ createReport: vi.fn() }));

import * as api from '../lib/api';
import ReportModal from '../components/report/ReportModal';

const target = { type: 'work' as const, id: 'w-1' };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.createReport).mockResolvedValue({ reportId: 'r1', status: 'queued' });
});

describe('ReportModal', () => {
  it('has a labelled reason radiogroup, a labelled Détails field, and blocks submit without a reason', async () => {
    render(<ReportModal target={target} onClose={vi.fn()} onSent={vi.fn()} />);
    expect(screen.getByRole('dialog', { name: /signaler/i })).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: /motif/i })).toBeInTheDocument();
    expect(screen.getAllByRole('radio').map((r) => r.textContent)).toEqual(['Spam', 'Contenu sensible', 'Usurpation', 'Autre']);
    expect(screen.getByLabelText(/détails/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Envoyer le signalement' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/choisissez un motif/i);
    expect(api.createReport).not.toHaveBeenCalled();
  });

  it('posts the reason and details, then calls onSent', async () => {
    const onSent = vi.fn();
    render(<ReportModal target={target} onClose={vi.fn()} onSent={onSent} />);
    await userEvent.click(screen.getByRole('radio', { name: 'Usurpation' }));
    await userEvent.type(screen.getByLabelText(/détails/i), 'Copie mon travail');
    await userEvent.click(screen.getByRole('button', { name: 'Envoyer le signalement' }));
    await waitFor(() =>
      expect(api.createReport).toHaveBeenCalledWith({
        targetType: 'work',
        targetId: 'w-1',
        reason: 'usurpation',
        details: 'Copie mon travail',
      }),
    );
    expect(onSent).toHaveBeenCalled();
  });

  it('keeps the selection and shows the error when the call fails', async () => {
    vi.mocked(api.createReport).mockRejectedValue({ message: 'Trop de signalements envoyés.' });
    const onSent = vi.fn();
    render(<ReportModal target={target} onClose={vi.fn()} onSent={onSent} />);
    await userEvent.click(screen.getByRole('radio', { name: 'Spam' }));
    await userEvent.click(screen.getByRole('button', { name: 'Envoyer le signalement' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Trop de signalements envoyés.');
    expect(screen.getByRole('radio', { name: 'Spam' })).toHaveAttribute('aria-checked', 'true');
    expect(onSent).not.toHaveBeenCalled();
  });

  it('reasons are one tab stop and arrow keys move and select', async () => {
    render(<ReportModal target={target} onClose={vi.fn()} onSent={vi.fn()} />);
    const radios = screen.getAllByRole('radio');
    expect(radios.map((r) => r.tabIndex)).toEqual([0, -1, -1, -1]);
    radios[0].focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(radios[1]).toHaveFocus();
    expect(radios[1]).toHaveAttribute('aria-checked', 'true');
    expect(radios.map((r) => r.tabIndex)).toEqual([-1, 0, -1, -1]);
    await userEvent.keyboard('{ArrowUp}{ArrowUp}');
    expect(radios[3]).toHaveAttribute('aria-checked', 'true');
  });

  it('Annuler closes without calling the API', async () => {
    const onClose = vi.fn();
    render(<ReportModal target={target} onClose={onClose} onSent={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(onClose).toHaveBeenCalled();
    expect(api.createReport).not.toHaveBeenCalled();
  });
});
