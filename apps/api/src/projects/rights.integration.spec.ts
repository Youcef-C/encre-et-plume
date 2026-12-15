/**
 * CS-11 against a REAL Postgres: what a mocked Prisma cannot prove.
 *  - The review's exploit chain, end to end: remove a co-author → switch to sole owner → sign a publisher contract
 *    alone. A former co-author stays a rights-holder (CPI L113-3), so each step now waits for them.
 *  - `Work.rightsOptOuts` never drifts: a terms change racing a consent, two last consents at once, and a departure
 *    that completes the agreement (the Work row lock serialises them; a re-sync afterwards changes nothing).
 * Skips when the database is unreachable. The E&P database is on :5436; never point this at :5433.
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

import { RightsService } from './rights.service';
import { MembersService } from './members.service';
import { rightsStatus, syncRightsOptOuts } from './rights';
import { ContractsService } from '../editeur/contracts.service';

const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
let dbAvailable = false;
const accountIds: string[] = [];
const workIds: string[] = [];
const ALL = { publication: true, promotion: true, concours: true, espace_editeurs: true };
const queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
const notifications = { create: jest.fn().mockResolvedValue(null) };
const rights = () => new RightsService(prisma as never, queue as never);
const members = () => new MembersService(prisma as never, notifications as never);
const contracts = () =>
  new ContractsService(prisma as never, { assertEligible: jest.fn().mockResolvedValue(undefined) } as never, notifications as never, {
    createConversation: jest.fn().mockRejectedValue(new Error('no messaging here')),
    sendMessage: jest.fn(),
  } as never);

async function account(k: string, extra: Record<string, unknown> = {}) {
  const a = await prisma.account.create({ data: { displayName: `CS-11 ${k}`, email: `cs11-${tag}-${k}@example.test`, passwordHash: 'x', profileSlug: `cs11-${tag}-${k}`, ...extra } });
  accountIds.push(a.id);
  return a.id;
}

/** A published project; `people[0]` owns and leads it with the whole split. Returns its slug and work id. */
async function group(k: string, people: string[]) {
  const slug = `cs11-${tag}-${k}`;
  const work = await prisma.work.create({ data: { slug, title: `CS-11 ${k}`, genre: 'Seinen', publishedAt: new Date(), audienceRating: 'Tous publics' } });
  workIds.push(work.id);
  await prisma.project.create({ data: { ownerId: people[0]!, title: `CS-11 ${k}`, slug, workId: work.id } });
  for (const [i, accountId] of people.entries()) {
    await prisma.workCreator.create({ data: { workId: work.id, accountId, role: 'scenariste', order: i, groupRole: i === 0 ? 'leader' : 'member', sharePct: i === 0 ? 100 : 0 } });
  }
  return { slug, workId: work.id };
}
const terms = (clauses: Record<string, boolean> = ALL, o: Record<string, unknown> = {}) => ({ ownershipModel: 'equal' as const, clauses: { ...ALL, ...clauses }, notes: null, ...o });
const memberRow = (workId: string, accountId: string) => prisma.workCreator.findFirstOrThrow({ where: { workId, accountId }, select: { id: true } });
const optOuts = async (workId: string) => (await prisma.work.findUniqueOrThrow({ where: { id: workId }, select: { rightsOptOuts: true } })).rightsOptOuts;
/** No drift: re-deriving the column from the committed state changes nothing. */
async function expectNoDrift(workId: string) {
  const before = await optOuts(workId);
  await prisma.$transaction((tx) => syncRightsOptOuts(tx, workId));
  expect(await optOuts(workId)).toEqual(before);
}

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch {
    console.warn('rights.integration: database unreachable, skipping');
  }
}, 30000);

afterAll(async () => {
  if (dbAvailable) {
    const contractsOf = { workId: { in: workIds } };
    await prisma.contractSignature.deleteMany({ where: { contract: contractsOf } });
    await prisma.contractEvent.deleteMany({ where: { contract: contractsOf } });
    await prisma.contractProposal.deleteMany({ where: contractsOf });
    await prisma.rightsConsent.deleteMany({ where: { agreement: { workId: { in: workIds } } } });
    await prisma.rightsAgreement.deleteMany({ where: { workId: { in: workIds } } });
    await prisma.userActionLog.deleteMany({ where: { actorId: { in: accountIds } } });
    await prisma.groupEvent.deleteMany({ where: { workId: { in: workIds } } });
    await prisma.earning.deleteMany({ where: { scope: 'project', scopeId: { in: workIds } } });
    await prisma.revenueSplit.deleteMany({ where: { scope: 'project', scopeId: { in: workIds } } });
    await prisma.chapter.deleteMany({ where: { workId: { in: workIds } } });
    await prisma.workCreator.deleteMany({ where: { workId: { in: workIds } } });
    await prisma.project.deleteMany({ where: { workId: { in: workIds } } });
    await prisma.work.deleteMany({ where: { id: { in: workIds } } });
    await prisma.editorVerificationRequest.deleteMany({ where: { accountId: { in: accountIds } } });
    await prisma.notification.deleteMany({ where: { recipientId: { in: accountIds } } });
    await prisma.account.deleteMany({ where: { id: { in: accountIds } } });
  }
  await prisma.$disconnect();
});

it('the exploit chain: remove M, switch to sole owner, sign alone: each step waits for M, a rights-holder still', async () => {
  if (!dbAvailable) return;
  const lead = await account('lead');
  const m = await account('m');
  const editor = await account('editor', { role: 'editor', verified: true });
  await prisma.editorVerificationRequest.create({ data: { accountId: editor, houseName: 'Maison CS-11', status: 'approved', decidedAt: new Date() } });
  const { slug, workId } = await group('chain', [lead, m]);

  await rights().update(lead, slug, terms());
  await rights().consent(lead, slug, { version: 1 });
  await rights().consent(m, slug, { version: 1 });
  expect((await rightsStatus(prisma as never, workId)).pending).toEqual([]);

  // 1. Remove M: their credit stays, and so do their rights.
  await members().revokeMember(lead, (await memberRow(workId, m)).id);
  expect((await prisma.workCreator.findFirstOrThrow({ where: { workId, accountId: m } })).retiredAt).not.toBeNull();

  // 2. Switch to « Propriétaire unique » (the lead): a new version that needs the former co-author's consent.
  await rights().update(lead, slug, terms(ALL, { ownershipModel: 'sole', soleOwnerId: lead }));
  await rights().consent(lead, slug, { version: 2 }); // the writer accepts their own terms like anyone
  const after = await rightsStatus(prisma as never, workId);
  expect(after.solo).toBe(false);
  expect(after.pending).toEqual([m]); // nothing publishes, no clause is lifted, until M accepts
  expect(queue.enqueue.mock.calls.some((c) => c[2].recipientId === m && c[1] === 'rights-consent')).toBe(true); // M is told
  // M still reads the agreement and its history (the retired-member read path), and may accept or not.
  expect((await rights().get(m, slug)).viewer).toEqual({ canEdit: false, accepted: false, former: true });
  expect((await rights().versions(m, slug)).items.map((v) => v.version)).toEqual([2, 1]);

  // 3. A publisher contract on the title, signed by the lead alone: it stays open, M must sign too.
  const c = await contracts().propose(editor, { talentId: lead, workId, terms: { scope: 'Tome 1', contractType: 'edition', amountCents: 100000, royaltyPct: null, message: null } });
  expect(c.cosigners.map((x) => [x.party.id, x.former ?? false])).toEqual([[lead, false], [m, true]]);
  await contracts().transition(c.id, lead, 'talent', 'negotiation');
  const half = await contracts().transition(c.id, lead, 'talent', 'signed');
  expect(half.status).toBe('negotiation');
  // M, a former co-author, sees the contract on their side and signs: now it binds the title.
  expect((await contracts().list('talent', m)).items.map((i) => i.id)).toContain(c.id);
  expect((await contracts().transition(c.id, m, 'talent', 'signed')).status).toBe('signed');

  // M accepting the sole-owner terms is what completes the agreement.
  await rights().consent(m, slug, { version: 2 });
  expect((await rightsStatus(prisma as never, workId)).pending).toEqual([]);
});

it('a terms change racing a consent leaves the withdrawn clauses exactly as the committed state says', async () => {
  if (!dbAvailable) return;
  const lead = await account('race-lead');
  const m = await account('race-m');
  const { slug, workId } = await group('race', [lead, m]);
  await rights().update(lead, slug, terms());
  await rights().consent(lead, slug, { version: 1 });
  // M accepts v1 (the last consent it needs) while the lead withdraws « promotion » in v2.
  await Promise.all([rights().consent(m, slug, { version: 1 }).catch(() => undefined), rights().update(lead, slug, terms({ promotion: false }))]);
  // v2 is the latest and nobody accepted it: its opt-out is in force.
  expect(await optOuts(workId)).toEqual(['promotion']);
  await expectNoDrift(workId);
});

it('two last consents at once: the second one sees the first and puts the terms in force (a granted clause is lifted)', async () => {
  if (!dbAvailable) return;
  const lead = await account('pair-lead');
  const m = await account('pair-m');
  const { slug, workId } = await group('pair', [lead, m]);
  await rights().update(lead, slug, terms({ concours: false }));
  await Promise.all([rights().consent(lead, slug, { version: 1 }), rights().consent(m, slug, { version: 1 })]);
  expect(await optOuts(workId)).toEqual(['concours']);
  // v2 grants concours again: it stays withdrawn until both accept, then it is lifted, whoever commits last.
  await rights().update(lead, slug, terms());
  expect(await optOuts(workId)).toEqual(['concours']);
  await Promise.all([rights().consent(lead, slug, { version: 2 }), rights().consent(m, slug, { version: 2 })]);
  expect(await optOuts(workId)).toEqual([]);
  await expectNoDrift(workId);
});

it('a departure that completes the agreement puts its terms in force and lifts the held releases', async () => {
  if (!dbAvailable) return;
  const lead = await account('dep-lead');
  const m = await account('dep-m');
  const n = await account('dep-n');
  const { slug, workId } = await group('dep', [lead, m, n]);
  await rights().update(lead, slug, terms({ concours: false }));
  for (const who of [lead, m, n]) await rights().consent(who, slug, { version: 1 });
  // v2 only grants more (concours back): the lead and N accept, M (still a member) has not.
  await rights().update(lead, slug, terms());
  await rights().consent(lead, slug, { version: 2 });
  await rights().consent(n, slug, { version: 2 });
  const held = await prisma.chapter.create({ data: { workId, number: 1, status: 'scheduled', publishAt: new Date(Date.now() - 60_000), rightsHeldAt: new Date() } });
  expect(await optOuts(workId)).toEqual(['concours']);
  // M leaves: a former co-author need not consent to a version that only grants more than what they accepted.
  await members().revokeMember(m, (await memberRow(workId, m)).id);
  expect((await rightsStatus(prisma as never, workId)).pending).toEqual([]);
  expect(await optOuts(workId)).toEqual([]);
  expect((await prisma.chapter.findUniqueOrThrow({ where: { id: held.id } })).rightsHeldAt).toBeNull();
  await expectNoDrift(workId);
});
