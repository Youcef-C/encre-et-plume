import { BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { SupportAdminController } from './support-admin.controller';
import { SUPPORT_LIST_SPEC, SupportAdminService } from './support-admin.service';
import { parseAdminListQuery } from '../admin-list/admin-list';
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
      supportTicketEvent: { create: jest.fn().mockResolvedValue({ id: 'ev1' }), update: jest.fn().mockResolvedValue({}), findFirst: jest.fn() },
      account: { findFirst: jest.fn().mockResolvedValue({ id: STAFF, displayName: 'Sam' }) },
    };
    prisma.$transaction = jest.fn((fn: (tx: unknown) => unknown) => fn(prisma));
    email = { send: jest.fn().mockResolvedValue(undefined) };
    svc = new SupportAdminService(prisma, email as never);
  });

  const q = (o: object = {}) => parseAdminListQuery({}, SUPPORT_LIST_SPEC) && { ...parseAdminListQuery({}, SUPPORT_LIST_SPEC), ...o };

  it('lists everything newest first, paginated', async () => {
    const r = await svc.list({ ...q(), page: 2 });
    const arg = prisma.supportTicket.findMany.mock.calls[0][0];
    expect(arg.where).toEqual({});
    expect(arg.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    expect(arg).toMatchObject({ skip: 25, take: 25 });
    expect(r).toMatchObject({ total: 1, page: 2, size: 25, items: [{ id: T, subject: 'Le lecteur plante', status: 'new' }] });
  });

  it('filters by status, category, assignment, dates and search', async () => {
    await svc.list(q({ q: 'plante', filters: { status: ['new', 'open'], category: ['bug'], assigned: ['no'], createdFrom: ['2026-12-01'] } }));
    expect(prisma.supportTicket.findMany.mock.calls[0][0].where).toEqual({
      status: { in: ['new', 'open'] }, category: { in: ['bug'] }, assigneeId: null, createdAt: { gte: new Date('2026-11-30T23:00:00.000Z') },
      OR: [{ message: { contains: 'plante', mode: 'insensitive' } }, { name: { contains: 'plante', mode: 'insensitive' } }, { email: { contains: 'plante', mode: 'insensitive' } }],
    });
  });

  it('sorts by assignee name', async () => {
    await svc.list(q({ sort: 'assignee', dir: 'asc' }));
    expect(prisma.supportTicket.findMany.mock.calls[0][0].orderBy).toEqual([{ assignee: { displayName: 'asc' } }, { id: 'desc' }]);
  });

  it('refuses an unknown filter value or key', async () => {
    await expect(svc.list(q({ filters: { status: ['archived'] } }))).rejects.toBeInstanceOf(BadRequestException);
    expect(() => parseAdminListQuery({ foo: '1' }, SUPPORT_LIST_SPEC)).toThrow(BadRequestException);
    expect(() => parseAdminListQuery({ sort: 'message' }, SUPPORT_LIST_SPEC)).toThrow(BadRequestException);
  });

  it('exports rows without the message or the e-mail', async () => {
    const rows = await svc.exportRows(q({ ids: [T] }), 0, 10);
    expect(prisma.supportTicket.findMany.mock.calls[0][0].where).toEqual({ id: { in: [T] } });
    expect(rows[0]).toEqual([new Date('2026-12-01T10:00:00Z'), 'Le lecteur plante', 'Signaler un bug', 'Nouveau', 'Yuki', null]);
  });

  it('bulk close walks new to open to resolved through update, bulk assign skips what is already mine', async () => {
    prisma.supportTicket.findUnique.mockResolvedValueOnce({ status: 'new', assigneeId: null });
    const spy = jest.spyOn(svc, 'update').mockResolvedValue({} as never);
    expect(await svc.bulk(STAFF, 'close', [T])).toEqual({ done: 1, failed: [] });
    expect(spy.mock.calls.map((c) => c[2])).toEqual([{ status: 'open', expectedStatus: 'new' }, { status: 'resolved', expectedStatus: 'open' }]);
    spy.mockClear();
    prisma.supportTicket.findUnique.mockResolvedValueOnce({ status: 'open', assigneeId: STAFF });
    await svc.bulk(STAFF, 'assign', [T]);
    expect(spy).not.toHaveBeenCalled();
    prisma.supportTicket.findUnique.mockResolvedValueOnce({ status: 'open', assigneeId: null });
    await svc.bulk(STAFF, 'assign', [T]);
    expect(spy).toHaveBeenCalledWith(STAFF, T, { assigneeId: STAFF, expectedAssigneeId: null });
  });

  it('bulk reports a failed ticket and carries on', async () => {
    prisma.supportTicket.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ status: 'resolved', assigneeId: null });
    const T2 = '0190aaaa-0000-7000-8000-000000000002';
    expect(await svc.bulk(STAFF, 'close', [T, T2])).toEqual({ done: 1, failed: [{ id: T, reason: 'Ticket introuvable.' }] });
  });

  it('detail exposes the context and the profile slug of a live account, 404 otherwise', async () => {
    expect(await svc.detail(T)).toMatchObject({ email: 'yuki@example.com', context: { requestId: 'r1' }, accountSlug: 'yuki' });
    prisma.supportTicket.findUnique.mockResolvedValue(row({ account: { profileSlug: 'x', deletedAt: new Date() } }));
    expect((await svc.detail(T)).accountSlug).toBeNull();
    // A banned account's profile is not public (it 404s): the ticket names the person without a link.
    prisma.supportTicket.findUnique.mockResolvedValue(row({ account: { profileSlug: 'x', deletedAt: null, bannedAt: new Date() } }));
    expect((await svc.detail(T)).accountSlug).toBeNull();
    prisma.supportTicket.findUnique.mockResolvedValue(null);
    await expect(svc.detail(T)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a status change is a conditional update plus an audit event', async () => {
    await svc.update(STAFF, T, { status: 'open', expectedStatus: 'new' });
    expect(prisma.supportTicket.updateMany).toHaveBeenCalledWith({ where: { id: T, status: 'new' }, data: { status: 'open' } });
    expect(prisma.supportTicketEvent.create).toHaveBeenCalledWith({ data: { ticketId: T, actorId: STAFF, kind: 'status', detail: { from: 'new', to: 'open' } } });
  });

  it('a stale status change (updated since) is a 409 and writes no event', async () => {
    prisma.supportTicket.updateMany.mockResolvedValue({ count: 0 });
    await expect(svc.update(STAFF, T, { status: 'open', expectedStatus: 'new' })).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.supportTicketEvent.create).not.toHaveBeenCalled();
  });

  it('assigning requires a staff account, and is audited', async () => {
    await svc.update(STAFF, T, { assigneeId: STAFF, expectedAssigneeId: null });
    expect(prisma.account.findFirst.mock.calls[0][0].where).toMatchObject({ id: STAFF, role: { in: ['admin', 'maintainer'] } });
    expect(prisma.supportTicketEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: 'assign', detail: { from: null, to: STAFF, toName: 'Sam' } }) });
    prisma.account.findFirst.mockResolvedValue(null);
    await expect(svc.update(STAFF, T, { assigneeId: STAFF, expectedAssigneeId: null })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('unassigning needs no account lookup', async () => {
    prisma.supportTicket.findUnique.mockResolvedValue(row({ assigneeId: STAFF }));
    await svc.update(STAFF, T, { assigneeId: null, expectedAssigneeId: STAFF });
    expect(prisma.account.findFirst).not.toHaveBeenCalled();
    expect(prisma.supportTicket.updateMany).toHaveBeenCalledWith({ where: { id: T, assigneeId: STAFF }, data: { assigneeId: null } });
  });

  it('a reply is kept on the thread, queued to the submitter through the catalog, and opens a new ticket', async () => {
    await svc.reply(STAFF, T, 'Merci, corrigé.');
    expect(prisma.supportTicketEvent.create).toHaveBeenCalledWith({ data: { ticketId: T, actorId: STAFF, kind: 'reply', body: 'Merci, corrigé.', detail: { delivery: 'pending' } } });
    expect(prisma.supportTicket.updateMany).toHaveBeenCalledWith({ where: { id: T, status: 'new' }, data: { status: 'open' } });
    expect(prisma.supportTicketEvent.update).toHaveBeenCalledWith({ where: { id: 'ev1' }, data: { detail: { delivery: 'sent' } } });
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

  describe('stale clients and the status flow', () => {
    it('B with a stale panel cannot reopen or re-resolve a ticket A moved on: 409, nothing written', async () => {
      prisma.supportTicket.findUnique.mockResolvedValue(row({ status: 'resolved' })); // A resolved it since B loaded it as open
      await expect(svc.update(STAFF, T, { status: 'resolved', expectedStatus: 'open' })).rejects.toBeInstanceOf(ConflictException);
      await expect(svc.update(STAFF, T, { status: 'open', expectedStatus: 'open' })).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.supportTicket.updateMany).not.toHaveBeenCalled();
      expect(prisma.supportTicketEvent.create).not.toHaveBeenCalled();
    });

    it('B with a stale panel cannot overwrite the claim A just made', async () => {
      prisma.supportTicket.findUnique.mockResolvedValue(row({ assigneeId: 'a-staff' }));
      await expect(svc.update(STAFF, T, { assigneeId: STAFF, expectedAssigneeId: null })).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.supportTicket.updateMany).not.toHaveBeenCalled();
    });

    it('the conditional update itself carries the expected value (a race after the read is a 409 too)', async () => {
      prisma.supportTicket.updateMany.mockResolvedValue({ count: 0 });
      await expect(svc.update(STAFF, T, { assigneeId: STAFF, expectedAssigneeId: null })).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.supportTicket.updateMany).toHaveBeenCalledWith({ where: { id: T, assigneeId: null }, data: { assigneeId: STAFF } });
    });

    it('a change without its expected value is refused', async () => {
      await expect(svc.update(STAFF, T, { status: 'open' })).rejects.toBeInstanceOf(BadRequestException);
      await expect(svc.update(STAFF, T, { assigneeId: STAFF })).rejects.toBeInstanceOf(BadRequestException);
    });

    it.each([
      ['new', 'resolved'],
      ['open', 'new'],
      ['resolved', 'new'],
    ])('%s to %s is refused (nothing goes back to Nouveau, no skipping Ouvert)', async (from, to) => {
      prisma.supportTicket.findUnique.mockResolvedValue(row({ status: from }));
      await expect(svc.update(STAFF, T, { status: to as never, expectedStatus: from as never })).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.supportTicket.updateMany).not.toHaveBeenCalled();
    });

    it('a resolved ticket can be re-opened, an open one resolved', async () => {
      prisma.supportTicket.findUnique.mockResolvedValue(row({ status: 'resolved' }));
      await svc.update(STAFF, T, { status: 'open', expectedStatus: 'resolved' });
      expect(prisma.supportTicket.updateMany).toHaveBeenCalledWith({ where: { id: T, status: 'resolved' }, data: { status: 'open' } });
    });

    it('the thread keeps the NEWEST 200 events, shown oldest first', async () => {
      prisma.supportTicket.findUnique.mockResolvedValue(row({ events: [{ id: 'b', kind: 'note', body: 'new', detail: null, actor: null, createdAt: new Date('2026-12-02') }, { id: 'a', kind: 'note', body: 'old', detail: null, actor: null, createdAt: new Date('2026-12-01') }] }));
      const d = await svc.detail(T);
      expect(prisma.supportTicket.findUnique.mock.calls[0][0].include.events).toMatchObject({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 200 });
      expect(d.events.map((e) => e.id)).toEqual(['a', 'b']);
    });
  });

  describe('reply outbox', () => {
    it('an enqueue failure answers 503 and leaves the reply stored as pending, not marked sent', async () => {
      email.send.mockRejectedValue(new Error('redis down'));
      await expect(svc.reply(STAFF, T, 'Merci')).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(prisma.supportTicketEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: 'reply', detail: { delivery: 'pending' } }) });
      expect(prisma.supportTicketEvent.update).not.toHaveBeenCalled();
    });

    it('a failed mark-as-sent after a successful enqueue does not 500: the reply stays pending for the sweep', async () => {
      prisma.supportTicketEvent.update.mockRejectedValue(new Error('db blip'));
      await expect(svc.reply(STAFF, T, 'Merci')).resolves.toBeDefined();
      expect(email.send).toHaveBeenCalledTimes(1);
    });

    it('resend queues it again with the same key, then marks it sent; a sent one is left alone', async () => {
      const ev = { id: 'ev1', body: 'Merci', detail: { delivery: 'pending' }, ticket: { name: 'Yuki', email: 'yuki@example.com', message: 'm' } };
      prisma.supportTicketEvent.findFirst.mockResolvedValue(ev);
      await svc.resend(T, 'ev1');
      expect(email.send).toHaveBeenCalledWith('support_reply', 'yuki@example.com', { name: 'Yuki', reply: 'Merci', original: 'm' }, { idempotencyKey: 'support-reply-ev1' });
      expect(prisma.supportTicketEvent.update).toHaveBeenCalledTimes(1);
      email.send.mockClear();
      prisma.supportTicketEvent.findFirst.mockResolvedValue({ ...ev, detail: { delivery: 'sent' } });
      await svc.resend(T, 'ev1');
      expect(email.send).not.toHaveBeenCalled();
    });

    it('resend of an unknown reply is a 404; a failing resend is a 503', async () => {
      prisma.supportTicketEvent.findFirst.mockResolvedValue(null);
      await expect(svc.resend(T, 'x')).rejects.toBeInstanceOf(NotFoundException);
      prisma.supportTicketEvent.findFirst.mockResolvedValue({ id: 'ev1', body: 'm', detail: { delivery: 'pending' }, ticket: { name: 'a', email: 'b', message: 'c' } });
      email.send.mockRejectedValue(new Error('down'));
      await expect(svc.resend(T, 'ev1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    });
  });

  it('the controller is staff only (maintainer + admin) behind the DB-backed RolesGuard', () => {
    expect(Reflect.getMetadata('roles', SupportAdminController)).toEqual(['admin', 'maintainer']);
    expect(Reflect.getMetadata(GUARDS_METADATA, SupportAdminController)).toContain(RolesGuard);
  });
});

describe('SupportAdminController export (AD-1)', () => {
  it('logs admin_export, writes the header and a 400 on an unknown key', async () => {
    const svc = { count: jest.fn().mockResolvedValue(1), exportRows: jest.fn().mockResolvedValue([[new Date(0), 'S', 'Autre', 'Nouveau', 'Yuki', null]]) };
    const actionLog = { recordOrFail: jest.fn() };
    const out: string[] = [];
    const res = { setHeader: jest.fn(), write: jest.fn((x: string) => out.push(x)), end: jest.fn() };
    const c = new SupportAdminController(svc as never, { incrOrThrow: jest.fn().mockResolvedValue(1), expire: jest.fn() } as never, actionLog as never);
    await c.export({ accountId: 'a', headers: {} } as never, res as never, { status: 'new' });
    expect(out[0]).toBe('﻿Date;Sujet;Catégorie;Statut;Expéditeur;Responsable\r\n');
    expect(actionLog.recordOrFail).toHaveBeenCalledWith(expect.objectContaining({ action: 'admin_export', metadata: { list: 'support_tickets', filters: { status: ['new'] }, rows: 1 } }));
    await expect(c.export({ accountId: 'a', headers: {} } as never, res as never, { bogus: '1' })).rejects.toBeInstanceOf(BadRequestException);
  });
});
