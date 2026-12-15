/**
 * CS-10 « Protection contre les changements abusifs » against a REAL Postgres: what a mocked Prisma cannot prove.
 *  - a split that takes from someone waits for their consent; applying it appends a RevenueSplit version and the money
 *    already earned stays on the version it was earned under;
 *  - concurrent consents apply a proposal exactly once; a proposal racing a departure never applies on a stale split;
 *  - a leader is demoted or removed with their consent or every other leader's;
 *  - the append-only history every member reads.
 * Skips when the database is unreachable. The E&P database is on :5436; never point this at :5433.
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

import { ConflictException, ForbiddenException, HttpException } from '@nestjs/common';
import { PROPOSALS_PER_WINDOW } from '@encre-et-plume/shared';
import { MembersService } from './members.service';
import { splitAt } from '../payments/ledger';

const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
let dbAvailable = false;
const accountIds: string[] = [];
const workIds: string[] = [];
const notifications = { create: jest.fn().mockResolvedValue(null) };
const members = () => new MembersService(prisma as never, notifications as never, { incrOrThrow: async () => 1, expire: async () => undefined } as never); // Q14 limiter: always under

async function account(k: string) {
  const a = await prisma.account.create({ data: { displayName: `Pers ${k}`, email: `cs10p-${tag}-${k}@example.test`, passwordHash: 'x', profileSlug: `cs10p-${tag}-${k}` } });
  accountIds.push(a.id);
  return a.id;
}

/** `people[i] = [accountId, groupRole, sharePct]`; the first one owns the project. */
async function group(k: string, people: [string, string, number][]) {
  const slug = `cs10p-${tag}-${k}`;
  const work = await prisma.work.create({ data: { slug, title: `CS-10 ${k}`, genre: 'Seinen' } });
  workIds.push(work.id);
  await prisma.project.create({ data: { ownerId: people[0]![0], title: `CS-10 ${k}`, slug, workId: work.id } });
  for (const [i, [accountId, groupRole, sharePct]] of people.entries()) {
    await prisma.workCreator.create({ data: { workId: work.id, accountId, role: 'scenariste', order: i, groupRole, sharePct } });
  }
  return { slug, workId: work.id };
}

const ids = async (workId: string) =>
  new Map((await prisma.workCreator.findMany({ where: { workId }, select: { id: true, accountId: true } })).map((r) => [r.accountId, r.id]));
const shares = async (workId: string) =>
  Object.fromEntries((await prisma.workCreator.findMany({ where: { workId, retiredAt: null }, select: { accountId: true, sharePct: true } })).map((r) => [r.accountId, r.sharePct]));
const versions = (workId: string) => prisma.revenueSplit.findMany({ where: { scope: 'project', scopeId: workId }, orderBy: { version: 'asc' } });
/** Propose `pct` by accountId (every current member must be named). */
async function propose(actor: string, slug: string, workId: string, pct: Record<string, number>) {
  const m = await ids(workId);
  return members().updateRevenueSplit(actor, slug, { shares: Object.entries(pct).map(([a, p]) => ({ memberId: m.get(a)!, pct: p })) });
}
const pendingId = async (workId: string) => (await prisma.groupProposal.findFirstOrThrow({ where: { workId, status: 'pending' } })).id;

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch {
    console.warn('group-proposals.integration: database unreachable, skipping');
  }
}, 30000);

afterAll(async () => {
  if (dbAvailable) {
    await prisma.groupProposal.deleteMany({ where: { workId: { in: workIds } } });
    await prisma.userActionLog.deleteMany({ where: { actorId: { in: accountIds } } });
    await prisma.groupEvent.deleteMany({ where: { workId: { in: workIds } } });
    await prisma.earning.deleteMany({ where: { scope: 'project', scopeId: { in: workIds } } });
    await prisma.revenueSplit.deleteMany({ where: { scope: 'project', scopeId: { in: workIds } } });
    await prisma.workCreator.deleteMany({ where: { workId: { in: workIds } } });
    await prisma.project.deleteMany({ where: { workId: { in: workIds } } });
    await prisma.work.deleteMany({ where: { id: { in: workIds } } });
    await prisma.notification.deleteMany({ where: { recipientId: { in: accountIds } } });
    await prisma.account.deleteMany({ where: { id: { in: accountIds } } });
  }
  await prisma.$disconnect();
});

beforeEach(() => notifications.create.mockClear());

it('giving from your own share applies at once, as a new version that names who proposed it', async () => {
  if (!dbAvailable) return;
  const [lead, m] = [await account('g-lead'), await account('g-m')];
  const { slug, workId } = await group('give', [[lead, 'leader', 100], [m, 'member', 0]]);

  const res = await propose(lead, slug, workId, { [lead]: 70, [m]: 30 });
  expect(res.proposals).toEqual([]);
  expect(await shares(workId)).toEqual({ [lead]: 70, [m]: 30 });
  const vs = await versions(workId);
  expect(vs.map((v) => v.version)).toEqual([1, 2]);

  const history = await members().splitHistory(m, slug); // every member reads it
  expect(history.items[0]).toMatchObject({ version: 2, proposal: { proposerName: 'Pers g-lead', acceptedBy: [] } });
  expect(history.items[0]!.changes).toHaveLength(2);
  expect(history.items[0]!.changes).toEqual(
    expect.arrayContaining([
      { name: 'Pers g-lead', from: 100, to: 70 },
      { name: 'Pers g-m', from: null, to: 30 },
    ]),
  );
  expect(history.items[1]).toMatchObject({ version: 1, changes: [], proposal: null });
});

it('taking from someone waits for their consent; accepted, it applies; earnings keep the version they were earned under', async () => {
  if (!dbAvailable) return;
  const [lead, m] = [await account('t-lead'), await account('t-m')];
  const { slug, workId } = await group('take', [[lead, 'leader', 60], [m, 'member', 40]]);
  const byId = <T extends { accountId: string }>(x: T[]) => [...x].sort((a, b) => a.accountId.localeCompare(b.accountId));
  const v1Shares = byId([{ accountId: lead, pct: 60 }, { accountId: m, pct: 40 }]);
  const v1 = await prisma.revenueSplit.create({ data: { scope: 'project', scopeId: workId, version: 1, shares: v1Shares, createdAt: new Date(Date.now() - 3600_000) } });
  const earnedAt = new Date(Date.now() - 1800_000);

  const res = await propose(lead, slug, workId, { [lead]: 75, [m]: 25 });
  expect(await shares(workId)).toEqual({ [lead]: 60, [m]: 40 }); // nothing moved yet
  expect(res.proposals).toHaveLength(1);
  expect(res.proposals[0]).toMatchObject({ kind: 'split', needed: 1, accepted: 0, awaiting: ['Pers t-m'], viewerCanAnswer: false });
  expect(notifications.create.mock.calls.some((c) => c[0].recipientId === m)).toBe(true);
  // A second proposal waits for this one.
  await expect(propose(lead, slug, workId, { [lead]: 80, [m]: 20 })).rejects.toBeInstanceOf(ConflictException);
  // Only the member it reduces answers.
  await expect(members().answerProposal(lead, slug, await pendingId(workId), 'accept')).rejects.toBeInstanceOf(ForbiddenException);

  const mine = await members().getMembers(m, slug);
  expect(mine.proposals[0]).toMatchObject({ viewerCanAnswer: true, viewerAnswer: null });
  const done = await members().answerProposal(m, slug, mine.proposals[0]!.id, 'accept');
  expect(done.proposals).toEqual([]);
  expect(await shares(workId)).toEqual({ [lead]: 75, [m]: 25 });
  // Append-only: v1 untouched, the money earned before the change stays on it.
  const vs = await versions(workId);
  expect(vs).toHaveLength(2);
  expect(vs[0]).toMatchObject({ id: v1.id, shares: v1Shares });
  expect(vs[1]!.shares).toEqual(byId([{ accountId: lead, pct: 75 }, { accountId: m, pct: 25 }]));
  expect((await prisma.$transaction((tx) => splitAt(tx, 'project', workId, earnedAt))).id).toBe(v1.id);
  // The group history has the proposal, the answer, the share changes.
  const kinds = (await prisma.groupEvent.findMany({ where: { workId }, orderBy: { createdAt: 'asc' } })).map((e) => e.kind);
  expect(kinds).toEqual(expect.arrayContaining(['proposal_made', 'proposal_answered', 'share_changed']));
});

it('a refusal closes it: the split in force is untouched, and the history keeps who refused', async () => {
  if (!dbAvailable) return;
  const [lead, m] = [await account('r-lead'), await account('r-m')];
  const { slug, workId } = await group('refuse', [[lead, 'leader', 50], [m, 'member', 50]]);
  await propose(lead, slug, workId, { [lead]: 90, [m]: 10 });
  await members().answerProposal(m, slug, await pendingId(workId), 'refuse');
  expect(await shares(workId)).toEqual({ [lead]: 50, [m]: 50 });
  expect(await prisma.groupProposal.count({ where: { workId, status: 'refused' } })).toBe(1);
  const history = await members().splitHistory(lead, slug);
  expect(history.items[0]!.closed).toEqual([expect.objectContaining({ proposerName: 'Pers r-lead', status: 'refused', refusedBy: ['Pers r-m'] })]);
});

it('two consents at the same moment apply the proposal exactly once', async () => {
  if (!dbAvailable) return;
  const [lead, a, b] = [await account('c-lead'), await account('c-a'), await account('c-b')];
  const { slug, workId } = await group('concurrent', [[lead, 'leader', 40], [a, 'member', 30], [b, 'member', 30]]);
  await propose(lead, slug, workId, { [lead]: 60, [a]: 20, [b]: 20 });
  const id = await pendingId(workId);
  const before = (await versions(workId)).length;

  const results = await Promise.allSettled([members().answerProposal(a, slug, id, 'accept'), members().answerProposal(b, slug, id, 'accept')]);
  expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
  expect(await shares(workId)).toEqual({ [lead]: 60, [a]: 20, [b]: 20 });
  expect((await prisma.groupProposal.findUniqueOrThrow({ where: { id } })).status).toBe('applied');
  expect(await versions(workId)).toHaveLength(before + 1);
  expect(await prisma.groupEvent.count({ where: { workId, kind: 'share_changed' } })).toBe(3);
});

it('a proposal racing a departure never applies on a stale split: the sum stays 100', async () => {
  if (!dbAvailable) return;
  const [lead, a, b] = [await account('d-lead'), await account('d-a'), await account('d-b')];
  const { slug, workId } = await group('race', [[lead, 'leader', 40], [a, 'member', 30], [b, 'member', 30]]);
  // Takes 10 from A, gives it to B.
  await propose(lead, slug, workId, { [lead]: 40, [a]: 20, [b]: 40 });
  const id = await pendingId(workId);
  const bRow = (await ids(workId)).get(b)!;

  const [consent, leave] = await Promise.allSettled([members().answerProposal(a, slug, id, 'accept'), members().revokeMember(b, bRow)]);
  expect(leave.status).toBe('fulfilled');
  const now = await shares(workId);
  expect(Object.values(now).reduce((s, p) => s + p, 0)).toBe(100);
  expect(now[b]).toBeUndefined();
  const status = (await prisma.groupProposal.findUniqueOrThrow({ where: { id } })).status;
  if (status === 'applied') {
    // The consent won: A gave 10 to B, then B left and their 40 went to the owner.
    expect(consent.status).toBe('fulfilled');
    expect(now).toEqual({ [lead]: 80, [a]: 20 });
  } else {
    // The departure won: the proposal is moot, A keeps their 30.
    expect(status).toBe('cancelled');
    expect(consent.status).toBe('rejected');
    expect(now).toEqual({ [lead]: 70, [a]: 30 });
  }
});

it('rate limit: a person makes at most PROPOSALS_PER_WINDOW proposals that wait for consent per project', async () => {
  if (!dbAvailable) return;
  const [lead, m] = [await account('l-lead'), await account('l-m')];
  const { slug, workId } = await group('limit', [[lead, 'leader', 50], [m, 'member', 50]]);
  for (let i = 0; i < PROPOSALS_PER_WINDOW; i += 1) {
    await propose(lead, slug, workId, { [lead]: 51 + i, [m]: 49 - i });
    await members().answerProposal(m, slug, await pendingId(workId), 'refuse');
  }
  const limited = await propose(lead, slug, workId, { [lead]: 60, [m]: 40 }).catch((e: unknown) => e);
  expect(limited).toBeInstanceOf(HttpException);
  expect((limited as HttpException).getStatus()).toBe(429);
  // Giving from your own share needs nobody: never limited.
  await propose(lead, slug, workId, { [lead]: 40, [m]: 60 });
  expect(await shares(workId)).toEqual({ [lead]: 40, [m]: 60 });
});

it('a co-leader is removed with every other leader\'s consent; their share goes to the owner for the future only', async () => {
  if (!dbAvailable) return;
  const [lead, co, co2] = [await account('x-lead'), await account('x-co'), await account('x-co2')];
  const { slug, workId } = await group('lead', [[lead, 'leader', 50], [co, 'coleader', 30], [co2, 'coleader', 20]]);

  // Removing co: lead proposes, co2 must agree too (co's own consent would also do).
  const res = await members().revokeMember(lead, (await ids(workId)).get(co)!);
  expect(res.proposals[0]).toMatchObject({ kind: 'revoke', subjectName: 'Pers x-co', needed: 1, accepted: 0, awaiting: ['Pers x-co2'] });
  expect((await prisma.workCreator.findFirstOrThrow({ where: { workId, accountId: co } })).retiredAt).toBeNull();
  // Neither the proposer again nor a stranger to it answers.
  await expect(members().answerProposal(lead, slug, res.proposals[0]!.id, 'accept')).rejects.toBeInstanceOf(ConflictException);
  await members().answerProposal(co2, slug, res.proposals[0]!.id, 'accept');
  expect((await prisma.workCreator.findFirstOrThrow({ where: { workId, accountId: co } })).retiredAt).not.toBeNull();
  expect(await shares(workId)).toEqual({ [lead]: 80, [co2]: 20 });
  expect(await prisma.groupEvent.count({ where: { workId, kind: 'removed', subjectId: co } })).toBe(1);
});

it('a demotion applies with the subject\'s own consent; the subject refusing alone blocks nothing, with another leader it closes', async () => {
  if (!dbAvailable) return;
  const [lead, co, co2] = [await account('y-lead'), await account('y-co'), await account('y-co2')];
  const { slug, workId } = await group('subject', [[lead, 'leader', 100], [co, 'coleader', 0], [co2, 'coleader', 0]]);
  const m = await ids(workId);
  const role = async (a: string) => (await prisma.workCreator.findFirstOrThrow({ where: { workId, accountId: a } })).groupRole;

  const p = (await members().updateMember(lead, m.get(co)!, { groupRole: 'member' })).proposals[0]!;
  expect(p).toMatchObject({ kind: 'demote', toGroupRole: 'member' });
  await members().answerProposal(co, slug, p.id, 'refuse');
  expect((await prisma.groupProposal.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('pending');
  await members().answerProposal(co2, slug, p.id, 'refuse');
  expect((await prisma.groupProposal.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('refused');
  expect(await role(co)).toBe('coleader');

  const q = (await members().updateMember(lead, m.get(co2)!, { groupRole: 'member' })).proposals[0]!;
  await members().answerProposal(co2, slug, q.id, 'accept');
  expect(await role(co2)).toBe('member');
});

it('never unilateral: with no other leader, a demotion waits for the subject, whose refusal closes it', async () => {
  if (!dbAvailable) return;
  const [lead, co] = [await account('z-lead'), await account('z-co')];
  const { slug, workId } = await group('two', [[lead, 'leader', 100], [co, 'coleader', 0]]);
  const role = async () => (await prisma.workCreator.findFirstOrThrow({ where: { workId, accountId: co } })).groupRole;
  const coRow = (await ids(workId)).get(co)!;

  const p = (await members().updateMember(lead, coRow, { groupRole: 'member' })).proposals[0]!;
  expect(p).toMatchObject({ kind: 'demote', needed: 0, awaiting: [] });
  expect(await role()).toBe('coleader');
  await members().answerProposal(co, slug, p.id, 'refuse');
  expect((await prisma.groupProposal.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('refused');
  expect(await role()).toBe('coleader');

  const q = (await members().updateMember(lead, coRow, { groupRole: 'member' })).proposals[0]!;
  expect((await members().getMembers(co, slug)).proposals[0]).toMatchObject({ id: q.id, viewerCanAnswer: true });
  await members().answerProposal(co, slug, q.id, 'accept');
  expect(await role()).toBe('member');
});

it('a consent request notification opens the project for a member, the same 404 for anyone else', async () => {
  if (!dbAvailable) return;
  const [lead, m, x] = [await account('n-lead'), await account('n-m'), await account('n-x')];
  const { slug, workId } = await group('notice', [[lead, 'leader', 50], [m, 'member', 50]]);
  await propose(lead, slug, workId, { [lead]: 60, [m]: 40 });
  const id = await pendingId(workId);
  const asked = notifications.create.mock.calls.find((c) => c[0].recipientId === m)![0];
  expect(asked).toMatchObject({ type: 'project_activity', refId: id });
  expect(asked.message).not.toMatch(/—/);
  expect(await members().proposalLocation(m, id)).toEqual({ projectSlug: slug, kind: 'split' });
  await expect(members().proposalLocation(x, id)).rejects.toThrow('Proposition introuvable.');
});

it('the proposer withdraws a pending proposal: closed, nothing applied, in the history; nobody else may', async () => {
  if (!dbAvailable) return;
  const [lead, m] = [await account('w-lead'), await account('w-m')];
  const { slug, workId } = await group('withdraw', [[lead, 'leader', 50], [m, 'member', 50]]);
  const res = await propose(lead, slug, workId, { [lead]: 60, [m]: 40 });
  expect(res.proposals[0]).toMatchObject({ viewerIsProposer: true, viewerCanAnswer: false });
  const id = res.proposals[0]!.id;
  // The activity line counts the answers while it waits (redesign 7 · GROUPE « 3 accords sur 4 »).
  const made = res.activity.find((a) => a.kind === 'proposal_made');
  expect(made?.proposal?.progress).toEqual({ accepted: 0, needed: 1 });

  await expect(members().withdrawProposal(m, slug, id)).rejects.toBeInstanceOf(ForbiddenException);
  notifications.create.mockClear();
  const after = await members().withdrawProposal(lead, slug, id);
  // The people it asked are told (never silent).
  expect(notifications.create.mock.calls.map((c) => [c[0].recipientId, c[0].message])).toEqual([[m, expect.stringMatching(/a retiré sa proposition/)]]);
  expect(after.proposals).toEqual([]);
  expect((await prisma.groupProposal.findUniqueOrThrow({ where: { id } })).status).toBe('withdrawn');
  expect(await shares(workId)).toEqual({ [lead]: 50, [m]: 50 });
  expect(after.activity.some((a) => a.kind === 'proposal_withdrawn')).toBe(true);
  await expect(members().answerProposal(m, slug, id, 'accept')).rejects.toBeInstanceOf(ConflictException);
  expect((await members().splitHistory(lead, slug)).items[0]!.closed).toEqual([expect.objectContaining({ status: 'withdrawn' })]);
});
