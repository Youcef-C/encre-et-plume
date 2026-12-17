import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { AddEditorAccountRequest } from '@encre-et-plume/shared';
import { EDITOR_ACCOUNTS_LIST_SPEC, EditorAccountsAdminService } from './editor-accounts-admin.service';
import { parseAdminListQuery } from '../admin-list/admin-list';
import type { PrismaService } from '../prisma/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';

const row = (over = {}) => ({
  id: 'r1', accountId: 'a1', houseName: 'Maison Kodama', website: null, message: null, status: 'pending',
  createdAt: new Date(0), decidedAt: null, decisionNote: null,
  account: { displayName: 'Yuki', email: 'y@x.fr' }, decidedBy: null, ...over,
});

function build() {
  const tx = {
    editorVerificationRequest: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }), findUnique: jest.fn().mockResolvedValue({ accountId: 'a1', houseName: 'Maison Kodama', website: 'https://kodama.fr' }),
      create: jest.fn().mockResolvedValue({ id: 'r9' }), update: jest.fn().mockResolvedValue({}),
    },
    publisherHouse: { upsert: jest.fn().mockResolvedValue({}) }, // Task 35
    account: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), findUnique: jest.fn().mockResolvedValue({ role: 'utilisateur', verified: false, deletedAt: null }) },
    roleChangeAudit: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    editorVerificationRequest: {
      findMany: jest.fn().mockResolvedValue([row()]), count: jest.fn().mockResolvedValue(1),
      findUnique: jest.fn().mockResolvedValue(row()),
    },
    publisherHouse: { count: jest.fn().mockResolvedValue(0) },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const notifications = { create: jest.fn().mockResolvedValue(null) };
  const service = new EditorAccountsAdminService(prisma as unknown as PrismaService, notifications as unknown as NotificationsService);
  return { prisma, tx, notifications, service };
}

describe('EditorAccountsAdminService (AD-3)', () => {
  const q = (o: object = {}) => ({ ...parseAdminListQuery({}, EDITOR_ACCOUNTS_LIST_SPEC), ...o });

  it('lists one page, newest request first by default', async () => {
    const { service, prisma } = build();
    const r = await service.list({ ...q(), page: 2 });
    const arg = prisma.editorVerificationRequest.findMany.mock.calls[0][0];
    expect(arg).toMatchObject({ where: {}, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: 25, take: 25 });
    expect(r).toMatchObject({ total: 1, page: 2, size: 25 });
    expect(r.items[0]).toMatchObject({ id: 'r1', accountName: 'Yuki', houseName: 'Maison Kodama', status: 'pending' });
  });

  it('filters by status and dates, searches house and person, sorts by person', async () => {
    const { service, prisma } = build();
    await service.list(q({ q: 'kodama', sort: 'accountName', dir: 'asc', filters: { status: ['pending', 'rejected'], createdTo: ['2026-12-31'] } }));
    const arg = prisma.editorVerificationRequest.findMany.mock.calls[0][0];
    expect(arg.where).toMatchObject({ status: { in: ['pending', 'rejected'] }, createdAt: { lte: new Date('2026-12-31T22:59:59.999Z') } });
    expect(arg.where.OR).toHaveLength(4); // Task 35: the house name too
    expect(arg.orderBy).toEqual([{ account: { displayName: 'asc' } }, { id: 'desc' }]);
  });

  it('refuses an unknown status, key or sort', async () => {
    const { service } = build();
    await expect(service.list(q({ filters: { status: ['x'] } }))).rejects.toThrow(BadRequestException);
    expect(() => parseAdminListQuery({ nope: '1' }, EDITOR_ACCOUNTS_LIST_SPEC)).toThrow(BadRequestException);
    expect(() => parseAdminListQuery({ sort: 'website' }, EDITOR_ACCOUNTS_LIST_SPEC)).toThrow(BadRequestException);
  });

  it('exports the requests as CSV rows', async () => {
    const { service } = build();
    expect(await service.exportRows(q(), 0, 10)).toEqual([[new Date(0), 'Maison Kodama', 'Yuki', 'y@x.fr', null, 'En attente', null, null, null]]);
  });

  it('bulk verify runs the single decide per id and reports a stale one', async () => {
    const { service, tx } = build();
    tx.editorVerificationRequest.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    const B = '0190aaaa-0000-7000-8000-000000000001';
    const C = '0190aaaa-0000-7000-8000-000000000002';
    const r = await service.bulk('admin-1', 'verify', undefined, [B, C]);
    expect(r.done).toBe(1);
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0].id).toBe(C);
  });

  it('bulk reject needs one reason up front', async () => {
    const { service, tx } = build();
    expect(() => service.bulk('admin-1', 'reject', ' ', ['0190aaaa-0000-7000-8000-000000000001'])).toThrow(BadRequestException);
    expect(tx.editorVerificationRequest.updateMany).not.toHaveBeenCalled();
  });

  it('counts pending requests', async () => {
    const { service, prisma } = build();
    prisma.editorVerificationRequest.count.mockResolvedValue(3);
    prisma.publisherHouse.count.mockResolvedValue(2);
    expect(await service.counts()).toEqual({ pending: 3, pendingNames: 2 });
    expect(prisma.publisherHouse.count).toHaveBeenCalledWith({ where: { pendingName: { not: null } } });
  });

  describe('Task 35: the house', () => {
    it('an approved row shows the house name and its waiting name change; other rows keep the requested name', async () => {
      const { service, prisma } = build();
      const house = { name: 'Éditions Kodama', pendingName: 'Kodama Manga' };
      prisma.editorVerificationRequest.findMany.mockResolvedValue([
        row({ status: 'approved', account: { displayName: 'Yuki', email: 'y@x.fr', publisherHouse: house } }),
        row({ id: 'r2', status: 'rejected', account: { displayName: 'Yuki', email: 'y@x.fr', publisherHouse: house } }),
        row({ id: 'r3', status: 'approved' }), // no house row yet: the approved request's name
      ]);
      const r = await service.list(q());
      expect(r.items.map((i) => [i.houseName, i.pendingHouseName])).toEqual([
        ['Éditions Kodama', 'Kodama Manga'],
        ['Maison Kodama', null],
        ['Maison Kodama', null],
      ]);
      expect(prisma.editorVerificationRequest.findMany.mock.calls[0][0].include.account.select.publisherHouse).toEqual({ select: { name: true, pendingName: true } });
    });

    it('« Changement de nom en attente »: yes = approved rows whose house waits for a decision, no = the others; the search reaches the house name', async () => {
      const { service, prisma } = build();
      const waiting = { status: 'approved', account: { publisherHouse: { is: { pendingName: { not: null } } } } };
      await service.list(q({ filters: { nameChange: ['yes'], status: ['approved'] } }));
      expect(prisma.editorVerificationRequest.findMany.mock.calls[0][0].where).toMatchObject({ status: { in: ['approved'] }, AND: [waiting] });
      await service.list(q({ filters: { nameChange: ['no'] } }));
      expect(prisma.editorVerificationRequest.findMany.mock.calls[1][0].where).toMatchObject({ AND: [{ NOT: waiting }] });
      await service.list(q({ q: 'kodama' }));
      expect(prisma.editorVerificationRequest.findMany.mock.calls[2][0].where.OR).toContainEqual({ account: { publisherHouse: { is: { name: { contains: 'kodama', mode: 'insensitive' } } } } });
      await expect(service.list(q({ filters: { nameChange: ['maybe'] } }))).rejects.toThrow(BadRequestException);
      expect(parseAdminListQuery({ nameChange: 'yes' }, EDITOR_ACCOUNTS_LIST_SPEC).filters).toEqual({ nameChange: ['yes'] });
    });

    it('approving a request founds the house from it, in the same transaction', async () => {
      const { service, tx } = build();
      await service.decide('r1', 'admin-1', { decision: 'verify' });
      expect(tx.publisherHouse.upsert).toHaveBeenCalledWith({
        where: { accountId: 'a1' },
        create: { accountId: 'a1', name: 'Maison Kodama', website: 'https://kodama.fr' },
        update: { name: 'Maison Kodama', website: 'https://kodama.fr', pendingName: null, pendingNameAt: null },
      });
      tx.publisherHouse.upsert.mockClear();
      await service.decide('r1', 'admin-1', { decision: 'reject', reason: 'Site introuvable' });
      expect(tx.publisherHouse.upsert).not.toHaveBeenCalled();
    });

    it('an admin-added account gets its house in the same transaction; no site keeps the current one', async () => {
      const { service, tx } = build();
      tx.account.findUnique.mockResolvedValue({ role: 'editor', verified: false, deletedAt: null });
      await service.add('admin-1', { accountId: 'a1', houseName: ' Éditions Lotus ' });
      expect(tx.publisherHouse.upsert).toHaveBeenCalledWith({
        where: { accountId: 'a1' },
        create: { accountId: 'a1', name: 'Éditions Lotus', website: null },
        update: { name: 'Éditions Lotus', pendingName: null, pendingNameAt: null },
      });
    });

    it('a failed approval founds nothing (the house write is inside the rolled-back transaction)', async () => {
      const { service, tx } = build();
      tx.account.updateMany.mockResolvedValue({ count: 0 });
      await expect(service.decide('r1', 'admin-1', { decision: 'verify' })).rejects.toThrow(ConflictException);
      expect(tx.publisherHouse.upsert).not.toHaveBeenCalled();
    });
  });

  it('verify: one transaction flips the request AND Account.verified, then notifies', async () => {
    const { service, tx, notifications } = build();
    await service.decide('r1', 'admin-1', { decision: 'verify' });
    expect(tx.editorVerificationRequest.updateMany).toHaveBeenCalledWith({
      where: { id: 'r1', status: 'pending' },
      data: expect.objectContaining({ status: 'approved', decidedById: 'admin-1', decidedAt: expect.any(Date) }),
    });
    expect(tx.account.updateMany).toHaveBeenCalledWith({ where: { id: 'a1', role: 'editor', deletedAt: null }, data: { verified: true } });
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: 'a1', type: 'editor_verification' }));
  });

  it('reject needs a reason and never touches the account flag', async () => {
    const { service, tx, notifications } = build();
    await expect(service.decide('r1', 'admin-1', { decision: 'reject', reason: '  ' })).rejects.toThrow(BadRequestException);
    expect(tx.editorVerificationRequest.updateMany).not.toHaveBeenCalled();
    await service.decide('r1', 'admin-1', { decision: 'reject', reason: ' Site introuvable ' });
    expect(tx.editorVerificationRequest.updateMany).toHaveBeenCalledWith({
      where: { id: 'r1', status: 'pending' },
      data: expect.objectContaining({ status: 'rejected', decisionNote: 'Site introuvable' }),
    });
    expect(tx.account.updateMany).not.toHaveBeenCalled();
    expect(notifications.create.mock.calls[0][0].message).toContain('Site introuvable');
  });

  it('a stale decision is 409 (no account write, no notification); unknown id is 404', async () => {
    const { service, tx, prisma, notifications } = build();
    tx.editorVerificationRequest.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.decide('r1', 'admin-1', { decision: 'verify' })).rejects.toThrow(ConflictException);
    expect(tx.account.updateMany).not.toHaveBeenCalled();
    expect(notifications.create).not.toHaveBeenCalled();
    prisma.editorVerificationRequest.findUnique.mockResolvedValue(null);
    await expect(service.decide('nope', 'admin-1', { decision: 'verify' })).rejects.toThrow(NotFoundException);
  });

  it('verify only touches a live editor account; otherwise 409 and no notification', async () => {
    const { service, tx, notifications } = build();
    await service.decide('r1', 'admin-1', { decision: 'verify' });
    expect(tx.account.updateMany).toHaveBeenCalledWith({ where: { id: 'a1', role: 'editor', deletedAt: null }, data: { verified: true } });
    tx.account.updateMany.mockResolvedValue({ count: 0 });
    notifications.create.mockClear();
    await expect(service.decide('r1', 'admin-1', { decision: 'verify' })).rejects.toThrow(ConflictException);
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it('Task 26: approving a member converts the account to a verified editor, audited, in the same transaction', async () => {
    const { service, tx, notifications } = build();
    tx.account.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
    await service.decide('r1', 'admin-1', { decision: 'verify' });
    expect(tx.account.updateMany).toHaveBeenLastCalledWith({ where: { id: 'a1', role: 'utilisateur', deletedAt: null }, data: { role: 'editor', verified: true } });
    expect(tx.roleChangeAudit.create).toHaveBeenCalledWith({
      data: { userId: 'a1', oldRole: 'utilisateur', newRole: 'editor', changedBy: 'admin-1', reason: "Demande d'accès à l'espace édition approuvée" },
    });
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: 'a1', message: expect.stringContaining('vérifié') }));
  });

  it('Task 26: an already editor account is only verified (no role change, no audit row)', async () => {
    const { service, tx } = build();
    await service.decide('r1', 'admin-1', { decision: 'verify' });
    expect(tx.account.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.roleChangeAudit.create).not.toHaveBeenCalled();
  });

  it('Task 26: any other role or a deleted account at decision time is a 409 (rolled back), and a rejection never changes the role', async () => {
    const { service, tx } = build();
    tx.account.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.decide('r1', 'admin-1', { decision: 'verify' })).rejects.toThrow(ConflictException);
    expect(tx.roleChangeAudit.create).not.toHaveBeenCalled();
    tx.account.updateMany.mockClear();
    await service.decide('r1', 'admin-1', { decision: 'reject', reason: 'Site introuvable' });
    expect(tx.account.updateMany).not.toHaveBeenCalled();
    expect(tx.roleChangeAudit.create).not.toHaveBeenCalled();
  });

  describe('Task 26: add (an admin adds a publisher account)', () => {
    const dto = (o: Partial<AddEditorAccountRequest> = {}): AddEditorAccountRequest => ({ accountId: 'a1', houseName: '  Éditions Lotus ', ...o });

    it('creates an approved request and converts the member, audited, in one transaction, then notifies', async () => {
      const { service, tx, prisma, notifications } = build();
      tx.account.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
      prisma.editorVerificationRequest.findUnique.mockResolvedValue(row({ id: 'r9', status: 'approved' }));
      const r = await service.add('admin-1', dto({ website: ' https://lotus.fr ', note: ' Rencontrée au salon ' }));
      expect(tx.editorVerificationRequest.create).toHaveBeenCalledWith({ data: { accountId: 'a1', houseName: 'Éditions Lotus', website: 'https://lotus.fr', decidedById: 'admin-1' } });
      expect(tx.editorVerificationRequest.update).toHaveBeenCalledWith({
        where: { id: 'r9' },
        data: { status: 'approved', decidedAt: expect.any(Date), decidedById: 'admin-1', decisionNote: 'Rencontrée au salon' },
      });
      expect(tx.roleChangeAudit.create).toHaveBeenCalledWith({
        data: { userId: 'a1', oldRole: 'utilisateur', newRole: 'editor', changedBy: 'admin-1', reason: "Compte éditeur ajouté par l'administration" },
      });
      expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ recipientId: 'a1', refId: 'r9', type: 'editor_verification' }));
      expect(r).toMatchObject({ id: 'r9', status: 'approved' });
    });

    it('verifies an unverified editor without a role change; empty optional fields are null', async () => {
      const { service, tx } = build();
      tx.account.findUnique.mockResolvedValue({ role: 'editor', verified: false, deletedAt: null });
      await service.add('admin-1', dto({ website: ' ', note: '' }));
      expect(tx.editorVerificationRequest.create).toHaveBeenCalledWith({ data: { accountId: 'a1', houseName: 'Éditions Lotus', website: null, decidedById: 'admin-1' } });
      expect(tx.editorVerificationRequest.update.mock.calls[0][0].data.decisionNote).toBeNull();
      expect(tx.roleChangeAudit.create).not.toHaveBeenCalled();
    });

    it('404 for a missing or deleted account, 400 for staff, 409 for a verified editor; nothing written', async () => {
      const cases: [unknown, unknown, string?][] = [
        [null, NotFoundException],
        [{ role: 'utilisateur', verified: false, deletedAt: new Date() }, NotFoundException],
        [{ role: 'maintainer', verified: false, deletedAt: null }, BadRequestException],
        [{ role: 'admin', verified: false, deletedAt: null }, BadRequestException],
        [{ role: 'editor', verified: true, deletedAt: null }, ConflictException, 'Compte déjà vérifié'],
      ];
      for (const [account, err, message] of cases) {
        const { service, tx, notifications } = build();
        tx.account.findUnique.mockResolvedValue(account);
        const p = service.add('admin-1', dto());
        await expect(p).rejects.toThrow(err as never);
        if (message) await expect(p).rejects.toThrow(message);
        expect(tx.editorVerificationRequest.create).not.toHaveBeenCalled();
        expect(notifications.create).not.toHaveBeenCalled();
      }
    });

    it('a pending request already open for the account is a 409 that points to the list', async () => {
      const { service, tx, notifications } = build();
      tx.editorVerificationRequest.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 'P2002' }));
      await expect(service.add('admin-1', dto())).rejects.toThrow('Une demande est déjà en attente : traitez-la dans la liste.');
      expect(tx.roleChangeAudit.create).not.toHaveBeenCalled();
      expect(notifications.create).not.toHaveBeenCalled();
    });
  });

  it('a failing notification never undoes the decision', async () => {
    const { service, notifications } = build();
    notifications.create.mockRejectedValue(new Error('down'));
    await expect(service.decide('r1', 'admin-1', { decision: 'verify' })).resolves.toBeDefined();
  });
});
