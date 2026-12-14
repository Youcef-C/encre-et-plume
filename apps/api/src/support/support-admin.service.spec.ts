import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { SupportAdminController } from './support-admin.controller';
import { SupportAdminService } from './support-admin.service';
import { RolesGuard } from '../auth/guards/roles.guard';

const T = '0190aaaa-0000-7000-8000-000000000001';
const STAFF = '0190aaaa-0000-7000-8000-0000000000aa';
const row = (o: object = {}) => ({
  id: T, category: 'bug', message: 'Le lecteur plante\nSur la page 3', name: 'Yuki', email: 'yuki@example.com', status: 'new', assigneeId: null,
  context: { url: '/oeuvre/x', requestId: 'r1' }, createdAt: new Date('2026-12-01T10:00:00Z'), assignee: null, account: { profileSlug: 'yuki', deletedAt: null }, events: [], ...o,
});

describe('SupportAdminService (AD-14)', () => {
  let prisma: any;
  let email: { send: jest.Mock };
  let svc: SupportAdminService;

  beforeEach(() => {
    prisma = {
      supportTicket: { findMany: jest.fn().mockResolvedValue([row()]), count: jest.fn().mockResolvedValue(1), findUnique: jest.fn().mockResolvedValue(row()), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      supportTicketEvent: { create: jest.fn().mockResolvedValue({ id: 'ev1' }) },
      account: { findFirst: jest.fn().mockResolvedValue({ id: STAFF }) },
    };
    prisma.$transaction = jest.fn((fn: (tx: unknown) => unknown) => fn(prisma));
    email = { send: jest.fn().mockResolvedValue(undefined) };
    svc = new SupportAdminService(prisma, email as never);
  });

  it('lists new + open by default, newest first, paginated', async () => {
    const r = await svc.list('active', undefined, 2);
    const arg = prisma.supportTicket.findMany.mock.calls[0][0];
    expect(arg.where).toEqual({ status: { in: ['new', 'open'] } });
    expect(arg.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    expect(arg).toMatchObject({ skip: 20, take: 20 });
    expect(r).toMatchObject({ total: 1, page: 2, items: [{ id: T, subject: 'Le lecteur plante', status: 'new' }] });
  });

  it('filters by status and category', async () => {
    await svc.list('resolved', 'bug', 1);
    expect(prisma.supportTicket.findMany.mock.calls[0][0].where).toEqual({ status: 'resolved', category: 'bug' });
  });

  it('detail exposes the context and the profile slug of a live account, 404 otherwise', async () => {
    expect(await svc.detail(T)).toMatchObject({ email: 'yuki@example.com', context: { requestId: 'r1' }, accountSlug: 'yuki' });
    prisma.supportTicket.findUnique.mockResolvedValue(row({ account: { profileSlug: 'x', deletedAt: new Date() } }));
    expect((await svc.detail(T)).accountSlug).toBeNull();
    prisma.supportTicket.findUnique.mockResolvedValue(null);
    await expect(svc.detail(T)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a status change is a conditional update plus an audit event', async () => {
    await svc.update(STAFF, T, { status: 'open' });
    expect(prisma.supportTicket.updateMany).toHaveBeenCalledWith({ where: { id: T, status: 'new' }, data: { status: 'open' } });
    expect(prisma.supportTicketEvent.create).toHaveBeenCalledWith({ data: { ticketId: T, actorId: STAFF, kind: 'status', detail: { from: 'new', to: 'open' } } });
  });

  it('a stale status change (updated since) is a 409 and writes no event', async () => {
    prisma.supportTicket.updateMany.mockResolvedValue({ count: 0 });
    await expect(svc.update(STAFF, T, { status: 'resolved' })).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.supportTicketEvent.create).not.toHaveBeenCalled();
  });

  it('assigning requires a staff account, and is audited', async () => {
    await svc.update(STAFF, T, { assigneeId: STAFF });
    expect(prisma.account.findFirst.mock.calls[0][0].where).toMatchObject({ id: STAFF, role: { in: ['admin', 'maintainer'] } });
    expect(prisma.supportTicketEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: 'assign', detail: { from: null, to: STAFF } }) });
    prisma.account.findFirst.mockResolvedValue(null);
    await expect(svc.update(STAFF, T, { assigneeId: STAFF })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('unassigning needs no account lookup', async () => {
    prisma.supportTicket.findUnique.mockResolvedValue(row({ assigneeId: STAFF }));
    await svc.update(STAFF, T, { assigneeId: null });
    expect(prisma.account.findFirst).not.toHaveBeenCalled();
    expect(prisma.supportTicket.updateMany).toHaveBeenCalledWith({ where: { id: T, assigneeId: STAFF }, data: { assigneeId: null } });
  });

  it('a reply is kept on the thread, queued to the submitter through the catalog, and opens a new ticket', async () => {
    await svc.reply(STAFF, T, 'Merci, corrigé.');
    expect(prisma.supportTicketEvent.create).toHaveBeenCalledWith({ data: { ticketId: T, actorId: STAFF, kind: 'reply', body: 'Merci, corrigé.' } });
    expect(prisma.supportTicket.updateMany).toHaveBeenCalledWith({ where: { id: T, status: 'new' }, data: { status: 'open' } });
    expect(email.send).toHaveBeenCalledWith('support_reply', 'yuki@example.com', { name: 'Yuki', reply: 'Merci, corrigé.', original: 'Le lecteur plante\nSur la page 3' }, { idempotencyKey: 'support-reply-ev1' });
  });

  it('a reply on an open ticket keeps its status', async () => {
    prisma.supportTicket.findUnique.mockResolvedValue(row({ status: 'open' }));
    await svc.reply(STAFF, T, 'ok');
    expect(prisma.supportTicket.updateMany).not.toHaveBeenCalled();
  });

  it('an internal note is an event and sends nothing', async () => {
    await svc.note(STAFF, T, 'Voir avec le support technique');
    expect(prisma.supportTicketEvent.create).toHaveBeenCalledWith({ data: { ticketId: T, actorId: STAFF, kind: 'note', body: 'Voir avec le support technique' } });
    expect(email.send).not.toHaveBeenCalled();
  });

  it('unknown ticket: 404 on reply and note', async () => {
    prisma.supportTicket.findUnique.mockResolvedValue(null);
    await expect(svc.reply(STAFF, T, 'x')).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.note(STAFF, T, 'x')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('the controller is staff only (maintainer + admin) behind the DB-backed RolesGuard', () => {
    expect(Reflect.getMetadata('roles', SupportAdminController)).toEqual(['admin', 'maintainer']);
    expect(Reflect.getMetadata(GUARDS_METADATA, SupportAdminController)).toContain(RolesGuard);
  });
});
