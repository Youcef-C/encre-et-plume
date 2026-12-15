import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdminSupportTicketDetail, AdminSupportTicketsResponse, AccountSummary } from '@encre-et-plume/shared';
import { SessionContext } from '../lib/session';
import SupportAdmin from '../components/admin/SupportAdmin';
import { ADMIN_SECTIONS } from '../components/admin/sections';

const api = vi.hoisted(() => ({ getAdminSupportTickets: vi.fn(), getAdminSupportTicket: vi.fn(), updateAdminSupportTicket: vi.fn(), replyToSupportTicket: vi.fn(), resendSupportReply: vi.fn(), addSupportTicketNote: vi.fn() }));
vi.mock('../lib/api', () => api);
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const item = { id: 't1', category: 'bug', subject: 'Le lecteur plante', name: 'Yuki', status: 'new', assigneeName: null, createdAt: '2026-12-01T10:00:00.000Z' } as const;
const LIST: AdminSupportTicketsResponse = { items: [item, { ...item, id: 't2', category: 'account', subject: 'Mot de passe', name: 'Sam', status: 'open' }], total: 2, page: 1, pageSize: 20 };
const DETAIL: AdminSupportTicketDetail = {
  ...item, email: 'yuki@example.com', message: 'Le lecteur plante\nSur la page 3', context: { url: '/oeuvre/x', userAgent: 'Firefox', requestId: 'req-9' }, accountSlug: 'yuki', assigneeId: null, events: [],
};
const staff = { id: 'me', role: 'maintainer' } as AccountSummary;
const ui = () => render(<SessionContext.Provider value={{ account: staff } as never}><SupportAdmin /></SessionContext.Provider>);

beforeEach(() => {
  api.getAdminSupportTickets.mockReset().mockResolvedValue(LIST);
  api.getAdminSupportTicket.mockReset().mockResolvedValue(DETAIL);
  api.updateAdminSupportTicket.mockReset().mockResolvedValue({ ...DETAIL, status: 'open' });
  api.replyToSupportTicket.mockReset().mockResolvedValue({ ...DETAIL, status: 'open', events: [{ id: 'e1', kind: 'reply', body: 'Corrigé.', detail: null, actorName: 'Moi', createdAt: '2026-12-02T10:00:00.000Z' }] });
  api.addSupportTicketNote.mockReset();
});

describe('SupportAdmin (AD-14)', () => {
  it('is an admin and maintainer section', () => {
    expect(ADMIN_SECTIONS.find((s) => s.href === '/admin/assistance')).toMatchObject({ label: 'Assistance', roles: ['admin', 'maintainer'] });
  });

  it('lists the open tickets by default with the five columns and text statuses', async () => {
    ui();
    expect(await screen.findByText('Le lecteur plante')).toBeInTheDocument();
    for (const h of ['Sujet', 'Expéditeur', 'Statut', 'Date', 'Action']) expect(screen.getByRole('columnheader', { name: h })).toBeInTheDocument();
    expect(api.getAdminSupportTickets).toHaveBeenCalledWith({ status: 'active', category: '', page: 1 });
    expect(screen.getByText('Nouveau')).toBeInTheDocument();
    expect(screen.getByText('Ouvert')).toBeInTheDocument();
  });

  it('shows an empty state', async () => {
    api.getAdminSupportTickets.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
    ui();
    expect(await screen.findByText('Aucun ticket')).toBeInTheDocument();
  });

  it('opens the ticket with the message, the sender profile link and the bug context', async () => {
    const user = userEvent.setup();
    ui();
    await user.click(await screen.findByRole('button', { name: /Ouvrir le ticket de Yuki/ }));
    const dialog = await screen.findByRole('dialog', { name: "Ticket d'assistance" });
    expect(await within(dialog).findByRole('link', { name: 'Yuki' })).toHaveAttribute('href', '/yuki');
    expect(within(dialog).getByText('req-9')).toBeInTheDocument();
    expect(within(dialog).getByText('Firefox')).toBeInTheDocument();
  });

  it('replies by e-mail, and refuses an empty reply', async () => {
    const user = userEvent.setup();
    ui();
    await user.click(await screen.findByRole('button', { name: /Ouvrir le ticket de Yuki/ }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('req-9');
    await user.click(within(dialog).getByRole('button', { name: 'Répondre par e-mail' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Écrivez un message');
    expect(api.replyToSupportTicket).not.toHaveBeenCalled();
    await user.type(within(dialog).getByLabelText('Réponse ou note interne'), 'Corrigé.');
    await user.click(within(dialog).getByRole('button', { name: 'Répondre par e-mail' }));
    expect(api.replyToSupportTicket).toHaveBeenCalledWith('t1', 'Corrigé.');
    expect(await within(dialog).findByText(/réponse envoyée par Moi/)).toBeInTheDocument();
  });

  it('assigns the ticket to the signed-in staff member', async () => {
    const user = userEvent.setup();
    ui();
    await user.click(await screen.findByRole('button', { name: /Ouvrir le ticket de Yuki/ }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('req-9');
    await user.click(within(dialog).getByRole('button', { name: "Me l'attribuer" }));
    expect(api.updateAdminSupportTicket).toHaveBeenCalledWith('t1', { assigneeId: 'me', expectedAssigneeId: null });
  });

  it('a reply whose e-mail was not queued says so and can be sent again', async () => {
    const pending = { ...DETAIL, events: [{ id: 'e1', kind: 'reply', body: 'Corrigé.', detail: { delivery: 'pending' }, actorName: 'Moi', createdAt: '2026-12-02T10:00:00.000Z' }] } as AdminSupportTicketDetail;
    api.getAdminSupportTicket.mockResolvedValue(pending);
    api.resendSupportReply.mockResolvedValue({ ...pending, events: [{ ...pending.events[0], detail: { delivery: 'sent' } }] });
    const user = userEvent.setup();
    ui();
    await user.click(await screen.findByRole('button', { name: /Ouvrir le ticket de Yuki/ }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Réponse non envoyée')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Renvoyer' }));
    expect(api.resendSupportReply).toHaveBeenCalledWith('t1', 'e1');
    expect(await within(dialog).findByText(/réponse envoyée par Moi/)).toBeInTheDocument();
    expect(within(dialog).queryByText('Réponse non envoyée')).toBeNull();
  });

  it('names the assignee in the trail and only offers the moves the flow allows', async () => {
    api.getAdminSupportTicket.mockResolvedValue({ ...DETAIL, status: 'resolved', events: [{ id: 'e2', kind: 'assign', body: null, detail: { to: 'me', toName: 'Sam Roche' }, actorName: 'Sam Roche', createdAt: '2026-12-02T10:00:00.000Z' }] });
    const user = userEvent.setup();
    ui();
    await user.click(await screen.findByRole('button', { name: /Ouvrir le ticket de Yuki/ }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/ticket attribué à Sam Roche/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('combobox', { name: /Statut/ }));
    expect(screen.queryByRole('option', { name: 'Nouveau' })).toBeNull();
    expect(screen.getByRole('option', { name: 'Ouvert' })).toBeInTheDocument();
  });
});
