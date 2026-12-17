/**
 * AccountErasureProcessor unit tests (F-14 + F-15).
 * Core RGPD safety net: asserts EVERY Account FK relation is handled.
 * FK erasure order: DataExport → PortfolioItem → Profile → Notifications → Media →
 *                   NotificationPreference → Tokens → tombstone Account.
 * ConsentRecord: KEPT (legal proof).
 */

import { ConflictException } from '@nestjs/common';
import { emailHash } from '../../accounts/email-denylist';
import { AccountErasureProcessor } from './account-erasure.processor';
import { ANONYMIZED_DISPLAY_NAME } from '@encre-et-plume/shared';
import { PERSONAL_MEDIA_KINDS } from '../../media/media.service';
import { deleteSoleProjects } from '../../projects/project-purge';
import { syncRightsOptOuts } from '../../projects/rights';

// The CS-16 delete + purge has its own spec (project-purge.spec.ts); here only the call and its order.
jest.mock('../../projects/project-purge', () => ({ deleteSoleProjects: jest.fn().mockResolvedValue(0) }));
// CS-11's rights sync has its own spec; here only that a retired credit triggers it.
jest.mock('../../projects/rights', () => ({ syncRightsOptOuts: jest.fn().mockResolvedValue({ complete: false }) }));

const ACCOUNT_ID = 'acc-1';

const ACTIVE_ACCOUNT = {
  id: ACCOUNT_ID,
  displayName: 'Yuki Moreau',
  email: 'yuki@test.com',
  passwordHash: 'hash',
  profileSlug: 'yuki-moreau',
  avatar: 'avatar/acc-1/m.jpg',
  deletedAt: null,
};

// Tracks the order and calls made within the $transaction callback.
type TxCall = { model: string; op: string; args: unknown };
type TxModel = {
  findMany: jest.Mock;
  deleteMany: jest.Mock;
  updateMany: jest.Mock;
  update: jest.Mock;
};
type Tx = Record<string, TxModel>;

function makePrisma() {
  const txCalls: TxCall[] = [];

  // tx object mirrors each model method and records calls in order
  const makeTxModel = (model: string): TxModel => ({
    findMany: jest.fn(() => Promise.resolve([])),
    deleteMany: jest.fn((args: unknown) => { txCalls.push({ model, op: 'deleteMany', args }); return Promise.resolve({}); }),
    updateMany: jest.fn((args: unknown) => { txCalls.push({ model, op: 'updateMany', args }); return Promise.resolve({}); }),
    update: jest.fn((args: unknown) => { txCalls.push({ model, op: 'update', args }); return Promise.resolve({}); }),
  });

  const tx: Tx = {
    dataExport: makeTxModel('dataExport'),
    portfolioItem: makeTxModel('portfolioItem'),
    profile: makeTxModel('profile'),
    notification: makeTxModel('notification'),
    media: makeTxModel('media'),
    notificationPreference: makeTxModel('notificationPreference'), // F-15
    supportTicket: makeTxModel('supportTicket'), // F-21
    emailVerificationToken: makeTxModel('emailVerificationToken'),
    passwordResetToken: makeTxModel('passwordResetToken'),
    account: makeTxModel('account'),
    event: makeTxModel('event'), // F-23
    // RGPD follow-up (2026-12-14): models that landed after F-14
    twoFactorCredential: makeTxModel('twoFactorCredential'),
    emailChangeToken: makeTxModel('emailChangeToken'),
    comment: makeTxModel('comment'),
    review: makeTxModel('review'),
    illustration: makeTxModel('illustration'),
    projectCall: makeTxModel('projectCall'),
    report: makeTxModel('report'),
    reportAction: makeTxModel('reportAction'),
    moderationAction: makeTxModel('moderationAction'),
    sanction: makeTxModel('sanction'),
    appeal: makeTxModel('appeal'),
    roleChangeAudit: makeTxModel('roleChangeAudit'),
    userActionLog: makeTxModel('userActionLog'), // AD-10
    articleEvent: makeTxModel('articleEvent'), // AD-8 staff trail
    editorVerificationRequest: makeTxModel('editorVerificationRequest'),
    publisherHouse: makeTxModel('publisherHouse'), // Task 35
    follow: makeTxModel('follow'),
    releaseFollow: makeTxModel('releaseFollow'),
    shortlistEntry: makeTxModel('shortlistEntry'),
    scoutedWork: makeTxModel('scoutedWork'), // Task 24
    contestEntry: makeTxModel('contestEntry'),
    contestVote: makeTxModel('contestVote'),
    donation: makeTxModel('donation'),
    subscription: makeTxModel('subscription'),
    earning: makeTxModel('earning'),
    revenueSplit: makeTxModel('revenueSplit'),
    contractProposal: makeTxModel('contractProposal'),
    contractEvent: makeTxModel('contractEvent'),
    commentHeart: makeTxModel('commentHeart'),
    // RGPD follow-up part 2 (2026-12-14)
    readingProgress: makeTxModel('readingProgress'),
    watchlistItem: makeTxModel('watchlistItem'),
    workPreference: makeTxModel('workPreference'),
    userBlock: makeTxModel('userBlock'),
    connection: makeTxModel('connection'),
    favorite: makeTxModel('favorite'),
    reaction: makeTxModel('reaction'),
    messageLike: makeTxModel('messageLike'),
    // fix round 1
    application: makeTxModel('application'),
    applicationAsset: makeTxModel('applicationAsset'),
    groupProposal: makeTxModel('groupProposal'), // CS-10: its pending proposals go with it
    invitation: makeTxModel('invitation'), // MC-3: its pending invitations and join requests close
    // MR-7
    payment: makeTxModel('payment'),
    refundRequest: makeTxModel('refundRequest'),
    refund: makeTxModel('refund'),
    // AD-12: the admin's financial actions, adjustments and freezes it made as staff.
    financeAudit: makeTxModel('financeAudit'),
    balanceAdjustment: makeTxModel('balanceAdjustment'),
  };
  // The report-snapshot scrub is one raw UPDATE (tagged template): record its SQL and bound values.
  // MR-4 seam: the row lock is a raw SELECT … FOR UPDATE, then the « last live member » re-check.
  Object.assign(tx, {
    $executeRaw: jest.fn((strings: TemplateStringsArray, ...values: unknown[]) => {
      txCalls.push({ model: '$executeRaw', op: 'raw', args: { sql: strings.join('?'), values } });
      return Promise.resolve(0);
    }),
    $queryRaw: jest.fn((strings: TemplateStringsArray, ...values: unknown[]) => {
      txCalls.push({ model: '$queryRaw', op: 'raw', args: { sql: strings.join('?'), values } });
      return Promise.resolve([]);
    }),
    workCreator: {
      findMany: jest.fn((args: unknown) => { txCalls.push({ model: 'workCreator', op: 'findMany', args }); return Promise.resolve([]); }),
      update: jest.fn((args: unknown) => { txCalls.push({ model: 'workCreator', op: 'update', args }); return Promise.resolve({}); }),
    },
    groupEvent: { createMany: jest.fn((args: unknown) => { txCalls.push({ model: 'groupEvent', op: 'createMany', args }); return Promise.resolve({ count: 1 }); }) },
    // MR-6: its payout method (none by default) and the final payout.
    payoutMethod: {
      findUnique: jest.fn().mockResolvedValue(null),
      deleteMany: jest.fn((args: unknown) => { txCalls.push({ model: 'payoutMethod', op: 'deleteMany', args }); return Promise.resolve({ count: 0 }); }),
    },
    payoutFreeze: { findUnique: jest.fn().mockResolvedValue(null), count: jest.fn().mockResolvedValue(0), updateMany: jest.fn().mockResolvedValue({ count: 0 }) }, // AD-12
    payout: {
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn((args: { data: Record<string, unknown> }) => { txCalls.push({ model: 'payout', op: 'create', args }); return Promise.resolve({ id: 'po-final', ...args.data }); }),
    },
    payoutItem: { createMany: jest.fn((args: unknown) => { txCalls.push({ model: 'payoutItem', op: 'createMany', args }); return Promise.resolve({ count: 1 }); }) },
    bannedEmail: { createMany: jest.fn((args: unknown) => { txCalls.push({ model: 'bannedEmail', op: 'createMany', args }); return Promise.resolve({ count: 1 }); }) }, // owner 2026-12-15
  });

  return {
    account: {
      findUnique: jest.fn().mockResolvedValue(ACTIVE_ACCOUNT),
    },
    // MR-4 seam: its open checkouts (before), the subscriptions the erasure marked (after commit).
    subscription: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn().mockResolvedValue(null), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    // MR-6: its payouts in flight, queued after commit; the titles of the works whose page closed.
    payout: { findMany: jest.fn().mockResolvedValue([]) },
    work: { findMany: jest.fn().mockResolvedValue([]) },
    donation: { findMany: jest.fn().mockResolvedValue([]) },
    // MC-3 × CS-10: after commit, the join requests of the projects it left are settled.
    project: { findMany: jest.fn().mockResolvedValue([]) },
    // …and, on a retry after commit, the works the tombstone left (its retired credits).
    workCreator: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn(async (cb: (tx: Tx) => Promise<void>) => cb(tx)),
    _tx: tx,
    _txCalls: txCalls,
  };
}

const PERSONAL_WHERE = { ownerId: ACCOUNT_ID, kind: { in: PERSONAL_MEDIA_KINDS }, id: { notIn: ['att-sent'] } };
function makeMedia() {
  return {
    deletePersonalMedia: jest.fn().mockResolvedValue(undefined),
    personalMediaWhere: jest.fn().mockResolvedValue(PERSONAL_WHERE),
    deleteMediaById: jest.fn().mockResolvedValue(undefined),
  };
}
function makeDeletion() {
  return { remove: jest.fn().mockResolvedValue({ deletedAt: '2026-12-14T10:00:00.000Z', purgeAt: '2027-01-13T10:00:00.000Z' }) };
}

describe('AccountErasureProcessor', () => {
  let processor: AccountErasureProcessor;
  let prisma: ReturnType<typeof makePrisma>;
  let media: ReturnType<typeof makeMedia>;
  let deletion: ReturnType<typeof makeDeletion>;
  let queue: { enqueue: jest.Mock };
  let provider: { cancelSubscription: jest.Mock; expireCheckout: jest.Mock };
  let email: { send: jest.Mock };

  beforeEach(() => {
    prisma = makePrisma();
    media = makeMedia();
    deletion = makeDeletion();
    queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
    provider = { cancelSubscription: jest.fn().mockResolvedValue(undefined), expireCheckout: jest.fn().mockResolvedValue(undefined) };

    email = { send: jest.fn().mockResolvedValue(undefined) };
    processor = new AccountErasureProcessor(prisma as never, media as never, deletion as never, queue as never, provider as never, email as never);
  });

  it('has queue = "account-erasure"', () => {
    expect(processor.queue).toBe('account-erasure');
  });

  // ── Idempotency ────────────────────────────────────────────────────────────

  it('is idempotent: no-op when account displayName is already "Utilisateur supprimé"', async () => {
    prisma.account.findUnique.mockResolvedValue({
      ...ACTIVE_ACCOUNT,
      displayName: ANONYMIZED_DISPLAY_NAME,
    });

    await processor.process({ accountId: ACCOUNT_ID }, {} as never);

    expect(media.deletePersonalMedia).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('MC-3: a retry after commit settles again the join requests of the works the tombstone left (idempotent)', async () => {
    prisma.account.findUnique.mockResolvedValue({ ...ACTIVE_ACCOUNT, displayName: ANONYMIZED_DISPLAY_NAME });
    prisma.workCreator.findMany.mockResolvedValue([{ workId: 'w-old' }]);
    await processor.process({ accountId: ACCOUNT_ID }, {} as never);
    expect(prisma.workCreator.findMany).toHaveBeenCalledWith({ where: { accountId: ACCOUNT_ID, retiredAt: { not: null } }, select: { workId: true } });
    expect(prisma.project.findMany).toHaveBeenCalledWith({ where: { workId: { in: ['w-old'] }, deletedAt: null }, select: { id: true, workId: true } });
  });

  it('MC-3: its pending invitations and join requests, sent or received, close as expired in the transaction', async () => {
    await processor.process({ accountId: ACCOUNT_ID }, {} as never);
    expect(prisma._tx.invitation.updateMany).toHaveBeenCalledWith({
      where: { status: 'pending', OR: [{ fromUserId: ACCOUNT_ID }, { toUserId: ACCOUNT_ID }] },
      data: { status: 'expired', respondedAt: expect.any(Date) },
    });
  });

  it('is idempotent: no-op when account row is missing (already hard-deleted by prior run)', async () => {
    prisma.account.findUnique.mockResolvedValue(null);

    await processor.process({ accountId: ACCOUNT_ID }, {} as never);

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  // ── S3 best-effort ────────────────────────────────────────────────────────

  it('calls deletePersonalMedia (S3 best-effort) before the DB transaction', async () => {
    let s3CallOrder = 0;
    let txCallOrder = 0;

    media.deletePersonalMedia.mockImplementation(() => {
      s3CallOrder = 1;
      return Promise.resolve();
    });

    prisma.$transaction.mockImplementation(async (cb: (tx: Tx) => Promise<void>) => {
      txCallOrder = 2;
      await cb(prisma._tx);
    });

    await processor.process({ accountId: ACCOUNT_ID }, {} as never);

    expect(media.deletePersonalMedia).toHaveBeenCalledWith(ACCOUNT_ID);
    expect(s3CallOrder).toBe(1);
    expect(txCallOrder).toBe(2);
  });

  // ── FK-by-FK erasure checklist ─────────────────────────────────────────────

  it('CHECKLIST: DataExport rows deleted', async () => {
    await processor.process({ accountId: ACCOUNT_ID }, {} as never);

    expect(prisma._tx.dataExport.deleteMany).toHaveBeenCalledWith({
      where: { accountId: ACCOUNT_ID },
    });
  });

  it('CHECKLIST: PortfolioItem rows deleted (children of Profile)', async () => {
    await processor.process({ accountId: ACCOUNT_ID }, {} as never);

    expect(prisma._tx.portfolioItem.deleteMany).toHaveBeenCalledWith({
      where: { profile: { accountId: ACCOUNT_ID } },
    });
  });

  it('CHECKLIST: Profile row deleted', async () => {
    await processor.process({ accountId: ACCOUNT_ID }, {} as never);

    expect(prisma._tx.profile.deleteMany).toHaveBeenCalledWith({
      where: { accountId: ACCOUNT_ID },
    });
  });

  it('CHECKLIST: received Notifications deleted (purge)', async () => {
    await processor.process({ accountId: ACCOUNT_ID }, {} as never);

    expect(prisma._tx.notification.deleteMany).toHaveBeenCalledWith({
      where: { recipientId: ACCOUNT_ID },
    });
  });

  it('CHECKLIST: sent Notifications keep their slot in others\' inbox, sourceUserId AND the stored text nulled', async () => {
    await processor.process({ accountId: ACCOUNT_ID }, {} as never);

    // The stored text bakes the sender's name (« Yuki Moreau vous a fait un don de 5 € »): it must not
    // outlive the erasure. Null falls back to the per-type label, rendered without a name.
    expect(prisma._tx.notification.updateMany).toHaveBeenCalledWith({
      where: { sourceUserId: ACCOUNT_ID },
      data: { sourceUserId: null, message: null },
    });
  });

  it('CHECKLIST: personal Media rows deleted (S3 bytes done above by deletePersonalMedia); work media rows kept', async () => {
    await processor.process({ accountId: ACCOUNT_ID }, {} as never);

    // Chapter pages, assets, covers, illustrations, contest and call files serve co-creators and published
    // works: their rows (and bytes) stay, owned by the tombstone (CS-10, droit de paternité).
    // Same `where` as the S3 step: personal kinds, minus the attachments its messages still reference.
    expect(media.personalMediaWhere).toHaveBeenCalledWith(ACCOUNT_ID);
    expect(prisma._tx.media.deleteMany).toHaveBeenCalledWith({ where: PERSONAL_WHERE });
  });

  it('CHECKLIST: EmailVerificationToken rows deleted', async () => {
    await processor.process({ accountId: ACCOUNT_ID }, {} as never);

    expect(prisma._tx.emailVerificationToken.deleteMany).toHaveBeenCalledWith({
      where: { accountId: ACCOUNT_ID },
    });
  });

  it('CHECKLIST: PasswordResetToken rows deleted', async () => {
    await processor.process({ accountId: ACCOUNT_ID }, {} as never);

    expect(prisma._tx.passwordResetToken.deleteMany).toHaveBeenCalledWith({
      where: { accountId: ACCOUNT_ID },
    });
  });

  it('CHECKLIST: NotificationPreference rows deleted (F-15 RGPD)', async () => {
    await processor.process({ accountId: ACCOUNT_ID }, {} as never);

    expect(prisma._tx.notificationPreference.deleteMany).toHaveBeenCalledWith({
      where: { accountId: ACCOUNT_ID },
    });
  });

  it('CHECKLIST: SupportTicket rows deleted (F-21 RGPD)', async () => {
    await processor.process({ accountId: ACCOUNT_ID }, {} as never);

    expect(prisma._tx.supportTicket.deleteMany).toHaveBeenCalledWith({
      where: { accountId: ACCOUNT_ID },
    });
  });

  it('CHECKLIST: ConsentRecord KEPT (legal proof, not deleted)', async () => {
    await processor.process({ accountId: ACCOUNT_ID }, {} as never);

    // consentRecord must never appear in txCalls (no delete, no update)
    const consentCalls = prisma._txCalls.filter((c) => c.model === 'consentRecord');
    expect(consentCalls).toHaveLength(0);
  });

  it('CHECKLIST: Account tombstoned with placeholder email/slug and null avatar', async () => {
    await processor.process({ accountId: ACCOUNT_ID }, {} as never);

    expect(prisma._tx.account.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: ACCOUNT_ID },
        data: expect.objectContaining({
          displayName: ANONYMIZED_DISPLAY_NAME,
          email: `deleted+${ACCOUNT_ID}@deleted.encre-et-plume.invalid`,
          profileSlug: `deleted-${ACCOUNT_ID}`,
          avatar: null,
          deletedAt: expect.any(Date),
        }),
      }),
    );
  });

  it('CHECKLIST: tombstone passwordHash is not the original (randomised)', async () => {
    await processor.process({ accountId: ACCOUNT_ID }, {} as never);

    const updateCall = prisma._tx.account.update.mock.calls[0]?.[0] as {
      data: { passwordHash: string };
    };
    expect(updateCall.data.passwordHash).not.toBe(ACTIVE_ACCOUNT.passwordHash);
    expect(typeof updateCall.data.passwordHash).toBe('string');
    expect(updateCall.data.passwordHash.length).toBeGreaterThan(0);
  });

  // ── FK order sanity ────────────────────────────────────────────────────────

  it('DataExport is deleted before Media (drop FK to Media first)', async () => {
    await processor.process({ accountId: ACCOUNT_ID }, {} as never);

    const dataExportIdx = prisma._txCalls.findIndex((c) => c.model === 'dataExport' && c.op === 'deleteMany');
    const mediaIdx = prisma._txCalls.findIndex((c) => c.model === 'media' && c.op === 'deleteMany');

    expect(dataExportIdx).toBeGreaterThanOrEqual(0);
    expect(mediaIdx).toBeGreaterThanOrEqual(0);
    expect(dataExportIdx).toBeLessThan(mediaIdx);
  });

  it('PortfolioItem is deleted before Profile (child-before-parent)', async () => {
    await processor.process({ accountId: ACCOUNT_ID }, {} as never);

    const piIdx = prisma._txCalls.findIndex((c) => c.model === 'portfolioItem' && c.op === 'deleteMany');
    const profIdx = prisma._txCalls.findIndex((c) => c.model === 'profile' && c.op === 'deleteMany');

    expect(piIdx).toBeLessThan(profIdx);
  });

  // ── F-23 B16 · audience events are ANONYMISED, never deleted ────────────────

  it('CHECKLIST: Event.accountId nulled (anonymize) — aggregates must stay correct', async () => {
    await processor.process({ accountId: ACCOUNT_ID }, {} as never);

    expect(prisma._tx.event.updateMany).toHaveBeenCalledWith({
      where: { accountId: ACCOUNT_ID },
      data: { accountId: null },
    });
  });

  it('B16 · never deletes the erased account\'s events', async () => {
    await processor.process({ accountId: ACCOUNT_ID }, {} as never);

    expect(prisma._tx.event.deleteMany).not.toHaveBeenCalled();
  });

  it('B16 · the anonymisation runs INSIDE the erasure transaction', async () => {
    await processor.process({ accountId: ACCOUNT_ID }, {} as never);

    expect(prisma._txCalls.some((c) => c.model === 'event' && c.op === 'updateMany')).toBe(true);
  });

  // ── RGPD follow-up (2026-12-14): data that landed after F-14 ────────────────
  // Unit level: the calls and their shape. rgpd.integration.spec.ts proves each decision on Postgres.

  const run = () => processor.process({ accountId: ACCOUNT_ID }, {} as never);
  const callsOn = (model: string) => prisma._txCalls.filter((c) => c.model === model);

  it('tombstone also drops the DR-10 birthdate', async () => {
    await run();
    expect(prisma._tx.account.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ birthdate: null }) }),
    );
  });

  it('F-18: 2FA credential and pending email-change tokens deleted', async () => {
    await run();
    expect(prisma._tx.twoFactorCredential.deleteMany).toHaveBeenCalledWith({ where: { accountId: ACCOUNT_ID } });
    expect(prisma._tx.emailChangeToken.deleteMany).toHaveBeenCalledWith({ where: { accountId: ACCOUNT_ID } });
  });

  it('PUB-2: own comments KEPT with the body erased; never deleted (others\' replies hang off them)', async () => {
    await run();
    expect(prisma._tx.comment.updateMany).toHaveBeenCalledWith({ where: { authorId: ACCOUNT_ID }, data: { body: '' } });
    expect(prisma._tx.comment.deleteMany).not.toHaveBeenCalled();
  });

  it('PUB-3: own reviews KEPT, authorName tombstoned and text erased', async () => {
    await run();
    expect(prisma._tx.review.updateMany).toHaveBeenCalledWith({
      where: { authorId: ACCOUNT_ID },
      data: { authorName: ANONYMIZED_DISPLAY_NAME, text: '' },
    });
    expect(prisma._tx.review.deleteMany).not.toHaveBeenCalled();
  });

  it('denormalised name copies follow the tombstone (credit link kept)', async () => {
    await run();
    expect(prisma._tx.illustration.updateMany).toHaveBeenCalledWith({ where: { artistId: ACCOUNT_ID }, data: { artistName: ANONYMIZED_DISPLAY_NAME } });
    expect(prisma._tx.projectCall.updateMany).toHaveBeenCalledWith({ where: { authorId: ACCOUNT_ID }, data: { authorName: ANONYMIZED_DISPLAY_NAME } });
    expect(prisma._tx.illustration.deleteMany).not.toHaveBeenCalled();
  });

  it('PUB-6: reports filed KEPT, reporter dissociated and the free-text details erased', async () => {
    await run();
    expect(prisma._tx.report.updateMany).toHaveBeenCalledWith({ where: { reporterId: ACCOUNT_ID }, data: { reporterId: null, details: null } });
    expect(prisma._tx.report.deleteMany).not.toHaveBeenCalled();
  });

  it('AD-2: staff snapshots of reports ABOUT the account\'s content are scrubbed (one SQL statement, name bound)', async () => {
    await run();
    const raw = callsOn('$executeRaw').filter((c) => (c.args as { sql: string }).sql.includes('UPDATE "Report"')); // one statement
    expect(raw).toHaveLength(1);
    const { sql, values } = raw[0]!.args as { sql: string; values: unknown[] };
    expect(sql).toContain('UPDATE "Report"');
    expect(values).toEqual(expect.arrayContaining([ACCOUNT_ID, ACTIVE_ACCOUNT.displayName, ANONYMIZED_DISPLAY_NAME]));
  });

  it('audit rows KEPT with the actor id set null (reports, report actions, moderation, roles, editor verification)', async () => {
    await run();
    expect(prisma._tx.report.updateMany).toHaveBeenCalledWith({ where: { resolvedById: ACCOUNT_ID }, data: { resolvedById: null } });
    expect(prisma._tx.reportAction.updateMany).toHaveBeenCalledWith({ where: { actorId: ACCOUNT_ID }, data: { actorId: null } });
    expect(prisma._tx.moderationAction.updateMany).toHaveBeenCalledWith({ where: { actorId: ACCOUNT_ID }, data: { actorId: null } });
    expect(prisma._tx.comment.updateMany).toHaveBeenCalledWith({ where: { moderatedById: ACCOUNT_ID }, data: { moderatedById: null } });
    expect(prisma._tx.review.updateMany).toHaveBeenCalledWith({ where: { moderatedById: ACCOUNT_ID }, data: { moderatedById: null } });
    expect(prisma._tx.roleChangeAudit.updateMany).toHaveBeenCalledWith({ where: { changedBy: ACCOUNT_ID }, data: { changedBy: null } });
    expect(prisma._tx.editorVerificationRequest.updateMany).toHaveBeenCalledWith({ where: { decidedById: ACCOUNT_ID }, data: { decidedById: null } });
    for (const m of ['reportAction', 'moderationAction', 'roleChangeAudit']) expect(prisma._tx[m]!.deleteMany).not.toHaveBeenCalled();
  });

  it('MR-7: its payments and refunds are KEPT (accounting); its refund requests lose their free text; its staff decisions their actor', async () => {
    await run();
    expect(prisma._tx.refundRequest.updateMany).toHaveBeenCalledWith({ where: { requesterId: ACCOUNT_ID }, data: { details: null } });
    expect(prisma._tx.refundRequest.updateMany).toHaveBeenCalledWith({ where: { decidedById: ACCOUNT_ID }, data: { decidedById: null } });
    expect(prisma._tx.refund.updateMany).toHaveBeenCalledWith({ where: { actorId: ACCOUNT_ID }, data: { actorId: null } });
    for (const m of ['payment', 'refundRequest', 'refund']) expect(prisma._tx[m]!.deleteMany).not.toHaveBeenCalled();
  });

  it('AD-12: where it acted as admin (a financial action, an adjustment, a freeze), the rows are KEPT and its id nulled', async () => {
    await run();
    expect(prisma._tx.financeAudit.updateMany).toHaveBeenCalledWith({ where: { actorId: ACCOUNT_ID }, data: { actorId: null } });
    expect(prisma._tx.balanceAdjustment.updateMany).toHaveBeenCalledWith({ where: { adminId: ACCOUNT_ID }, data: { adminId: null } });
    expect((prisma._tx as unknown as { payoutFreeze: { updateMany: jest.Mock } }).payoutFreeze.updateMany).toHaveBeenCalledWith({ where: { frozenById: ACCOUNT_ID }, data: { frozenById: null } });
    for (const m of ['financeAudit', 'balanceAdjustment']) expect(prisma._tx[m]!.deleteMany).not.toHaveBeenCalled();
  });

  it('MR-7 fix round 2: an issued receipt or credit note never changes (C. com. L123-22, RGPD 17(3)(b)): no Payment is written', async () => {
    await run();
    expect(callsOn('$executeRaw').filter((c) => (c.args as { sql: string }).sql.includes('"Payment"'))).toEqual([]);
    expect(prisma._tx.payment.updateMany).not.toHaveBeenCalled();
    expect(prisma._tx.payment.update).not.toHaveBeenCalled();
  });

  it('AD-10: its action log is KEPT (the record of what happened) without the person: actor, ip and browser nulled', async () => {
    await run();
    expect(prisma._tx.userActionLog!.updateMany).toHaveBeenCalledWith({ where: { actorId: ACCOUNT_ID }, data: { actorId: null, ip: null, userAgent: null } });
    expect(prisma._tx.userActionLog!.deleteMany).not.toHaveBeenCalled();
    // The AD-8 article trail it acted in follows the same rule (its mirrored log row already loses the actor).
    expect(prisma._tx.articleEvent!.updateMany).toHaveBeenCalledWith({ where: { actorId: ACCOUNT_ID }, data: { actorId: null } });
  });

  it('PUB-4 / DR-15 / PE-3: follows, release follows and shortlist rows deleted in both directions', async () => {
    await run();
    expect(prisma._tx.follow.deleteMany).toHaveBeenCalledWith({ where: { OR: [{ followerId: ACCOUNT_ID }, { creatorId: ACCOUNT_ID }] } });
    expect(prisma._tx.releaseFollow.deleteMany).toHaveBeenCalledWith({ where: { accountId: ACCOUNT_ID } });
    expect(prisma._tx.shortlistEntry.deleteMany).toHaveBeenCalledWith({ where: { OR: [{ editorId: ACCOUNT_ID }, { talentId: ACCOUNT_ID }] } });
  });

  it('Task 24: its private « À repérer » list as a publisher is deleted', async () => {
    await run();
    expect(prisma._tx.scoutedWork!.deleteMany).toHaveBeenCalledWith({ where: { editorId: ACCOUNT_ID } });
  });

  it('PUB-7: votes deleted; its contest entries KEPT, running contests included (owner 2026-12-15: a co-author withdraws it)', async () => {
    await run();
    expect(prisma._tx.contestVote.deleteMany).toHaveBeenCalledWith({ where: { voterId: ACCOUNT_ID } });
    expect(prisma._tx.contestEntry.deleteMany).not.toHaveBeenCalled();
  });

  it('MR-3: donations KEPT (accounting), only the free-text message erased', async () => {
    await run();
    expect(prisma._tx.donation.updateMany).toHaveBeenCalledWith({ where: { donorId: ACCOUNT_ID }, data: { message: null } });
    expect(prisma._tx.donation.deleteMany).not.toHaveBeenCalled();
  });

  it('CS-11: open proposals addressed to me that nobody can sign any more are closed as VOID, at the source, as the platform; editors told after commit, best-effort', async () => {
    const tx = prisma._tx as any;
    tx.contractProposal.findMany = jest.fn().mockResolvedValue([
      { id: 'k1', editorId: 'ed-1', work: null }, // bound to no title: nobody else can sign
      { id: 'k2', editorId: 'ed-1', work: { title: 'Les Marées', creators: [{ accountId: 'co-1' }] } }, // one other rights-holder
      { id: 'k3', editorId: 'ed-2', work: { title: 'Onibi', creators: [{ accountId: 'a' }, { accountId: 'b' }] } }, // two: they sign between them
    ]);
    tx.contractProposal.updateMany = jest.fn().mockResolvedValue({ count: 1 });
    tx.contractEvent.create = jest.fn().mockResolvedValue({});
    queue.enqueue.mockRejectedValueOnce(new Error('redis down')); // a queue outage never fails the erasure
    await run();
    expect(tx.contractProposal.findMany.mock.calls[0][0].where).toEqual({ talentId: ACCOUNT_ID, status: { in: ['proposed', 'negotiation'] } });
    expect(tx.contractProposal.updateMany.mock.calls.map((c: any[]) => c[0])).toEqual([
      { where: { id: 'k1', status: { in: ['proposed', 'negotiation'] } }, data: { status: 'void', updatedAt: expect.any(Date) } },
      { where: { id: 'k2', status: { in: ['proposed', 'negotiation'] } }, data: { status: 'void', updatedAt: expect.any(Date) } },
    ]);
    expect(tx.contractEvent.create.mock.calls.map((c: any[]) => c[0].data)).toEqual([
      { contractId: 'k1', status: 'void', actorId: null, reason: 'account_erased', at: expect.any(Date) },
      { contractId: 'k2', status: 'void', actorId: null, reason: 'account_erased', at: expect.any(Date) },
    ]);
    expect(queue.enqueue.mock.calls.map((c: any[]) => c[2])).toEqual([
      { recipientId: 'ed-1', type: 'contract_reply', refId: 'k1', message: 'Proposition close : compte supprimé' },
      { recipientId: 'ed-1', type: 'contract_reply', refId: 'k2', message: 'Proposition close : compte supprimé (« Les Marées »)' },
    ]);
  });

  it('money and credit records are never touched: earnings, splits, contracts, hearts', async () => {
    // (No open proposal is addressed to this account here: an unsignable open one is closed as void, tested above.)
    await run();
    for (const m of ['earning', 'revenueSplit', 'contractProposal', 'contractEvent', 'commentHeart']) {
      expect(callsOn(m)).toHaveLength(0);
    }
  });

  describe('MR-4 seam: nothing keeps charging once the account is erased', () => {
    const LIVE = ['active', 'past_due'];
    /** What stops: what it pays, what others pay to its own page, and to the works it was the last live member of. */
    const charged = (works: string[]) => ({
      status: { in: LIVE },
      OR: [{ supporterId: ACCOUNT_ID }, { scope: 'profile', scopeId: ACCOUNT_ID }, { scope: 'project', scopeId: { in: works } }],
    });
    const enqueued = (name: string) => queue.enqueue.mock.calls.filter((c) => c[1] === name);
    // Subscriptions the erased person itself paid (no notice to send: MR-6 tests that part below).
    const marked = (subs: { id: string; providerRef: string }[]) =>
      prisma.subscription.findMany.mockImplementation(({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve(
          where['cancelledByErasure']
            ? subs.map((sub) => ({ supporterId: ACCOUNT_ID, scope: 'profile', scopeId: 'acc-other', tier: { priceCents: 500 }, supporter: { email: 'yuki@test.com', displayName: 'Yuki', deletedAt: null }, ...sub }))
            : [],
        ),
      );

    it('inside the transaction: lock the works it is a live member of (and their credits), THEN decide who was the last live member', async () => {
      (prisma._tx.workCreator as unknown as { findMany: jest.Mock }).findMany.mockImplementation((args: { where: Record<string, unknown> }) => {
        prisma._txCalls.push({ model: 'workCreator', op: 'findMany', args });
        return Promise.resolve(args.where['work'] ? [{ workId: 'w-solo' }] : []);
      });
      await run();
      const [projects, ...rest] = callsOn('$queryRaw');
      // The projects it owns first (they may pass on: Project before Work, the order every writer uses), then the works.
      expect((projects.args as { sql: string }).sql).toMatch(/FROM "Project" WHERE "ownerId" = .*FOR UPDATE/s);
      const lock = rest;
      expect(lock).toHaveLength(1);
      // A joining WorkCreator INSERT takes FOR KEY SHARE on its Work (FK): FOR UPDATE on Work makes it wait. A
      // returning member is an UPDATE of its own WorkCreator row (no parent lock): those rows are locked too.
      expect((lock[0].args as { sql: string }).sql).toMatch(/FROM "Work" w\s+JOIN "WorkCreator"[\s\S]*FOR UPDATE/);
      expect((lock[0].args as { values: unknown[] }).values).toEqual([ACCOUNT_ID]);
      expect(callsOn('workCreator')).toEqual([
        {
          model: 'workCreator',
          op: 'findMany',
          args: {
            where: { accountId: ACCOUNT_ID, retiredAt: null, work: { creators: { none: { accountId: { not: ACCOUNT_ID }, retiredAt: null, account: { deletedAt: null } } } } },
            select: { workId: true },
          },
        },
        // …then, under the same lock, the works that keep live members (its credit is retired there).
        expect.objectContaining({ op: 'findMany', args: expect.objectContaining({ where: { accountId: ACCOUNT_ID, retiredAt: null, workId: { notIn: ['w-solo'] } } }) }),
      ]);
      const order = prisma._txCalls.map((c) => c.model);
      expect(order.indexOf('$queryRaw')).toBeLessThan(order.indexOf('workCreator'));
      expect(order.indexOf('workCreator')).toBeLessThan(order.indexOf('subscription'));
      // …and the durable marker: the rows THIS erasure stopped, for the cancels queued after commit (and on a retry).
      expect(callsOn('subscription')).toEqual([
        {
          model: 'subscription',
          op: 'updateMany',
          args: { where: charged(['w-solo']), data: { status: 'cancelled', cancelledAt: expect.any(Date), cancelledByErasure: ACCOUNT_ID } },
        },
      ]);
    });

    it('the PSP cancels are queued AFTER commit, from the marker, one per stopped subscription, keyed by its id', async () => {
      marked([{ id: 'sub-1', providerRef: 'sub_stripe_1' }]);
      await run();
      expect(prisma.subscription.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { cancelledByErasure: ACCOUNT_ID } }));
      expect(enqueued('subscription-cancel')).toEqual([
        ['account-erasure', 'subscription-cancel', { providerRef: 'sub_stripe_1' }, expect.objectContaining({ idempotencyKey: 'erasure-cancel-sub-1', attempts: expect.any(Number) })],
      ]);
      expect(queue.enqueue.mock.calls[0][3].attempts).toBeGreaterThan(3); // outlasts a provider outage
      expect(queue.enqueue.mock.invocationCallOrder[0]).toBeGreaterThan(prisma.$transaction.mock.invocationCallOrder[0]);
      expect(provider.cancelSubscription).not.toHaveBeenCalled(); // never held by the provider inline
    });

    it('a transaction that fails queues no cancel (nothing was decided)', async () => {
      marked([{ id: 'sub-1', providerRef: 'sub_stripe_1' }]);
      prisma.$transaction.mockRejectedValueOnce(new Error('deadlock detected'));
      await expect(run()).rejects.toThrow('deadlock detected');
      expect(enqueued('subscription-cancel')).toEqual([]);
    });

    it('a retry after commit (the account is already a tombstone) still queues every marked cancel, same keys, and nothing else', async () => {
      prisma.account.findUnique.mockResolvedValue({ ...ACTIVE_ACCOUNT, displayName: ANONYMIZED_DISPLAY_NAME });
      marked([{ id: 'sub-1', providerRef: 'sub_stripe_1' }, { id: 'sub-2', providerRef: 'sub_stripe_2' }]);
      await run();
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(enqueued('subscription-cancel').map((c) => c[3].idempotencyKey)).toEqual(['erasure-cancel-sub-1', 'erasure-cancel-sub-2']);
    });

    it('its open checkouts (subscriptions and donations) are expired through the same queue', async () => {
      prisma.subscription.findMany.mockImplementation(({ where }: { where: { status?: unknown } }) =>
        Promise.resolve(where.status === 'pending' ? [{ id: 'sub-p', checkoutRef: 'cs_sub' }] : []),
      );
      prisma.donation.findMany.mockResolvedValue([{ id: 'don-p', checkoutRef: 'cs_don' }]);
      await run();
      expect(prisma.subscription.findMany).toHaveBeenCalledWith({ where: { supporterId: ACCOUNT_ID, status: 'pending', checkoutRef: { not: null } }, select: { id: true, checkoutRef: true } });
      expect(prisma.donation.findMany).toHaveBeenCalledWith({ where: { donorId: ACCOUNT_ID, status: 'pending', checkoutRef: { not: null } }, select: { id: true, checkoutRef: true } });
      expect(enqueued('checkout-expire')).toEqual([
        ['account-erasure', 'checkout-expire', { sessionId: 'cs_sub', subscriptionId: 'sub-p' }, expect.objectContaining({ idempotencyKey: 'erasure-expire-sub-p' })],
        ['account-erasure', 'checkout-expire', { sessionId: 'cs_don' }, expect.objectContaining({ idempotencyKey: 'erasure-expire-don-p' })],
      ]);
    });

    it('nothing live nor open, nothing queued', async () => {
      await run();
      expect(queue.enqueue).not.toHaveBeenCalled();
    });

    it('the cancel job cancels at the provider now (not at the period end); a provider failure rejects so the queue retries it', async () => {
      await processor.process({ providerRef: 'sub_stripe_1' } as never, { name: 'subscription-cancel' } as never);
      expect(provider.cancelSubscription).toHaveBeenCalledWith('sub_stripe_1', { atPeriodEnd: false });
      expect(prisma.account.findUnique).not.toHaveBeenCalled();
      provider.cancelSubscription.mockRejectedValueOnce(new Error('provider down'));
      await expect(processor.process({ providerRef: 'sub_stripe_1' } as never, { name: 'subscription-cancel' } as never)).rejects.toThrow('provider down');
    });

    it('the expire job closes the checkout; a provider failure rejects (retried)', async () => {
      await processor.process({ sessionId: 'cs_don' } as never, { name: 'checkout-expire' } as never);
      expect(provider.expireCheckout).toHaveBeenCalledWith('cs_don');
      provider.expireCheckout.mockRejectedValueOnce(new Error('provider down'));
      await expect(processor.process({ sessionId: 'cs_don' } as never, { name: 'checkout-expire' } as never)).rejects.toThrow('provider down');
    });

    it('a checkout PAID meanwhile: a donation is done; a subscription is cancelled (and marked) once its payment activated it (retried until then)', async () => {
      const paid = () => new ConflictException('Un paiement est déjà en cours de confirmation pour ce soutien.');
      provider.expireCheckout.mockRejectedValue(paid());
      await expect(processor.process({ sessionId: 'cs_don' } as never, { name: 'checkout-expire' } as never)).resolves.toBeUndefined();

      prisma.subscription.findUnique.mockResolvedValueOnce({ status: 'pending', providerRef: null, supporterId: ACCOUNT_ID });
      await expect(processor.process({ sessionId: 'cs_sub', subscriptionId: 'sub-p' } as never, { name: 'checkout-expire' } as never)).rejects.toThrow();
      expect(provider.cancelSubscription).not.toHaveBeenCalled();

      prisma.subscription.findUnique.mockResolvedValueOnce({ status: 'active', providerRef: 'sub_stripe_9', supporterId: ACCOUNT_ID });
      await processor.process({ sessionId: 'cs_sub', subscriptionId: 'sub-p' } as never, { name: 'checkout-expire' } as never);
      expect(provider.cancelSubscription).toHaveBeenCalledWith('sub_stripe_9', { atPeriodEnd: false });
      expect(prisma.subscription.updateMany).toHaveBeenCalledWith({
        where: { id: 'sub-p', status: { in: LIVE } },
        data: { status: 'cancelled', cancelledAt: expect.any(Date), cancelledByErasure: ACCOUNT_ID },
      });
    });

    // Task 30c: CS-16 reuses this job for a deleted project's open checkouts; nobody was erased there.
    it('a deleted project checkout PAID meanwhile: cancelled now, NOT marked as an erasure, the supporter told with the support-stop copy', async () => {
      provider.expireCheckout.mockRejectedValue(new ConflictException('Un paiement est déjà en cours de confirmation pour ce soutien.'));
      prisma.subscription.findUnique
        .mockResolvedValueOnce({ status: 'active', providerRef: 'sub_stripe_9', supporterId: 'fan-9', scopeId: 'work-9' })
        .mockResolvedValueOnce({ id: 'sub-p', providerRef: 'sub_stripe_9', supporterId: 'fan-9', tier: { priceCents: 450 }, supporter: { email: 'lea@example.test', displayName: 'Léa', deletedAt: null } });
      (prisma.work as unknown as Record<string, jest.Mock>).findUnique = jest.fn().mockResolvedValue({ title: 'Lames de brume' });
      await processor.process({ sessionId: 'cs_sub', subscriptionId: 'sub-p', reason: 'project_deleted' } as never, { name: 'checkout-expire' } as never);
      expect(provider.cancelSubscription).toHaveBeenCalledWith('sub_stripe_9', { atPeriodEnd: false });
      expect(prisma.subscription.updateMany).toHaveBeenCalledWith({ where: { id: 'sub-p', status: { in: LIVE } }, data: { status: 'cancelled', cancelledAt: expect.any(Date) } });
      const notice = 'La page de soutien de « Lames de brume » a fermé : votre abonnement de 4,50 € par mois est arrêté, aucun autre prélèvement ne sera effectué.';
      expect(queue.enqueue).toHaveBeenCalledWith('notifications-fanout', 'support', { recipientId: 'fan-9', type: 'support', refId: 'sub-p', message: notice }, { idempotencyKey: 'project-deleted-notice-sub-p' });
      expect(email.send).toHaveBeenCalledWith('support_page_closed', 'lea@example.test', { displayName: 'Léa', notice }, { idempotencyKey: 'project-deleted-notice-mail-sub-p' });
    });
  });

  // ── RGPD follow-up part 2 (2026-12-14) ─────────────────────────────────────

  it('AD-6: sanctions ABOUT the account KEPT (audit, statement of reasons); an erased staff member is dissociated', async () => {
    await run();
    expect(prisma._tx.sanction.updateMany).toHaveBeenCalledWith({ where: { actorId: ACCOUNT_ID }, data: { actorId: null } });
    expect(prisma._tx.sanction.updateMany).toHaveBeenCalledWith({ where: { liftedById: ACCOUNT_ID }, data: { liftedById: null } });
    expect(prisma._tx.sanction.updateMany).toHaveBeenCalledTimes(2);
    expect(prisma._tx.sanction.deleteMany).not.toHaveBeenCalled();
  });

  it('personal relations deleted: reading progress, watchlist, blocks and connections (both directions)', async () => {
    await run();
    expect(prisma._tx.readingProgress.deleteMany).toHaveBeenCalledWith({ where: { accountId: ACCOUNT_ID } });
    expect(prisma._tx.watchlistItem.deleteMany).toHaveBeenCalledWith({ where: { accountId: ACCOUNT_ID } });
    expect(prisma._tx.workPreference.deleteMany).toHaveBeenCalledWith({ where: { accountId: ACCOUNT_ID } }); // DR-3 hidden series
    expect(prisma._tx.userBlock.deleteMany).toHaveBeenCalledWith({ where: { OR: [{ blockerId: ACCOUNT_ID }, { blockedId: ACCOUNT_ID }] } });
    expect(prisma._tx.connection.deleteMany).toHaveBeenCalledWith({ where: { OR: [{ requesterId: ACCOUNT_ID }, { addresseeId: ACCOUNT_ID }] } });
  });

  it('favorites, reactions and message likes KEPT: they feed counts others see', async () => {
    await run();
    for (const m of ['favorite', 'reaction', 'messageLike']) expect(callsOn(m)).toHaveLength(0);
  });

  it('AD-3: its editor verification requests lose their free text, a still-pending one is deleted', async () => {
    await run();
    expect(prisma._tx.editorVerificationRequest.deleteMany).toHaveBeenCalledWith({ where: { accountId: ACCOUNT_ID, status: 'pending' } });
    expect(prisma._tx.editorVerificationRequest.updateMany).toHaveBeenCalledWith({
      where: { accountId: ACCOUNT_ID },
      data: { houseName: '', website: null, message: null },
    });
  });

  it('Task 35: its publisher house is cleared like the request (name, site, text, logo, a waiting name change)', async () => {
    await run();
    expect(prisma._tx.publisherHouse.updateMany).toHaveBeenCalledWith({
      where: { accountId: ACCOUNT_ID },
      data: { name: '', website: null, description: null, logoUrl: null, pendingName: null, pendingNameAt: null },
    });
  });

  // ── Fix round 1 ─────────────────────────────────────────────────────────────

  it('MC-4: pending applications deleted (each call counter down by one); decided ones lose their samples', async () => {
    prisma._tx.application.findMany.mockResolvedValue([{ id: 'ap-1', callId: 'k-1' }, { id: 'ap-2', callId: 'k-2' }]);
    await run();
    expect(prisma._tx.application.findMany).toHaveBeenCalledWith({ where: { applicantId: ACCOUNT_ID, status: 'pending' }, select: { id: true, callId: true } });
    expect(prisma._tx.application.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['ap-1', 'ap-2'] } } });
    expect(prisma._tx.projectCall.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['k-1', 'k-2'] }, applicationCount: { gt: 0 } },
      data: { applicationCount: { decrement: 1 } },
    });
    expect(prisma._tx.applicationAsset.deleteMany).toHaveBeenCalledWith({ where: { application: { applicantId: ACCOUNT_ID } } });
    expect(prisma._tx.application.updateMany).toHaveBeenCalledWith({ where: { applicantId: ACCOUNT_ID }, data: { sampleUrl: '', message: '' } });
  });

  it('MC-4: no pending application, no counter touched', async () => {
    await run();
    expect(prisma._tx.application.deleteMany).not.toHaveBeenCalled();
    expect(prisma._tx.projectCall.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: { applicationCount: { decrement: 1 } } }));
  });

  it('F-14: sole-owned unpublished projects go through the CS-16 delete + purge, BEFORE the media step and the transaction', async () => {
    const order: string[] = [];
    jest.mocked(deleteSoleProjects).mockImplementation(async () => { order.push('projects'); return 1; });
    media.deletePersonalMedia.mockImplementation(async () => { order.push('media'); });
    prisma.$transaction.mockImplementation(async (cb: (tx: Tx) => Promise<void>) => { order.push('tx'); await cb(prisma._tx); });
    await run();
    expect(deleteSoleProjects).toHaveBeenCalledWith(prisma, media, deletion, ACCOUNT_ID);
    // projects first: the attachments of a deleted project chat are unreferenced by then, so they go too
    expect(order).toEqual(['projects', 'media', 'tx']);
  });

  it('F-14 × CS-10: on a work that keeps live members, its credit is retired and its share redistributed, under the lock, before the action log is nulled', async () => {
    const wc = prisma._tx.workCreator as unknown as { findMany: jest.Mock };
    wc.findMany.mockImplementation((args: { where: Record<string, unknown> }) => {
      prisma._txCalls.push({ model: 'workCreator', op: 'findMany', args });
      const w = args.where;
      if (w['work']) return Promise.resolve([]); // the « last live member » decision: none here
      if (w['accountId'] === ACCOUNT_ID) return Promise.resolve([{ id: 'wc-me', workId: 'w-shared', groupRole: 'coleader', permissions: ['ecriture'], sharePct: 30 }]);
      if ((w['accountId'] as { not?: string } | undefined)?.not === ACCOUNT_ID) return Promise.resolve([{ id: 'wc-a', accountId: 'acc-a', sharePct: 50 }, { id: 'wc-b', accountId: 'acc-b', sharePct: 20 }]);
      return Promise.resolve([]); // the live split read by snapshotSplit (none totals 100 here: no version)
    });
    await run();
    expect(callsOn('workCreator').filter((c) => c.op === 'update').map((c) => c.args)).toEqual([
      { where: { id: 'wc-me' }, data: { retiredAt: expect.any(Date), groupRole: 'member', permissions: [], sharePct: 0 } },
      { where: { id: 'wc-a' }, data: { sharePct: 71 } },
      { where: { id: 'wc-b' }, data: { sharePct: 29 } },
    ]);
    expect(callsOn('groupEvent')[0].args).toEqual({
      data: [
        { workId: 'w-shared', actorId: ACCOUNT_ID, subjectId: ACCOUNT_ID, kind: 'left', before: { groupRole: 'coleader', permissions: ['ecriture'], sharePct: 30 }, after: { reason: 'account_erased' } },
        { workId: 'w-shared', actorId: ACCOUNT_ID, subjectId: 'acc-a', kind: 'share_changed', before: { sharePct: 50 }, after: { sharePct: 71, reason: 'account_erased' } },
        { workId: 'w-shared', actorId: ACCOUNT_ID, subjectId: 'acc-b', kind: 'share_changed', before: { sharePct: 20 }, after: { sharePct: 29, reason: 'account_erased' } },
      ],
    });
    expect(syncRightsOptOuts).toHaveBeenCalledWith(prisma._tx, 'w-shared'); // CS-11: a departure, as on a revoke
    // CS-10 (MR-6): its pending splits no longer match the split in force, and a proposal about it is moot.
    expect(callsOn('groupProposal')).toEqual([
      {
        model: 'groupProposal',
        op: 'updateMany',
        args: { where: { workId: 'w-shared', status: 'pending', OR: [{ kind: 'split' }, { subjectId: ACCOUNT_ID }] }, data: { status: 'cancelled', decidedAt: expect.any(Date) } },
      },
    ]);
    // MC-3: one decider fewer: the project's join requests are settled after commit, under the group lock.
    expect(prisma.project.findMany).toHaveBeenCalledWith({ where: { workId: { in: ['w-shared'] }, deletedAt: null }, select: { id: true, workId: true } });
    const order = prisma._txCalls.map((c) => `${c.model}.${c.op}`);
    expect(order.indexOf('$queryRaw.raw')).toBeLessThan(order.indexOf('workCreator.update'));
    // The group events are mirrored into the action log by a trigger: nulled AFTER them, so none keeps its id.
    expect(order.lastIndexOf('groupEvent.createMany')).toBeLessThan(order.indexOf('userActionLog.updateMany'));
  });

  describe('owner 2026-12-15: a banned person cannot sign up again, even after the erasure', () => {
    it("a banned account's address is denylisted (keyed hash) before the tombstone frees it: covers bans older than the denylist", async () => {
      prisma.account.findUnique.mockResolvedValue({ ...ACTIVE_ACCOUNT, bannedAt: new Date('2026-11-01'), deletedAt: new Date() });
      await processor.process({ accountId: ACCOUNT_ID }, {} as never);
      const order = prisma._txCalls.map((c) => `${c.model}.${c.op}`);
      expect(prisma._txCalls.filter((c) => c.model === 'bannedEmail')).toEqual([
        { model: 'bannedEmail', op: 'createMany', args: { data: [{ accountId: ACCOUNT_ID, emailHash: emailHash('yuki@test.com') }], skipDuplicates: true } },
      ]);
      expect(order.indexOf('bannedEmail.createMany')).toBeLessThan(order.indexOf('account.update'));
    });

    it('an account that is not banned leaves no trace of its address', async () => {
      await processor.process({ accountId: ACCOUNT_ID }, {} as never);
      expect(prisma._txCalls.filter((c) => c.model === 'bannedEmail')).toEqual([]);
    });
  });

  describe('MR-6: money owed to the erased person', () => {
    const SHARE = { earningId: 'e-1', cents: 1500, earnedAt: new Date('2026-12-01') };
    const owed = () =>
      (prisma._tx as unknown as { $queryRaw: jest.Mock }).$queryRaw.mockImplementation((strings: TemplateStringsArray) =>
        Promise.resolve(strings.join('?').includes('"PayoutItem"') ? [SHARE] : []),
      );
    const payoutModel = () => prisma._tx.payout as unknown as { count: jest.Mock; create: jest.Mock };
    const methodModel = () => prisma._tx.payoutMethod as unknown as { findUnique: jest.Mock };

    it('a verified payout account: a final payout of the whole balance (inside the transaction), then the method is deleted', async () => {
      owed();
      methodModel().findUnique.mockResolvedValue({ accountId: ACCOUNT_ID, verified: true, providerRef: 'acct_1', ibanLast4: '0189' });
      await run();
      expect(payoutModel().create).toHaveBeenCalledWith({ data: expect.objectContaining({ creatorId: ACCOUNT_ID, grossCents: 1500, destinationRef: 'acct_1' }) });
      const order = prisma._txCalls.map((c) => `${c.model}.${c.op}`);
      expect(order.indexOf('payout.create')).toBeLessThan(order.indexOf('payoutMethod.deleteMany'));
      expect(callsOn('payoutMethod')).toEqual([{ model: 'payoutMethod', op: 'deleteMany', args: { where: { accountId: ACCOUNT_ID } } }]);
    });

    it('no payout account, an unverified one, or a payout already in flight: no final payout (the remainder stays owed to the tombstone); the method still goes', async () => {
      owed();
      await run();
      methodModel().findUnique.mockResolvedValue({ accountId: ACCOUNT_ID, verified: false, providerRef: 'acct_1', ibanLast4: '0189' });
      await run();
      methodModel().findUnique.mockResolvedValue({ accountId: ACCOUNT_ID, verified: true, providerRef: 'acct_1', ibanLast4: '0189' });
      payoutModel().count.mockResolvedValue(1);
      await run();
      expect(payoutModel().create).not.toHaveBeenCalled();
      expect(callsOn('payoutMethod')).toHaveLength(3);
    });

    it('AD-12: payouts frozen by an admin: no final payout (the money stays owed to the tombstone, for the staff), and the erasure still completes', async () => {
      owed();
      methodModel().findUnique.mockResolvedValue({ accountId: ACCOUNT_ID, verified: true, providerRef: 'acct_1', ibanLast4: '0189' });
      (prisma._tx as unknown as { payoutFreeze: { count: jest.Mock } }).payoutFreeze.count.mockResolvedValue(1);
      await run();
      expect(payoutModel().create).not.toHaveBeenCalled();
      expect(callsOn('payoutMethod')).toEqual([{ model: 'payoutMethod', op: 'deleteMany', args: { where: { accountId: ACCOUNT_ID } } }]);
    });

    it('its payouts in flight are queued AFTER commit, keyed by the payout (a retry on the tombstone re-queues the same key)', async () => {
      prisma.payout.findMany.mockResolvedValue([{ id: 'po-final' }]);
      await run();
      expect(prisma.payout.findMany).toHaveBeenCalledWith({ where: { creatorId: ACCOUNT_ID, status: 'processing' }, select: { id: true } });
      const call = queue.enqueue.mock.calls.find((c) => c[0] === 'payouts')!;
      expect(call.slice(0, 3)).toEqual(['payouts', 'payout', { payoutId: 'po-final' }]);
      expect(call[3]).toMatchObject({ idempotencyKey: 'payout-po-final' });
      expect(queue.enqueue.mock.invocationCallOrder[0]).toBeGreaterThan(prisma.$transaction.mock.invocationCallOrder[0]);

      queue.enqueue.mockClear();
      prisma.account.findUnique.mockResolvedValue({ ...ACTIVE_ACCOUNT, displayName: ANONYMIZED_DISPLAY_NAME });
      await run();
      expect(queue.enqueue.mock.calls.filter((c) => c[0] === 'payouts').map((c) => c[3].idempotencyKey)).toEqual(['payout-po-final']);
    });
  });

  describe('MR-6 × F-14: the supporters whose subscription the erasure stopped are told, once', () => {
    const marked = (subs: object[]) =>
      prisma.subscription.findMany.mockImplementation(({ where }: { where: Record<string, unknown> }) => Promise.resolve(where['cancelledByErasure'] ? subs : []));
    const SUPPORTER = { email: 'lea@test.com', displayName: 'Léa Martin', deletedAt: null };
    const notices = () => queue.enqueue.mock.calls.filter((c) => c[0] === 'notifications-fanout');

    it('an in-app notice and the mandatory e-mail, from the after-commit path, keyed by the subscription; never to the erased person itself', async () => {
      marked([
        { id: 'sub-page', providerRef: 'sub_1', supporterId: 'acc-lea', scope: 'profile', scopeId: ACCOUNT_ID, tier: { priceCents: 500 }, supporter: SUPPORTER },
        { id: 'sub-work', providerRef: null, supporterId: 'acc-lea', scope: 'project', scopeId: 'w-solo', tier: { priceCents: 450 }, supporter: SUPPORTER },
        { id: 'sub-mine', providerRef: 'sub_3', supporterId: ACCOUNT_ID, scope: 'profile', scopeId: 'acc-other', tier: { priceCents: 300 }, supporter: { ...SUPPORTER, displayName: 'Yuki Moreau' } },
      ]);
      prisma.work.findMany.mockResolvedValue([{ id: 'w-solo', title: 'Carnet seul' }]);
      await run();
      const page = 'Une page de soutien que vous suiviez a fermé : votre abonnement de 5 € par mois est arrêté, aucun autre prélèvement ne sera effectué.';
      const work = 'La page de soutien de « Carnet seul » a fermé : votre abonnement de 4,50 € par mois est arrêté, aucun autre prélèvement ne sera effectué.';
      expect(notices()).toEqual([
        ['notifications-fanout', 'support', { recipientId: 'acc-lea', type: 'support', refId: 'sub-page', message: page }, { idempotencyKey: 'erasure-notice-sub-page' }],
        ['notifications-fanout', 'support', { recipientId: 'acc-lea', type: 'support', refId: 'sub-work', message: work }, { idempotencyKey: 'erasure-notice-sub-work' }],
      ]);
      expect(email.send.mock.calls).toEqual([
        ['support_page_closed', 'lea@test.com', { displayName: 'Léa Martin', notice: page }, { idempotencyKey: 'erasure-notice-mail-sub-page' }],
        ['support_page_closed', 'lea@test.com', { displayName: 'Léa Martin', notice: work }, { idempotencyKey: 'erasure-notice-mail-sub-work' }],
      ]);
      // The provider cancels still go only where there is a provider subscription.
      expect(queue.enqueue.mock.calls.filter((c) => c[1] === 'subscription-cancel').map((c) => c[3].idempotencyKey)).toEqual(['erasure-cancel-sub-page', 'erasure-cancel-sub-mine']);
      expect(queue.enqueue.mock.invocationCallOrder[0]).toBeGreaterThan(prisma.$transaction.mock.invocationCallOrder[0]);
    });

    it('a retry on the tombstone sends them again under the SAME keys (a re-queue is a no-op); a deleted supporter gets none', async () => {
      marked([
        { id: 'sub-page', providerRef: null, supporterId: 'acc-lea', scope: 'profile', scopeId: ACCOUNT_ID, tier: { priceCents: 500 }, supporter: SUPPORTER },
        { id: 'sub-gone', providerRef: null, supporterId: 'acc-gone', scope: 'profile', scopeId: ACCOUNT_ID, tier: { priceCents: 500 }, supporter: { ...SUPPORTER, deletedAt: new Date() } },
      ]);
      prisma.account.findUnique.mockResolvedValue({ ...ACTIVE_ACCOUNT, displayName: ANONYMIZED_DISPLAY_NAME });
      await run();
      expect(notices().map((c) => c[3].idempotencyKey)).toEqual(['erasure-notice-sub-page']);
      expect(email.send.mock.calls.map((c) => c[3].idempotencyKey)).toEqual(['erasure-notice-mail-sub-page']);
    });
  });

  it('everything runs inside the ONE erasure transaction', async () => {
    await run();
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(callsOn('follow').length + callsOn('donation').length + callsOn('$executeRaw').length).toBe(4); // + SET LOCAL lock_timeout
  });

  it('fix round 1: a lock wait is bounded inside the transaction: SET LOCAL lock_timeout is its first statement, under the 60 s', async () => {
    await run();
    const first = prisma._txCalls[0];
    expect(first.model).toBe('$executeRaw');
    expect((first.args as { sql: string }).sql).toMatch(/^SET LOCAL lock_timeout = '\d+s'$/);
    expect(Number(/'(\d+)s'/.exec((first.args as { sql: string }).sql)![1])).toBeLessThan(60);
  });

  it('fix round 1: the CS-11 void notices are queued BEFORE the after-commit jobs, whose failure (a retry) would lose them', async () => {
    const tx = prisma._tx as unknown as Record<string, Record<string, jest.Mock>>;
    tx.contractProposal.findMany = jest.fn().mockResolvedValue([{ id: 'k1', editorId: 'ed-1', work: null }]);
    tx.contractProposal.updateMany = jest.fn().mockResolvedValue({ count: 1 });
    tx.contractEvent.create = jest.fn().mockResolvedValue({});
    prisma.payout.findMany.mockResolvedValue([{ id: 'po-final' }]);
    queue.enqueue.mockImplementation((q: string) => (q === 'payouts' ? Promise.reject(new Error('redis down')) : Promise.resolve(undefined)));
    await expect(run()).rejects.toThrow('redis down'); // the job fails: its retry finds the tombstone and re-queues the payout
    expect(queue.enqueue.mock.calls.map((c) => c[1])).toEqual(['contract-void', 'payout']);
  });

  it('the transaction\'s time limits are deliberate: it waits on row locks (MR-4), far above Prisma\'s 5 s default', async () => {
    await run();
    const opts = (prisma.$transaction.mock.calls[0] as unknown[])[1] as { timeout: number; maxWait: number } | undefined;
    expect(opts?.timeout).toBeGreaterThanOrEqual(30_000);
    expect(opts?.maxWait).toBeGreaterThanOrEqual(5_000);
  });
});
