/**
 * MC-3 Mode B « Rejoindre ce projet » against a REAL Postgres: what a mocked Prisma cannot prove.
 *  - the request reaches the team: the leaders decide (/invitations « Reçues »), everyone else is told;
 *  - every leader must accept (CS-10), one declining closes it; the membership is granted exactly once, even when
 *    the last two leaders accept at the same moment;
 *  - the gates: the « Demandes de collaboration » toggle, blocks (MC-10), duplicates, already a member, rate limit.
 * Skips when the database is unreachable. The E&P database is on :5436; never point this at :5433.
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

import { ConflictException, ForbiddenException, HttpException, NotFoundException } from '@nestjs/common';
import { JOIN_REQUESTS_PER_PROJECT } from '@encre-et-plume/shared';
import { InvitationsService } from './invitations.service';
import { BlocksService } from '../blocks/blocks.service';
import { MembersService } from '../projects/members.service';

const prisma = new PrismaClient();
const tag = randomUUID().slice(0, 8);
let dbAvailable = false;
const accountIds: string[] = [];
const workIds: string[] = [];
const projectIds: string[] = [];
const notifications = { create: jest.fn().mockResolvedValue(null) };
const queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
const connections = { ensureConnected: jest.fn().mockResolvedValue(undefined) };
const service = () =>
  new InvitationsService(prisma as never, notifications as never, connections as never, new BlocksService(prisma as never), queue as never);
const members = () => new MembersService(prisma as never, notifications as never, { incrOrThrow: async () => 1, expire: async () => undefined } as never); // Q14 limiter: always under
const memberId = async (workId: string, accountId: string) => (await prisma.workCreator.findFirstOrThrow({ where: { workId, accountId }, select: { id: true } })).id;
const told = (accountId: string, re: RegExp) => notifications.create.mock.calls.filter((c) => c[0].recipientId === accountId && re.test(c[0].message ?? '')).length;

async function account(k: string, roles: string[] = ['dessinateur']) {
  const a = await prisma.account.create({
    data: {
      displayName: `MC-3 ${k}`,
      email: `mc3j-${tag}-${k}@example.test`,
      passwordHash: 'x',
      profileSlug: `mc3j-${tag}-${k}`,
      profile: { create: { creatorRoles: roles } },
    },
  });
  accountIds.push(a.id);
  return a.id;
}

/** A published work + its project: `lead` owns it; `team` = [accountId, groupRole][]. */
async function project(k: string, lead: string, team: [string, string][] = [], collabOpen = true) {
  const slug = `mc3j-${tag}-${k}`;
  const work = await prisma.work.create({ data: { slug, title: `Œuvre ${k}`, genre: 'Seinen', publishedAt: new Date() } });
  workIds.push(work.id);
  const p = await prisma.project.create({ data: { ownerId: lead, title: `Œuvre ${k}`, slug, workId: work.id, collabOpen } });
  projectIds.push(p.id);
  await prisma.workCreator.create({ data: { workId: work.id, accountId: lead, role: 'scenariste', groupRole: 'leader', sharePct: 100 } });
  for (const [i, [accountId, groupRole]] of team.entries()) {
    await prisma.workCreator.create({ data: { workId: work.id, accountId, role: 'dessinateur', order: i + 1, groupRole } });
  }
  return { workId: work.id, projectId: p.id };
}

const join = (from: string, workId: string, message = "Bonjour") => service().requestToJoin(from, workId, message);
const isMember = async (workId: string, accountId: string) =>
  (await prisma.workCreator.count({ where: { workId, accountId, retiredAt: null } })) === 1;

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbAvailable = true;
  } catch {
    console.warn('join-requests.integration: database unreachable, skipping');
  }
}, 30000);

afterAll(async () => {
  if (dbAvailable) {
    await prisma.invitation.deleteMany({ where: { OR: [{ fromUserId: { in: accountIds } }, { toUserId: { in: accountIds } }] } });
    await prisma.groupProposal.deleteMany({ where: { workId: { in: workIds } } });
    await prisma.groupEvent.deleteMany({ where: { workId: { in: workIds } } });
    await prisma.revenueSplit.deleteMany({ where: { scope: 'project', scopeId: { in: workIds } } });
    await prisma.rightsAgreement.deleteMany({ where: { workId: { in: workIds } } });
    await prisma.userBlock.deleteMany({ where: { blockerId: { in: accountIds } } });
    await prisma.conversationParticipant.deleteMany({ where: { accountId: { in: accountIds } } });
    await prisma.conversation.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.userActionLog.deleteMany({ where: { actorId: { in: accountIds } } });
    await prisma.workCreator.deleteMany({ where: { workId: { in: workIds } } });
    await prisma.project.deleteMany({ where: { workId: { in: workIds } } });
    await prisma.work.deleteMany({ where: { id: { in: workIds } } });
    await prisma.profile.deleteMany({ where: { accountId: { in: accountIds } } });
    await prisma.account.deleteMany({ where: { id: { in: accountIds } } });
  }
  await prisma.$disconnect();
});

beforeEach(() => {
  notifications.create.mockClear();
  queue.enqueue.mockClear();
});

it('reaches the team: the leaders decide, everyone else is told, the sender sees it under « Envoyées »', async () => {
  if (!dbAvailable) return;
  const [lead, co, member, asker] = [await account('t-lead'), await account('t-co'), await account('t-member'), await account('t-asker')];
  const { workId } = await project('team', lead, [[co, 'coleader'], [member, 'member']]);

  const inv = await join(asker, workId, 'Je dessine des décors.');
  expect(inv).toMatchObject({ kind: 'join', to: null, status: 'pending', message: 'Je dessine des décors.', decision: { needed: 2, accepted: 0, viewerAnswer: null } });

  const told = queue.enqueue.mock.calls.map((c) => [c[2].recipientId, c[2].type]);
  expect(told).toEqual(expect.arrayContaining([[lead, 'invitation'], [co, 'invitation'], [member, 'project_activity']]));
  expect(told.some(([r]) => r === asker)).toBe(false);

  for (const leader of [lead, co]) expect((await service().list(leader, 'received', 1, 20)).items.map((i) => i.id)).toContain(inv.id);
  expect((await service().list(member, 'received', 1, 20)).items.map((i) => i.id)).not.toContain(inv.id);
  expect((await service().list(asker, 'sent', 1, 20)).items.map((i) => i.id)).toContain(inv.id);
});

it('needs EVERY leader: one acceptance waits, the last one grants the membership and tells the asker', async () => {
  if (!dbAvailable) return;
  const [lead, co, asker] = [await account('a-lead'), await account('a-co'), await account('a-asker')];
  const { workId } = await project('all', lead, [[co, 'coleader']]);
  const inv = await join(asker, workId);

  const half = await service().respond(lead, inv.id, { status: 'accepted' });
  expect(half).toMatchObject({ status: 'pending', decision: { needed: 2, accepted: 1, viewerAnswer: 'accepted' } });
  expect(await isMember(workId, asker)).toBe(false);
  // Answering again records nothing and reads the request's state (never a 409 for the one who already answered).
  expect(await service().respond(lead, inv.id, { status: 'accepted' })).toMatchObject({ status: 'pending', decision: { accepted: 1, viewerAnswer: 'accepted' } });
  expect(await prisma.invitationDecision.count({ where: { invitationId: inv.id } })).toBe(1);

  const done = await service().respond(co, inv.id, { status: 'accepted' });
  expect(done.status).toBe('accepted');
  expect(await isMember(workId, asker)).toBe(true);
  expect(notifications.create.mock.calls.some((c) => c[0].recipientId === asker && /acceptée/.test(c[0].message))).toBe(true);
});

it('one leader declining closes it: no membership, the asker is told', async () => {
  if (!dbAvailable) return;
  const [lead, co, asker] = [await account('d-lead'), await account('d-co'), await account('d-asker')];
  const { workId } = await project('decline', lead, [[co, 'coleader']]);
  const inv = await join(asker, workId);

  await service().respond(lead, inv.id, { status: 'accepted' });
  expect((await service().respond(co, inv.id, { status: 'declined' })).status).toBe('declined');
  expect(await isMember(workId, asker)).toBe(false);
  expect((await service().respond(lead, inv.id, { status: 'accepted' })).status).toBe('declined'); // the state, not a 409
  expect(notifications.create.mock.calls.some((c) => c[0].recipientId === asker && /refusée/.test(c[0].message))).toBe(true);
});

it('only a leader of that project answers; a plain member cannot', async () => {
  if (!dbAvailable) return;
  const [lead, member, asker, stranger] = [await account('o-lead'), await account('o-member'), await account('o-asker'), await account('o-x')];
  const { workId } = await project('only', lead, [[member, 'member']]);
  const inv = await join(asker, workId);
  await expect(service().respond(member, inv.id, { status: 'accepted' })).rejects.toBeInstanceOf(ForbiddenException);
  await expect(service().respond(stranger, inv.id, { status: 'accepted' })).rejects.toBeInstanceOf(ForbiddenException);
  await expect(service().respond(asker, inv.id, { status: 'accepted' })).rejects.toBeInstanceOf(ForbiddenException);
});

it('the last two leaders accepting at the same moment grant the membership exactly once', async () => {
  if (!dbAvailable) return;
  const [lead, co, co2, asker] = [await account('r-lead'), await account('r-co'), await account('r-co2'), await account('r-asker')];
  const { workId } = await project('race', lead, [[co, 'coleader'], [co2, 'coleader']]);
  const inv = await join(asker, workId);
  await service().respond(lead, inv.id, { status: 'accepted' });

  const results = await Promise.allSettled([
    service().respond(co, inv.id, { status: 'accepted' }),
    service().respond(co2, inv.id, { status: 'accepted' }),
  ]);
  expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
  const row = await prisma.invitation.findUniqueOrThrow({ where: { id: inv.id }, include: { decisions: true } });
  expect(row.status).toBe('accepted');
  expect(row.decisions).toHaveLength(3);
  expect(await prisma.workCreator.count({ where: { workId, accountId: asker } })).toBe(1);
  expect(notifications.create.mock.calls.filter((c) => c[0].recipientId === asker && /acceptée/.test(c[0].message))).toHaveLength(1);
});

it('honours the toggle, blocks, duplicates, membership and the rate limit', async () => {
  if (!dbAvailable) return;
  const [lead, member, asker, blocker] = [await account('g-lead'), await account('g-member'), await account('g-asker'), await account('g-blocker')];
  const closed = await project('closed', lead, [], false);
  await expect(join(asker, closed.workId)).rejects.toBeInstanceOf(ForbiddenException);

  const open = await project('open', lead, [[member, 'member'], [blocker, 'member']]);
  await expect(join(member, open.workId)).rejects.toBeInstanceOf(ConflictException); // already in the team

  await prisma.userBlock.create({ data: { blockerId: blocker, blockedId: asker, kind: 'block' } });
  await expect(join(asker, open.workId)).rejects.toBeInstanceOf(NotFoundException); // no block disclosure
  await prisma.userBlock.deleteMany({ where: { blockerId: blocker } });

  await join(asker, open.workId);
  await expect(join(asker, open.workId)).rejects.toBeInstanceOf(ConflictException); // one pending per project

  // Declined again and again: the per-project limit stops the next one.
  for (let i = 1; i < JOIN_REQUESTS_PER_PROJECT; i += 1) {
    const pending = await prisma.invitation.findFirstOrThrow({ where: { fromUserId: asker, projectId: { not: null }, status: 'pending' } });
    await service().respond(lead, pending.id, { status: 'declined' });
    await join(asker, open.workId);
  }
  const last = await prisma.invitation.findFirstOrThrow({ where: { fromUserId: asker, status: 'pending' } });
  await service().respond(lead, last.id, { status: 'declined' });
  const limited = await join(asker, open.workId).catch((e: unknown) => e);
  expect(limited).toBeInstanceOf(HttpException);
  expect((limited as HttpException).getStatus()).toBe(429);
});

it('an unknown or unpublished work answers the same 404', async () => {
  if (!dbAvailable) return;
  const [lead, asker] = [await account('u-lead'), await account('u-asker')];
  const { workId } = await project('draft', lead);
  await prisma.work.update({ where: { id: workId }, data: { publishedAt: null } });
  await expect(join(asker, workId)).rejects.toBeInstanceOf(NotFoundException);
  await expect(join(asker, randomUUID())).rejects.toBeInstanceOf(NotFoundException);
});

// ── Fix round 1: a request never stays stuck pending ──────────────────────────────────────────────────────────

it('a leader leaving after the others accepted settles it: every CURRENT leader accepted, the asker joins once', async () => {
  if (!dbAvailable) return;
  const [lead, co, asker] = [await account('lv-lead'), await account('lv-co'), await account('lv-asker')];
  const { workId } = await project('leave', lead, [[co, 'coleader']]);
  const inv = await join(asker, workId);
  await service().respond(lead, inv.id, { status: 'accepted' });

  await members().revokeMember(co, await memberId(workId, co)); // the co-leader leaves without answering
  expect((await prisma.invitation.findUniqueOrThrow({ where: { id: inv.id } })).status).toBe('accepted');
  expect(await isMember(workId, asker)).toBe(true);
  expect(told(asker, /acceptée/)).toBe(1);
  // The join is in the group's own history, once.
  expect(await prisma.groupEvent.count({ where: { workId, kind: 'joined', subjectId: asker } })).toBe(1);
  const joins = (await members().getMembers(lead, `mc3j-${tag}-leave`)).activity.filter((a) => a.kind === 'joined');
  expect(joins).toHaveLength(1);
});

it('a leader stepping down, or demoted by an applied proposal, settles it too', async () => {
  if (!dbAvailable) return;
  const [lead, co, co2, asker, asker2] = [await account('sd-lead'), await account('sd-co'), await account('sd-co2'), await account('sd-asker'), await account('sd-asker2')];
  const { workId } = await project('stepdown', lead, [[co, 'coleader'], [co2, 'coleader']]);
  const slug = `mc3j-${tag}-stepdown`;
  const first = await join(asker, workId);
  const second = await join(asker2, workId);
  for (const id of [first.id, second.id]) {
    await service().respond(lead, id, { status: 'accepted' });
    await service().respond(co, id, { status: 'accepted' });
  }
  // co2 steps down: both requests now have every current leader's acceptance.
  await members().updateMember(co2, await memberId(workId, co2), { groupRole: 'member' });
  expect(await isMember(workId, asker)).toBe(true);
  expect(await isMember(workId, asker2)).toBe(true);

  // An applied demotion: co is demoted with their own consent while a third request waits on them.
  const asker3 = await account('sd-asker3');
  const third = await join(asker3, workId);
  await service().respond(lead, third.id, { status: 'accepted' });
  const demotion = (await members().updateMember(lead, await memberId(workId, co), { groupRole: 'member' })).proposals[0]!;
  await members().answerProposal(co, slug, demotion.id, 'accept');
  expect((await prisma.invitation.findUniqueOrThrow({ where: { id: third.id } })).status).toBe('accepted');
  expect(await isMember(workId, asker3)).toBe(true);
});

it('expires like a proposal: an expired request reads as expired, takes no answer, and can be asked again', async () => {
  if (!dbAvailable) return;
  const [lead, asker] = [await account('ex-lead'), await account('ex-asker')];
  const { workId } = await project('expiry', lead);
  const inv = await join(asker, workId);
  expect((await prisma.invitation.findUniqueOrThrow({ where: { id: inv.id } })).expiresAt).not.toBeNull();
  await prisma.invitation.update({ where: { id: inv.id }, data: { expiresAt: new Date(Date.now() - 1000) } });

  expect((await service().list(lead, 'received', 1, 20)).items.find((i) => i.id === inv.id)?.status).toBe('expired');
  expect((await service().respond(lead, inv.id, { status: 'accepted' })).status).toBe('expired');
  expect(await isMember(workId, asker)).toBe(false);
  expect(await prisma.invitationDecision.count({ where: { invitationId: inv.id } })).toBe(0);
  const again = await join(asker, workId);
  expect(again.status).toBe('pending');
});

it('an archived project takes no answer; a direct invitation also writes the joined event', async () => {
  if (!dbAvailable) return;
  const [lead, asker, guest] = [await account('ar-lead'), await account('ar-asker'), await account('ar-guest')];
  const { workId, projectId } = await project('archive', lead);
  const inv = await join(asker, workId);
  await prisma.project.update({ where: { id: projectId }, data: { archivedAt: new Date() } });
  await expect(service().respond(lead, inv.id, { status: 'accepted' })).rejects.toBeInstanceOf(ConflictException);
  expect(await isMember(workId, asker)).toBe(false);
  await prisma.project.update({ where: { id: projectId }, data: { archivedAt: null } });

  const sent = await service().create(lead, { kind: 'direct', toUsers: [guest], projectId });
  await service().respond(guest, sent.results[0]!.invitation!.id, { status: 'accepted' });
  expect(await prisma.groupEvent.count({ where: { workId, kind: 'joined', subjectId: guest } })).toBe(1);
});

it('asks for rights consent only when the request actually brought someone in', async () => {
  if (!dbAvailable) return;
  const [lead, asker] = [await account('rc-lead'), await account('rc-asker')];
  const { workId, projectId } = await project('rights', lead);
  await prisma.rightsAgreement.create({ data: { workId, version: 1, ownershipModel: 'equal', clauses: { publication: true, promotion: true, concours: true, espace_editeurs: true }, createdById: lead } });
  const inv = await join(asker, workId);
  // Meanwhile the asker came in through a direct invitation (one rights request).
  const sent = await service().create(lead, { kind: 'direct', toUsers: [asker], projectId });
  await service().respond(asker, sent.results[0]!.invitation!.id, { status: 'accepted' });
  queue.enqueue.mockClear();
  await service().respond(lead, inv.id, { status: 'accepted' });
  expect(queue.enqueue.mock.calls.filter((c) => c[1] === 'rights-consent')).toHaveLength(0);
});


it('an erased person\'s pending request is never accepted: neither by a settle nor by an answer', async () => {
  if (!dbAvailable) return;
  const [lead, co, asker] = [await account('er-lead'), await account('er-co'), await account('er-asker')];
  const { workId } = await project('erased', lead, [[co, 'coleader']]);
  const inv = await join(asker, workId);
  await service().respond(lead, inv.id, { status: 'accepted' });
  await prisma.account.update({ where: { id: asker }, data: { deletedAt: new Date() } }); // erased (its job not run here)

  await members().revokeMember(co, await memberId(workId, co)); // every remaining leader accepted: a settle runs
  expect(await prisma.workCreator.count({ where: { workId, accountId: asker } })).toBe(0);
  expect((await prisma.invitation.findUniqueOrThrow({ where: { id: inv.id } })).status).toBe('pending');
  await expect(service().respond(lead, inv.id, { status: 'accepted' })).rejects.toBeInstanceOf(NotFoundException);
  expect(await prisma.workCreator.count({ where: { workId, accountId: asker } })).toBe(0);
});
