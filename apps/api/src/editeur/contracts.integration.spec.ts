/**
 * PE-4 against a REAL Postgres: the partial unique index (one open proposal per pair), the conditional
 * status update and the append-only history cannot be proven with a mocked Prisma.
 * Skips when the database is unreachable. The E&P database is on :5436; never point this at :5433.
 */
import { randomUUID } from 'node:crypto';
import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

import { ContractsService } from './contracts.service';
import { TalentsService } from './talents.service';
import { dbUnreachable } from '../prisma/db-gate';

const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
let dbAvailable = false;
const accountIds: string[] = [];
let workId = '';
let editorId = '';
let otherEditorId = '';
let talentId = '';
const notifications = { create: jest.fn().mockResolvedValue(null) };
const messages = { createConversation: jest.fn().mockResolvedValue({ id: 'conv' }), sendMessage: jest.fn().mockResolvedValue({}) };
const service = () => new ContractsService(prisma as never, new TalentsService(prisma as never), notifications as never, messages as never);
const terms = { scope: 'Les Marées, tomes 1 à 3', contractType: 'edition' as const, amountCents: 300000, royaltyPct: 8.5, message: null };

async function account(k: string, extra: Record<string, unknown> = {}) {
  const a = await prisma.account.create({
    data: { displayName: `PE-4 ${k}`, email: `pe4-${tag}-${k}@example.test`, passwordHash: 'x', profileSlug: `pe4-${tag}-${k}`, ...extra },
  });
  accountIds.push(a.id);
  return a.id;
}

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch {
    dbUnreachable('contracts.integration');
    return;
  }
  editorId = await account('editor', { role: 'editor', verified: true });
  otherEditorId = await account('other-editor', { role: 'editor', verified: true });
  const reader = await account('reader');
  talentId = await account('talent');
  await prisma.profile.create({ data: { accountId: talentId, creatorRoles: ['dessinateur'] } });
  workId = (await prisma.work.create({
    data: { slug: `pe4-${tag}-w`, title: 'PE-4', genre: 'Seinen', publishedAt: new Date(), audienceRating: 'Tous publics' },
  })).id;
  await prisma.workCreator.create({ data: { workId, accountId: talentId, role: 'dessinateur' } });
  await prisma.follow.create({ data: { followerId: reader, creatorId: talentId } });
  await prisma.editorVerificationRequest.create({
    data: { accountId: editorId, houseName: 'Maison PE-4', status: 'approved', decidedAt: new Date() },
  });
}, 30000);

afterAll(async () => {
  if (dbAvailable) {
    const contracts = { OR: [{ editorId: { in: accountIds } }, { talentId: { in: accountIds } }] };
    await prisma.contractEvent.deleteMany({ where: { contract: contracts } });
    await prisma.contractSignature.deleteMany({ where: { contract: contracts } });
    await prisma.contractProposal.deleteMany({ where: contracts });
    await prisma.editorVerificationRequest.deleteMany({ where: { accountId: { in: accountIds } } });
    await prisma.follow.deleteMany({ where: { creatorId: { in: accountIds } } });
    await prisma.workCreator.deleteMany({ where: { workId } });
    await prisma.work.deleteMany({ where: { id: workId } });
    await prisma.profile.deleteMany({ where: { accountId: { in: accountIds } } });
    await prisma.account.deleteMany({ where: { id: { in: accountIds } } });
  }
  await prisma.$disconnect();
});

it('runs the whole lifecycle with one open proposal per pair and a full who/when history', async () => {
  if (!dbAvailable) return;
  const svc = service();
  const c = await svc.propose(editorId, { talentId, terms });
  expect(c).toMatchObject({ houseName: 'Maison PE-4', status: 'proposed', terms: { royaltyPct: 8.5 } });
  // the partial unique index: a second OPEN proposal to the same talent is refused
  await expect(svc.propose(editorId, { talentId, terms })).rejects.toBeInstanceOf(ConflictException);
  // another verified editor may still propose to the same talent
  const other = await svc.propose(otherEditorId, { talentId, terms });

  // wrong side, wrong party
  await expect(svc.transition(c.id, editorId, 'editor', 'signed')).rejects.toBeInstanceOf(ForbiddenException);
  await expect(svc.transition(c.id, otherEditorId, 'editor', 'declined')).rejects.toBeInstanceOf(NotFoundException);
  await svc.transition(c.id, talentId, 'talent', 'negotiation');
  await expect(svc.transition(c.id, editorId, 'editor', 'signed')).rejects.toBeInstanceOf(ForbiddenException);
  const signed = await svc.transition(c.id, talentId, 'talent', 'signed');
  expect(signed.signedAt).not.toBeNull();

  const stored = await prisma.contractProposal.findUniqueOrThrow({ where: { id: c.id }, include: { events: { orderBy: { at: 'asc' } } } });
  expect(stored.status).toBe('signed');
  expect(stored.signedAt).not.toBeNull();
  expect(stored.events.map((e) => [e.status, e.actorId === editorId ? 'editor' : 'talent'])).toEqual([
    ['proposed', 'editor'], ['negotiation', 'talent'], ['signed', 'talent'],
  ]);
  // terminal: nothing moves a signed contract
  await expect(svc.transition(c.id, talentId, 'talent', 'declined')).rejects.toBeInstanceOf(ConflictException);

  // the pair is free again once the first proposal is closed; the editor can withdraw the new one
  const again = await svc.propose(editorId, { talentId, terms });
  await svc.transition(again.id, editorId, 'editor', 'declined');
  await svc.transition(other.id, talentId, 'talent', 'declined');

  const mine = await svc.list('talent', talentId);
  expect(mine.items.map((i) => i.status).sort()).toEqual(['declined', 'declined', 'signed']);
  expect((await svc.list('editor', otherEditorId)).items.map((i) => i.id)).toEqual([other.id]);
});

it('CS-11: a contract on a shared title is signed only by its whole group, the last two signatures racing included', async () => {
  if (!dbAvailable) return;
  const svc = service();
  const coId = await account('coauthor');
  await prisma.workCreator.create({ data: { workId, accountId: coId, role: 'scenariste', order: 1 } });
  try {
    for (const race of [false, true]) {
      const c = await svc.propose(editorId, { talentId, terms, workId });
      expect(c.work).toMatchObject({ id: workId, rights: null });
      expect(c.cosigners.map((x) => x.party.id).sort()).toEqual([talentId, coId].sort());
      // the co-author sees it on their side, and cannot negotiate in the talent's place
      expect((await svc.list('talent', coId)).items.map((i) => i.id)).toContain(c.id);
      await expect(svc.transition(c.id, coId, 'talent', 'negotiation')).rejects.toBeInstanceOf(ForbiddenException);
      await svc.transition(c.id, talentId, 'talent', 'negotiation');
      if (race) {
        await Promise.all([svc.transition(c.id, talentId, 'talent', 'signed'), svc.transition(c.id, coId, 'talent', 'signed')]);
      } else {
        const half = await svc.transition(c.id, talentId, 'talent', 'signed');
        expect(half.status).toBe('negotiation');
        expect(half.cosigners.filter((x) => x.signedAt).map((x) => x.party.id)).toEqual([talentId]);
        await svc.transition(c.id, coId, 'talent', 'signed');
      }
      const stored = await prisma.contractProposal.findUniqueOrThrow({ where: { id: c.id }, include: { events: true, signatures: true } });
      expect(stored.status).toBe('signed');
      expect(stored.events.filter((e) => e.status === 'signed')).toHaveLength(1);
      expect(stored.signatures.map((x) => x.accountId).sort()).toEqual([talentId, coId].sort());
    }
  } finally {
    await prisma.workCreator.deleteMany({ where: { workId, accountId: coId } });
  }
});

it('PE-4 (owner 2026-12-15): the talent signs straight from « Proposé »; on a shared title every rights-holder still signs', async () => {
  if (!dbAvailable) return;
  const svc = service();
  const solo = await svc.propose(editorId, { talentId, terms });
  const signed = await svc.transition(solo.id, talentId, 'talent', 'signed');
  expect(signed).toMatchObject({ status: 'signed', signedAt: expect.any(String) });
  expect(signed.history.map((h) => h.status)).toEqual(['proposed', 'signed']);

  const coId = await account('direct-co');
  await prisma.workCreator.create({ data: { workId, accountId: coId, role: 'scenariste', order: 1 } });
  try {
    const c = await svc.propose(editorId, { talentId, terms, workId });
    const half = await svc.transition(c.id, coId, 'talent', 'signed');
    expect(half.status).toBe('proposed'); // the talent has not signed: nothing is bound yet
    const done = await svc.transition(c.id, talentId, 'talent', 'signed');
    expect(done.status).toBe('signed');
    const stored = await prisma.contractProposal.findUniqueOrThrow({ where: { id: c.id }, include: { events: true, signatures: true } });
    expect(stored.events.map((e) => e.status).sort()).toEqual(['proposed', 'signed']);
    expect(stored.signatures.map((x) => x.accountId).sort()).toEqual([talentId, coId].sort());
  } finally {
    await prisma.workCreator.deleteMany({ where: { workId, accountId: coId } });
  }
});
