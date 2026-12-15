import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { EditorAccountsAdminService } from './editor-accounts-admin.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';

const row = (over = {}) => ({
  id: 'r1', accountId: 'a1', houseName: 'Maison Kodama', website: null, message: null, status: 'pending',
  createdAt: new Date(0), decidedAt: null, decisionNote: null,
  account: { displayName: 'Yuki', email: 'y@x.fr' }, decidedBy: null, ...over,
});

function build() {
  const tx = {
    editorVerificationRequest: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), findUnique: jest.fn().mockResolvedValue({ accountId: 'a1' }) },
    account: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };
  const prisma = {
    editorVerificationRequest: {
      findMany: jest.fn().mockResolvedValue([row()]), count: jest.fn().mockResolvedValue(1),
      findUnique: jest.fn().mockResolvedValue(row()),
    },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const notifications = { create: jest.fn().mockResolvedValue(null) };
  const service = new EditorAccountsAdminService(prisma as unknown as PrismaService, notifications as unknown as NotificationsService);
  return { prisma, tx, notifications, service };
}

describe('EditorAccountsAdminService (AD-3)', () => {
  it('lists one page of the requested status, oldest pending first', async () => {
    const { service, prisma } = build();
    const r = await service.list('pending', 2);
    const q = prisma.editorVerificationRequest.findMany.mock.calls[0][0];
    expect(q).toMatchObject({ where: { status: 'pending' }, orderBy: { createdAt: 'asc' }, skip: 20, take: 20 });
    expect(r.items[0]).toMatchObject({ id: 'r1', accountName: 'Yuki', houseName: 'Maison Kodama', status: 'pending' });
  });

  it('counts pending requests', async () => {
    const { service, prisma } = build();
    prisma.editorVerificationRequest.count.mockResolvedValue(3);
    expect(await service.counts()).toEqual({ pending: 3 });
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

  it('a failing notification never undoes the decision', async () => {
    const { service, notifications } = build();
    notifications.create.mockRejectedValue(new Error('down'));
    await expect(service.decide('r1', 'admin-1', { decision: 'verify' })).resolves.toBeDefined();
  });
});
