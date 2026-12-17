/**
 * DataExportProcessor unit tests (F-14).
 * Asserts that gather assembles all expected files, no passwordHash leaks,
 * archive stored privately, DataExport updated, notification + email sent.
 */

import { DataExportProcessor } from './data-export.processor';
import JSZip from 'jszip';

// ── Helpers ───────────────────────────────────────────────────────────────────

const ACCOUNT_ID = 'acc-1';
const EXPORT_ID = 'exp-1';
const MEDIA_ID = 'media-1';

const MOCK_ACCOUNT = {
  id: ACCOUNT_ID,
  displayName: 'Yuki Moreau',
  email: 'yuki@test.com',
  role: 'utilisateur',
  verified: false,
  profileSlug: 'yuki-moreau',
  createdAt: new Date('2026-01-01'),
  emailVerifiedAt: new Date('2026-01-02'),
  passwordHash: 'should-never-appear-in-export', // must NOT be in account.json
  preferences: { theme: 'system' },
  deletedAt: null,
  birthdate: new Date('1990-01-01'), // DR-10: RGPD PII, included in the export
};

const MOCK_EXPORT = {
  id: EXPORT_ID,
  accountId: ACCOUNT_ID,
  status: 'pending',
  mediaId: null,
  requestedAt: new Date('2026-07-01T10:00:00Z'),
  readyAt: null,
  expiresAt: null,
  account: MOCK_ACCOUNT,
};

function makePrisma() {
  return {
    dataExport: {
      findUnique: jest.fn().mockResolvedValue(MOCK_EXPORT),
      update: jest.fn().mockResolvedValue({}),
    },
    profile: { findUnique: jest.fn().mockResolvedValue({ id: 'prof-1', bio: 'Hello', city: null, specialty: null }) },
    portfolioItem: { findMany: jest.fn().mockResolvedValue([]) },
    consentRecord: { findMany: jest.fn().mockResolvedValue([]) },
    notification: { findMany: jest.fn().mockResolvedValue([]) },
    media: { findMany: jest.fn().mockResolvedValue([]) },
    supportTicket: { findMany: jest.fn().mockResolvedValue([{ id: 'tkt-1', category: 'general' }]) }, // F-21
    event: { findMany: jest.fn().mockResolvedValue([{ id: 'ev-1', kind: 'visit', at: new Date('2026-08-25'), path: '/' }]) }, // F-23
    // RGPD follow-up (2026-12-14): models that landed after F-14
    comment: { findMany: jest.fn().mockResolvedValue([{ id: 'c-1', body: 'Superbe planche' }]) },
    review: { findMany: jest.fn().mockResolvedValue([]) },
    report: { findMany: jest.fn().mockResolvedValue([]) },
    follow: { findMany: jest.fn().mockResolvedValue([]) },
    releaseFollow: { findMany: jest.fn().mockResolvedValue([]) },
    shortlistEntry: { findMany: jest.fn().mockResolvedValue([]) },
    scoutedWork: { findMany: jest.fn().mockResolvedValue([{ workId: 'w-1', addedAt: '2026-12-17T10:00:00.000Z' }]) }, // Task 24
    publisherHouse: { findUnique: jest.fn().mockResolvedValue({ name: 'Maison Kaze', website: 'https://kaze.example', description: 'Seinen', logoUrl: null, pendingName: 'Éditions Kaze', pendingNameAt: new Date('2026-12-15T09:00:00.000Z') }) }, // Task 35
    contractProposal: { findMany: jest.fn().mockResolvedValue([]) },
    subscription: { findMany: jest.fn().mockResolvedValue([]) },
    donation: { findMany: jest.fn().mockResolvedValue([]) },
    payout: { findMany: jest.fn().mockResolvedValue([{ id: 'po-1', grossCents: 1500, netCents: 1356, status: 'paid' }]) },
    payoutMethod: { findUnique: jest.fn().mockResolvedValue({ ibanLast4: '0189', verified: true }) },
    payment: { findMany: jest.fn().mockResolvedValue([{ id: 'pay-1', kind: 'donation', amountCents: 500, status: 'paid', receiptNumber: 42, refundRequests: [{ reason: 'other', details: 'Doublon', status: 'pending' }] }]) },
    earning: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'e-1', amountCents: 1000, split: { version: 3, shares: [{ accountId: 'acc-2', pct: 40 }, { accountId: ACCOUNT_ID, pct: 60 }] } },
      ]),
    },
    contestEntry: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'ce-open', rank: 2, scores: { dessin: 8 }, contest: { resultsPublishedAt: null } },
        { id: 'ce-done', rank: 1, scores: { dessin: 9 }, contest: { resultsPublishedAt: new Date('2026-11-01') } },
      ]),
    },
    contestVote: { findMany: jest.fn().mockResolvedValue([{ entryId: 'ce-x', createdAt: new Date('2026-10-01'), entry: { contestId: 'k-1' } }]) },
    sanction: { findMany: jest.fn().mockResolvedValue([{ id: 's-1', type: 'warning', reason: 'Ton' }]) }, // AD-13
    appeal: { findMany: jest.fn().mockResolvedValue([{ id: 'ap-1', message: 'Erreur' }]) },
    userActionLog: { findMany: jest.fn().mockResolvedValue([{ action: 'login', ip: '203.0.113.9', userAgent: 'Firefox', createdAt: new Date('2026-12-14T10:00:00.000Z') }]) }, // AD-10
    $queryRaw: jest.fn().mockResolvedValue([{ targetType: 'comment', targetId: 'c-1', action: 'hide' }]),
    // RGPD follow-up part 2 (2026-12-14)
    conversation: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'cv-1', type: 'dm', name: null, participants: [{ account: { displayName: 'Léa Martin' } }], messages: [{ id: 'm-1', body: 'Bonjour Léa' }] },
      ]),
    },
    workCreator: { findMany: jest.fn().mockResolvedValue([{ role: 'dessinateur', work: { id: 'w-1', title: 'Ciel de cendre', chapters: [] } }]) },
    project: { findMany: jest.fn().mockResolvedValue([{ id: 'p-1', title: 'Ciel de cendre' }]) },
  };
}

function makeDeps() {
  const prisma = makePrisma();
  const media = {
    createPrivateArchive: jest.fn().mockResolvedValue({ mediaId: MEDIA_ID }),
  };
  const notifications = { create: jest.fn().mockResolvedValue({}) };
  const email = { send: jest.fn().mockResolvedValue(undefined) };
  return { prisma, media, notifications, email };
}

// ── Suite ─────────────────────────────────────────────────────────────────────

describe('DataExportProcessor', () => {
  let processor: DataExportProcessor;
  let prisma: ReturnType<typeof makePrisma>;
  let media: { createPrivateArchive: jest.Mock };
  let notifications: { create: jest.Mock };
  let email: { send: jest.Mock };

  beforeEach(() => {
    const deps = makeDeps();
    prisma = deps.prisma;
    media = deps.media;
    notifications = deps.notifications;
    email = deps.email;

    processor = new DataExportProcessor(
      prisma as never,
      media as never,
      notifications as never,
      email as never,
    );
  });

  it('has queue = "data-export"', () => {
    expect(processor.queue).toBe('data-export');
  });

  it('is idempotent: skips if export is already ready', async () => {
    prisma.dataExport.findUnique.mockResolvedValue({ ...MOCK_EXPORT, status: 'ready' });

    await processor.process({ accountId: ACCOUNT_ID, exportId: EXPORT_ID }, {} as never);

    expect(media.createPrivateArchive).not.toHaveBeenCalled();
    expect(prisma.dataExport.update).not.toHaveBeenCalled();
  });

  it('produces a zip containing all expected files (no passwordHash)', async () => {
    await processor.process({ accountId: ACCOUNT_ID, exportId: EXPORT_ID }, {} as never);

    expect(media.createPrivateArchive).toHaveBeenCalledTimes(1);
    const [ownerId, buffer, filename] = media.createPrivateArchive.mock.calls[0] as [string, Buffer, string];
    expect(ownerId).toBe(ACCOUNT_ID);
    expect(filename).toMatch(/\.zip$/);

    // Unzip and assert file presence
    const zip = await JSZip.loadAsync(buffer);
    const files = Object.keys(zip.files);

    expect(files).toContain('account.json');
    expect(files).toContain('profile.json');
    expect(files).toContain('portfolio.json');
    expect(files).toContain('consents.json');
    expect(files).toContain('notifications.json');
    expect(files).toContain('media-manifest.json');
    expect(files).toContain('support-tickets.json'); // F-21
    expect(files).toContain('events.json'); // F-23 B15
    expect(files).toContain('README.txt');

    const tickets = JSON.parse(await zip.files['support-tickets.json']!.async('string')) as unknown[];
    expect(tickets).toHaveLength(1);

    // passwordHash must never appear in account.json
    const accountJson = JSON.parse(await zip.files['account.json']!.async('string')) as Record<string, unknown>;
    expect(accountJson).not.toHaveProperty('passwordHash');
    expect(accountJson['email']).toBe('yuki@test.com');
    expect(accountJson['displayName']).toBe('Yuki Moreau');
  });

  it('DR-10: includes birthdate in account.json (RGPD art. 20 portability)', async () => {
    await processor.process({ accountId: ACCOUNT_ID, exportId: EXPORT_ID }, {} as never);

    const [, buffer] = media.createPrivateArchive.mock.calls[0] as [string, Buffer, string];
    const zip = await JSZip.loadAsync(buffer);
    const accountJson = JSON.parse(await zip.files['account.json']!.async('string')) as Record<string, unknown>;

    expect(accountJson['birthdate']).toEqual(MOCK_ACCOUNT.birthdate.toISOString());
  });

  it('sets DataExport status to ready with readyAt and expiresAt (+7d)', async () => {
    const before = Date.now();
    await processor.process({ accountId: ACCOUNT_ID, exportId: EXPORT_ID }, {} as never);
    const after = Date.now();

    const updateCall = prisma.dataExport.update.mock.calls[0]?.[0] as {
      where: { id: string };
      data: { status: string; mediaId: string; readyAt: Date; expiresAt: Date };
    };
    expect(updateCall.where.id).toBe(EXPORT_ID);
    expect(updateCall.data.status).toBe('ready');
    expect(updateCall.data.mediaId).toBe(MEDIA_ID);
    expect(updateCall.data.readyAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(updateCall.data.readyAt.getTime()).toBeLessThanOrEqual(after);

    const expectedTtlMs = 7 * 24 * 60 * 60 * 1000;
    expect(updateCall.data.expiresAt.getTime() - updateCall.data.readyAt.getTime()).toBeCloseTo(
      expectedTtlMs,
      -3, // within 1000ms
    );
  });

  it('sends a system notification to the account', async () => {
    await processor.process({ accountId: ACCOUNT_ID, exportId: EXPORT_ID }, {} as never);

    expect(notifications.create).toHaveBeenCalledWith({
      recipientId: ACCOUNT_ID,
      type: 'system',
    });
  });

  it('sends a data_export_ready email to the account', async () => {
    await processor.process({ accountId: ACCOUNT_ID, exportId: EXPORT_ID }, {} as never);

    expect(email.send).toHaveBeenCalledWith(
      'data_export_ready',
      MOCK_ACCOUNT.email,
      { displayName: MOCK_ACCOUNT.displayName },
    );
  });

  it('sets status to failed when an error is thrown', async () => {
    media.createPrivateArchive.mockRejectedValue(new Error('S3 down'));

    await expect(
      processor.process({ accountId: ACCOUNT_ID, exportId: EXPORT_ID }, {} as never),
    ).rejects.toThrow('S3 down');

    expect(prisma.dataExport.update).toHaveBeenCalledWith({
      where: { id: EXPORT_ID },
      data: { status: 'failed' },
    });
  });

  // ── F-23 B15 · audience events are personal data once accountId is set ──────

  it('B15 · exports only the caller\'s own Event rows', async () => {
    await processor.process({ accountId: ACCOUNT_ID, exportId: EXPORT_ID }, {} as never);

    expect(prisma.event.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { accountId: ACCOUNT_ID } }),
    );
  });

  it('B15 · events.json lands in the archive and the README lists it', async () => {
    await processor.process({ accountId: ACCOUNT_ID, exportId: EXPORT_ID }, {} as never);

    const [, buffer] = media.createPrivateArchive.mock.calls[0] as [string, Buffer, string];
    const zip = await JSZip.loadAsync(buffer);

    const events = JSON.parse(await zip.files['events.json']!.async('string')) as unknown[];
    expect(events).toHaveLength(1);

    const readme = await zip.files['README.txt']!.async('string');
    expect(readme).toContain('events.json');
  });

  // ── RGPD follow-up (2026-12-14): the data that landed after F-14 ────────────
  // rgpd.integration.spec.ts proves the queries on Postgres; this pins the shaping when the DB is absent.

  const archived = async () => {
    await processor.process({ accountId: ACCOUNT_ID, exportId: EXPORT_ID }, {} as never);
    const [, buffer] = media.createPrivateArchive.mock.calls[0] as [string, Buffer, string];
    return JSZip.loadAsync(buffer);
  };
  const json = async (zip: JSZip, file: string) => JSON.parse(await zip.files[file]!.async('string')) as Record<string, unknown>[];

  it('every new file lands in the archive and the README lists it', async () => {
    const zip = await archived();
    const readme = await zip.files['README.txt']!.async('string');
    for (const f of ['comments.json', 'reviews.json', 'reports.json', 'follows.json', 'release-follows.json', 'shortlist.json', 'reperees.json', 'contracts.json', 'subscriptions.json', 'donations.json', 'earnings.json', 'contest-entries.json', 'contest-votes.json', 'moderation.json', 'sanctions.json', 'appeals.json', 'action-log.json']) {
      expect(zip.files[f]).toBeDefined();
      expect(readme).toContain(f);
    }
    expect(await json(zip, 'comments.json')).toEqual([{ id: 'c-1', body: 'Superbe planche' }]);
  });

  it('AD-10: its own action log (what it did, with the ip and browser of its sessions), newest first', async () => {
    const zip = await archived();
    expect(await json(zip, 'action-log.json')).toEqual([{ action: 'login', ip: '203.0.113.9', userAgent: 'Firefox', createdAt: '2026-12-14T10:00:00.000Z' }]);
    expect(prisma.userActionLog.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { actorId: ACCOUNT_ID }, orderBy: { createdAt: 'desc' } }));
  });

  it('AD-13: own sanctions and appeals only, with the appeal text, and never a staff id', async () => {
    const zip = await archived();
    expect(await json(zip, 'sanctions.json')).toEqual([{ id: 's-1', type: 'warning', reason: 'Ton' }]);
    expect(await json(zip, 'appeals.json')).toEqual([{ id: 'ap-1', message: 'Erreur' }]);
    const sel = (prisma.sanction.findMany.mock.calls[0][0] as { where: unknown; select: Record<string, boolean> });
    expect(sel.where).toEqual({ userId: ACCOUNT_ID });
    expect(Object.keys(sel.select)).not.toEqual(expect.arrayContaining(['actorId']));
    expect(sel.select).not.toHaveProperty('liftedById');
    expect(prisma.appeal.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: ACCOUNT_ID } }));
    expect((prisma.appeal.findMany.mock.calls[0][0] as { select: Record<string, boolean> }).select).not.toHaveProperty('decidedById');
  });

  it('own rows only: authored, filed, followed, made; the shortlist as editor, never as talent', async () => {
    await archived();
    expect(prisma.comment.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { authorId: ACCOUNT_ID } }));
    expect(prisma.report.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { reporterId: ACCOUNT_ID } }));
    expect(prisma.follow.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { followerId: ACCOUNT_ID } }));
    expect(prisma.shortlistEntry.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { editorId: ACCOUNT_ID } }));
    expect(prisma.scoutedWork.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { editorId: ACCOUNT_ID } }));
    expect(prisma.contractProposal.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { OR: [{ editorId: ACCOUNT_ID }, { talentId: ACCOUNT_ID }] } }));
  });

  it('Task 35: its publisher house, with a name change still waiting, listed in the README', async () => {
    const zip = await archived();
    expect(await json(zip, 'publisher-house.json')).toEqual([
      { name: 'Maison Kaze', website: 'https://kaze.example', description: 'Seinen', logoUrl: null, pendingName: 'Éditions Kaze', pendingNameAt: '2026-12-15T09:00:00.000Z' },
    ]);
    expect(prisma.publisherHouse.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { accountId: ACCOUNT_ID } }));
    expect(await zip.files['README.txt']!.async('string')).toContain('publisher-house.json');
  });

  it('Task 35: no house, an empty file', async () => {
    prisma.publisherHouse.findUnique.mockResolvedValue(null);
    expect(await json(await archived(), 'publisher-house.json')).toEqual([]);
  });

  it('earnings: its own share of the recorded split version, never the other members\' shares', async () => {
    const zip = await archived();
    expect(await json(zip, 'earnings.json')).toEqual([{ id: 'e-1', amountCents: 1000, splitVersion: 3, sharePct: 60 }]);
  });

  it('MR-6: its payouts (amounts, status, dates) and its payout method as it is shown (last 4 digits), no provider reference', async () => {
    const zip = await archived();
    expect(await json(zip, 'payouts.json')).toEqual([{ id: 'po-1', grossCents: 1500, netCents: 1356, status: 'paid' }]);
    expect(await json(zip, 'payout-method.json')).toEqual([{ ibanMasked: '····0189', verified: true }]);
    const sel = (prisma.payout.findMany.mock.calls[0][0] as { where: unknown; select: Record<string, boolean> });
    expect(sel.where).toEqual({ creatorId: ACCOUNT_ID });
    expect(sel.select).not.toHaveProperty('destinationRef');
    expect(sel.select).not.toHaveProperty('providerRef');
    expect((await zip.files['README.txt']!.async('string'))).toContain('payouts.json');
  });

  it('MR-7: its payments with their receipt number and its refund requests, no provider reference nor staff id', async () => {
    const zip = await archived();
    expect(await json(zip, 'payments.json')).toEqual([
      { id: 'pay-1', kind: 'donation', amountCents: 500, status: 'paid', receiptNumber: 'EP-000042', refundRequests: [{ reason: 'other', details: 'Doublon', status: 'pending' }] },
    ]);
    const sel = prisma.payment.findMany.mock.calls[0][0] as { where: unknown; select: Record<string, unknown> };
    expect(sel.where).toEqual({ payerId: ACCOUNT_ID });
    for (const k of ['providerRef', 'paymentIntentRef', 'earningId']) expect(sel.select).not.toHaveProperty(k);
    expect(JSON.stringify(sel.select)).not.toContain('decidedById');
    expect((await zip.files['README.txt']!.async('string'))).toContain('payments.json');
  });

  it('contest entries: rank and scores only once results are published; votes carry their contest', async () => {
    const zip = await archived();
    const entries = await json(zip, 'contest-entries.json');
    expect(entries.find((e) => e['id'] === 'ce-open')).toEqual({ id: 'ce-open', rank: null, scores: null });
    expect(entries.find((e) => e['id'] === 'ce-done')).toEqual({ id: 'ce-done', rank: 1, scores: { dessin: 9 } });
    expect(await json(zip, 'contest-votes.json')).toEqual([{ entryId: 'ce-x', contestId: 'k-1', createdAt: '2026-10-01T00:00:00.000Z' }]);
  });

  // ── RGPD follow-up part 2 (2026-12-14) ─────────────────────────────────────

  it('messages, works and projects land in the archive and the README lists them', async () => {
    const zip = await archived();
    const readme = await zip.files['README.txt']!.async('string');
    for (const f of ['messages.json', 'works.json', 'projects.json']) {
      expect(zip.files[f]).toBeDefined();
      expect(readme).toContain(f);
    }
  });

  it('MC-9 messages: its own messages per conversation, the other participants reduced to display names', async () => {
    const zip = await archived();
    const args = prisma.conversation.findMany.mock.calls[0][0];
    expect(args.where).toEqual({ OR: [{ participants: { some: { accountId: ACCOUNT_ID } } }, { messages: { some: { senderId: ACCOUNT_ID } } }] });
    expect(args.select.messages.where).toEqual({ senderId: ACCOUNT_ID }); // others' messages are theirs
    expect(args.select.participants.where).toEqual({ accountId: { not: ACCOUNT_ID }, conversation: { type: { not: 'salon' } } });
    expect(args.select.participants.select).toEqual({ account: { select: { displayName: true } } });
    expect(await json(zip, 'messages.json')).toEqual([
      { id: 'cv-1', type: 'dm', name: null, participants: ['Léa Martin'], messages: [{ id: 'm-1', body: 'Bonjour Léa' }] },
    ]);
  });

  it('MC-10 × AD-5: its own removed messages keep the original body, flagged with when the editorial staff removed them', async () => {
    prisma.conversation.findMany.mockResolvedValue([
      {
        id: 'cv-1', type: 'dm', name: null, participants: [{ account: { displayName: 'Léa Martin' } }],
        messages: [{ id: 'm-1', body: 'Bonjour Léa', removedAt: null }, { id: 'm-2', body: 'Texte retiré', removedAt: new Date('2026-12-15T09:00:00.000Z') }],
      },
    ]);
    const zip = await archived();
    expect(prisma.conversation.findMany.mock.calls.at(-1)[0].select.messages.select).toMatchObject({ body: true, removedAt: true });
    expect((await json(zip, 'messages.json'))[0].messages).toEqual([
      { id: 'm-1', body: 'Bonjour Léa' },
      { id: 'm-2', body: 'Texte retiré', removedAt: '2026-12-15T09:00:00.000Z', moderation: 'retiré par la modération le 15 décembre 2026' },
    ]);
  });

  it('works it is credited on (with their chapters) and the projects it owns', async () => {
    const zip = await archived();
    expect(prisma.workCreator.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { accountId: ACCOUNT_ID } }));
    expect(prisma.project.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { ownerId: ACCOUNT_ID } }));
    expect(await json(zip, 'works.json')).toEqual([{ role: 'dessinateur', work: { id: 'w-1', title: 'Ciel de cendre', chapters: [] } }]);
    expect(await json(zip, 'projects.json')).toEqual([{ id: 'p-1', title: 'Ciel de cendre' }]);
  });

  it('works.json, retired credit: only the chapters published or created while it was a member', async () => {
    const retiredAt = new Date('2026-10-01');
    prisma.workCreator.findMany.mockResolvedValue([
      {
        role: 'dessinateur', retiredAt,
        work: {
          id: 'w-2', title: 'Lames de Brume',
          chapters: [
            { id: 'ch-1', status: 'published', createdAt: new Date('2026-09-01') },
            { id: 'ch-2', status: 'draft', createdAt: new Date('2026-09-15') },
            { id: 'ch-3', status: 'published', createdAt: new Date('2026-11-01') },
            { id: 'ch-4', status: 'draft', createdAt: new Date('2026-11-02') }, // the others' work in progress since it left
          ],
        },
      },
      { role: 'scenariste', retiredAt: null, work: { id: 'w-3', title: 'Ciel', chapters: [{ id: 'ch-9', status: 'draft', createdAt: new Date('2026-12-01') }] } },
    ]);
    const zip = await archived();
    const works = (await json(zip, 'works.json')) as unknown as { work: { chapters: { id: string }[] } }[];
    expect(works[0]!.work.chapters.map((c) => c.id)).toEqual(['ch-1', 'ch-2', 'ch-3']);
    expect(works[1]!.work.chapters.map((c) => c.id)).toEqual(['ch-9']);
  });
});
