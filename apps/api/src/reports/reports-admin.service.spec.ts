import { ConflictException, NotFoundException, BadRequestException } from '@nestjs/common';
import { ReportsAdminService } from './reports-admin.service';

const row = (over: Record<string, unknown> = {}) => ({
  id: 'r1',
  targetType: 'work',
  targetId: 'w1',
  targetTitle: 'Néon Sutra',
  targetOwnerName: 'Aya',
  targetPath: '/oeuvre/neon-sutra',
  reason: 'spam',
  details: 'pub',
  status: 'queued',
  createdAt: new Date('2026-12-01'),
  resolvedAt: null,
  resolutionNote: null,
  reporter: { displayName: 'Théo' },
  resolvedBy: null,
  actions: [],
  ...over,
});

function make() {
  const tx = {
    report: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    reportAction: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    report: {
      findMany: jest.fn().mockResolvedValue([row()]),
      count: jest.fn().mockResolvedValue(1),
      findUnique: jest.fn().mockResolvedValue(row()),
      groupBy: jest.fn().mockResolvedValue([
        { status: 'queued', _count: { _all: 3 } },
        { status: 'resolved', _count: { _all: 2 } },
        { status: 'dismissed', _count: { _all: 1 } },
      ]),
    },
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  return { tx, prisma, svc: new ReportsAdminService(prisma as never) };
}

describe('ReportsAdminService', () => {
  it('lists one status group, newest first, paginated', async () => {
    const { svc, prisma } = make();
    const res = await svc.list('resolu', 2);
    expect(prisma.report.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: { in: ['resolved', 'dismissed'] } }, orderBy: { createdAt: 'desc' }, skip: 20, take: 20 }),
    );
    expect(res).toMatchObject({ total: 1, page: 2, pageSize: 20 });
    expect(res.items[0]).toMatchObject({ id: 'r1', targetTitle: 'Néon Sutra', status: 'queued' });
  });

  it('counts the three groups, resolved + dismissed together', async () => {
    const { svc } = make();
    expect(await svc.counts()).toEqual({ a_traiter: 3, en_cours: 0, resolu: 3 });
  });

  it('404s on an unknown report', async () => {
    const { svc, prisma } = make();
    prisma.report.findUnique.mockResolvedValue(null);
    await expect(svc.detail('x')).rejects.toThrow(NotFoundException);
  });

  it('claim moves queued to reviewing and logs who did it', async () => {
    const { svc, tx } = make();
    await svc.act('r1', 'staff1', { action: 'claim' });
    expect(tx.report.updateMany).toHaveBeenCalledWith({ where: { id: 'r1', status: 'queued' }, data: { status: 'reviewing' } });
    expect(tx.reportAction.create).toHaveBeenCalledWith({ data: { reportId: 'r1', actorId: 'staff1', action: 'claim', note: null } });
  });

  it('dismiss resolves with who/when and keeps the note', async () => {
    const { svc, tx } = make();
    await svc.act('r1', 'staff1', { action: 'dismiss', note: ' RAS ' });
    const call = tx.report.updateMany.mock.calls[0][0];
    expect(call.where).toEqual({ id: 'r1', status: { in: ['queued', 'reviewing'] } });
    expect(call.data).toMatchObject({ status: 'dismissed', resolvedById: 'staff1', resolutionAction: 'dismiss', resolutionNote: 'RAS' });
    expect(call.data.resolvedAt).toBeInstanceOf(Date);
  });

  it('resolve requires a note', async () => {
    const { svc, tx } = make();
    await expect(svc.act('r1', 'staff1', { action: 'resolve', note: '  ' })).rejects.toThrow(BadRequestException);
    expect(tx.report.updateMany).not.toHaveBeenCalled();
  });

  it('409s when the report already moved on, writing nothing to history', async () => {
    const { svc, tx } = make();
    tx.report.updateMany.mockResolvedValue({ count: 0 });
    await expect(svc.act('r1', 'staff1', { action: 'claim' })).rejects.toThrow(ConflictException);
    expect(tx.reportAction.create).not.toHaveBeenCalled();
  });
});
