import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ReportsService } from './reports.service';
import type { PrismaService } from '../prisma/prisma.service';

function makePrisma() {
  return {
    work: { findUnique: jest.fn().mockResolvedValue({ id: 'w1' }) },
    illustration: { findUnique: jest.fn().mockResolvedValue({ id: 'i1' }) },
    account: { findFirst: jest.fn().mockResolvedValue({ id: 'p1' }) },
    report: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'r1' }),
    },
  };
}
const build = (p: ReturnType<typeof makePrisma>) => new ReportsService(p as unknown as PrismaService);
const dto = { targetType: 'work', targetId: 'w1', reason: 'spam' } as const;

describe('ReportsService.create', () => {
  it('stores a queued report for an existing work, reporter from the session', async () => {
    const p = makePrisma();
    await expect(build(p).create('acc-a', { ...dto, details: ' texte ' })).resolves.toEqual({
      reportId: 'r1',
      status: 'queued',
    });
    expect(p.report.create).toHaveBeenCalledWith({
      data: { targetType: 'work', targetId: 'w1', reporterId: 'acc-a', reason: 'spam', details: 'texte' },
      select: { id: true },
    });
  });

  it('404s when the target does not exist', async () => {
    const p = makePrisma();
    p.work.findUnique.mockResolvedValue(null);
    await expect(build(p).create('acc-a', dto)).rejects.toThrow(NotFoundException);
    expect(p.report.create).not.toHaveBeenCalled();
  });

  it('resolves illustration and profile targets', async () => {
    const p = makePrisma();
    await build(p).create('acc-a', { targetType: 'illustration', targetId: 'i1', reason: 'spam' });
    await build(p).create('acc-a', { targetType: 'profile', targetId: 'p1', reason: 'usurpation' });
    expect(p.illustration.findUnique).toHaveBeenCalled();
    expect(p.account.findFirst).toHaveBeenCalledWith({ where: { id: 'p1', deletedAt: null }, select: { id: true } });
  });

  it('refuses to report your own profile', async () => {
    const p = makePrisma();
    await expect(
      build(p).create('p1', { targetType: 'profile', targetId: 'p1', reason: 'spam' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('comments are not reportable until PUB-2 lands (no target can exist)', async () => {
    const p = makePrisma();
    await expect(
      build(p).create('acc-a', { targetType: 'comment', targetId: 'c1', reason: 'spam' }),
    ).rejects.toThrow(NotFoundException);
  });

  it('returns the existing open report instead of duplicating', async () => {
    const p = makePrisma();
    p.report.findFirst.mockResolvedValue({ id: 'r0' });
    await expect(build(p).create('acc-a', dto)).resolves.toEqual({ reportId: 'r0', status: 'queued' });
    expect(p.report.create).not.toHaveBeenCalled();
    expect(p.report.findFirst).toHaveBeenCalledWith({
      where: { reporterId: 'acc-a', targetType: 'work', targetId: 'w1', status: { in: ['queued', 'reviewing'] } },
      select: { id: true },
    });
  });
});
