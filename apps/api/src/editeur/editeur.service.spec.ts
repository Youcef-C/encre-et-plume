import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { EditeurService, houseNameOf } from './editeur.service';
import type { PrismaService } from '../prisma/prisma.service';

function build(account: unknown, over: { create?: jest.Mock } = {}) {
  const prisma = {
    account: { findUnique: jest.fn().mockResolvedValue(account) },
    editorVerificationRequest: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: over.create ?? jest.fn().mockResolvedValue({ id: 'r1', houseName: 'Maison', website: null, message: null, status: 'pending', createdAt: new Date(0), decidedAt: null, decisionNote: null }),
    },
  };
  return { prisma, service: new EditeurService(prisma as unknown as PrismaService) };
}
const unverified = { role: 'editor', verified: false, deletedAt: null };

describe('EditeurService', () => {
  it('refuses staff and deleted accounts, on both calls (staff do not need the publisher space)', async () => {
    for (const account of [{ role: 'maintainer', verified: false, deletedAt: null }, { role: 'admin', verified: false, deletedAt: null }, { ...unverified, deletedAt: new Date() }, null]) {
      const { service } = build(account);
      await expect(service.access('a')).rejects.toThrow(ForbiddenException);
      await expect(service.request('a', { houseName: 'X' })).rejects.toThrow(ForbiddenException);
    }
  });

  it('Task 26: a member reads their status and files a request like an unverified editor', async () => {
    const member = { role: 'utilisateur', verified: false, deletedAt: null };
    const { service, prisma } = build(member);
    expect(await service.access('a')).toEqual({ verified: false, request: null });
    await service.request('a', { houseName: 'Maison Kodama' });
    expect(prisma.editorVerificationRequest.create).toHaveBeenCalledWith({ data: { accountId: 'a', houseName: 'Maison Kodama', website: null, message: null } });
  });

  it('Task 26: a stale verified flag on a member is not a verified publisher', async () => {
    const { service } = build({ role: 'utilisateur', verified: true, deletedAt: null });
    expect(await service.access('a')).toEqual({ verified: false, request: null });
    await expect(service.request('a', { houseName: 'X' })).resolves.toMatchObject({ status: 'pending' });
  });

  it('access reports the DB flag and the latest request', async () => {
    const { service } = build(unverified);
    expect(await service.access('a')).toEqual({ verified: false, request: null });
  });

  it('creates a pending request for the session account, trimmed', async () => {
    const { service, prisma } = build(unverified);
    const r = await service.request('a', { houseName: '  Maison Kodama ', website: 'https://k.fr', message: ' ' });
    expect(prisma.editorVerificationRequest.create).toHaveBeenCalledWith({ data: { accountId: 'a', houseName: 'Maison Kodama', website: 'https://k.fr', message: null } });
    expect(r.status).toBe('pending');
  });

  it('refuses an already verified editor and a second pending request', async () => {
    await expect(build({ ...unverified, verified: true }).service.request('a', { houseName: 'X' })).rejects.toThrow(ConflictException);
    const create = jest.fn().mockRejectedValue(Object.assign(new Error('dup'), { code: 'P2002' }));
    await expect(build(unverified, { create }).service.request('a', { houseName: 'X' })).rejects.toThrow(ConflictException);
  });
});

describe('EditeurService vitrine (PE-1 / P22 « Modifier la vitrine »)', () => {
  const W = (id: string, title: string) => ({ id, slug: `s-${id}`, title, coverImage: null });
  function vitrine() {
    const tx = { editorPick: { deleteMany: jest.fn().mockResolvedValue({ count: 3 }), createMany: jest.fn().mockResolvedValue({ count: 2 }) } };
    const prisma = {
      account: { findUnique: jest.fn().mockResolvedValue({ displayName: 'Kana' }) },
      editorVerificationRequest: { findFirst: jest.fn().mockResolvedValue({ houseName: 'Maison Kodama' }) },
      work: { findMany: jest.fn().mockResolvedValue([W('w2', 'Le Fil de sel'), W('w1', 'Quai nord')]) },
      editorPick: { findMany: jest.fn().mockResolvedValue([{ order: 0, work: W('w1', 'Quai nord') }]) },
      $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    return { prisma, tx, service: new EditeurService(prisma as unknown as PrismaService) };
  }

  it('reads the editor\'s own slots, in order, public and promotable works only', async () => {
    const { service, prisma } = vitrine();
    expect(await service.vitrine('ed')).toEqual({ slots: [{ workId: 'w1', slug: 's-w1', title: 'Quai nord', cover: null }] });
    const where = prisma.editorPick.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ editorId: 'ed', work: { publishedAt: { not: null }, moderationStatus: 'visible', NOT: { rightsOptOuts: { has: 'promotion' } } } });
  });

  it('replaces the three slots in one transaction, in the given order, blurb under the house name', async () => {
    const { service, tx, prisma } = vitrine();
    await service.setVitrine('ed', ['w1', 'w2']);
    expect(prisma.work.findMany.mock.calls[0][0].where).toMatchObject({ id: { in: ['w1', 'w2'] }, publishedAt: { not: null } });
    expect(tx.editorPick.deleteMany).toHaveBeenCalledWith({ where: { editorId: 'ed' } });
    expect(tx.editorPick.createMany).toHaveBeenCalledWith({
      data: [
        { editorId: 'ed', workId: 'w1', order: 0, blurb: '« Quai nord » repéré par Maison Kodama' },
        { editorId: 'ed', workId: 'w2', order: 1, blurb: '« Le Fil de sel » repéré par Maison Kodama' },
      ],
    });
  });

  it('refuses a duplicate, more than three, or a work that is not public (404), writing nothing', async () => {
    const { service, tx } = vitrine();
    await expect(service.setVitrine('ed', ['w1', 'w1'])).rejects.toThrow(BadRequestException);
    await expect(service.setVitrine('ed', ['a', 'b', 'c', 'd'])).rejects.toThrow(BadRequestException);
    await expect(service.setVitrine('ed', ['w1', 'w2', 'w3'])).rejects.toThrow(NotFoundException);
    expect(tx.editorPick.deleteMany).not.toHaveBeenCalled();
  });
});

describe('houseNameOf', () => {
  it('is the approved verification\'s house, else the account name', async () => {
    const prisma = { editorVerificationRequest: { findFirst: jest.fn().mockResolvedValue(null) }, account: { findUnique: jest.fn().mockResolvedValue({ displayName: 'Kana' }) } };
    await expect(houseNameOf(prisma as never, 'ed')).resolves.toBe('Kana');
    prisma.editorVerificationRequest.findFirst.mockResolvedValue({ houseName: 'Maison Kodama' });
    await expect(houseNameOf(prisma as never, 'ed')).resolves.toBe('Maison Kodama');
  });
});
