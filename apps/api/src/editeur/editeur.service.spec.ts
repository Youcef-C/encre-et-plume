import { ConflictException, ForbiddenException } from '@nestjs/common';
import { EditeurService } from './editeur.service';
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
  it('refuses non-editor accounts, on both calls', async () => {
    const { service } = build({ role: 'utilisateur', verified: false, deletedAt: null });
    await expect(service.access('a')).rejects.toThrow(ForbiddenException);
    await expect(service.request('a', { houseName: 'X' })).rejects.toThrow(ForbiddenException);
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
