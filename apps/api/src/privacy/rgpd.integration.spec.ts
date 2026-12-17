/**
 * F-14 follow-up (2026-12-14) against a REAL Postgres: the export and the erasure cover the personal data
 * that landed after F-14 (comments, reviews, reports, follows, release follows, shortlist, contracts,
 * subscriptions / donations / earnings, contest entries / votes, moderation). A mocked Prisma cannot
 * prove a decision held on the real schema (a cascade that took someone else's reply, a JSON filter
 * that matched nothing, a raw UPDATE that missed a row), so every decision is asserted on the rows.
 *
 * Part 2 (Task 11) adds: personal-only media deletion (co-creators keep their pages, assets, covers and
 * illustrations), AD-6 sanctions, MC-9 messages, owned works / projects, personal relations, the AD-3
 * request of an erased editor, and the « Commentaire supprimé » placeholder that keeps others' replies.
 *
 * Skips when the database is unreachable or is not this project's. The E&P database is on :5436; :5433 is
 * ANOTHER project's Postgres, so a 5433 URL is rewritten and the F-14 migration must be applied there.
 */
import { randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import { PrismaClient } from '@prisma/client';
import { ANONYMIZED_DISPLAY_NAME } from '@encre-et-plume/shared';
import { DataExportProcessor } from '../queue/processors/data-export.processor';
import { AccountErasureProcessor } from '../queue/processors/account-erasure.processor';
import { MediaService } from '../media/media.service';
import { CommentsService } from '../comments/comments.service';
import { ProjectDeletionService } from '../projects/project-deletion.service';
import { MembersService } from '../projects/members.service';
import { ContestsService } from '../contests/contests.service';
import { NotificationsFanoutProcessor } from '../queue/processors/notifications-fanout.processor';
import { dbUnreachable } from '../prisma/db-gate';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

const prisma = new PrismaClient();
let dbAvailable = false;
const tag = randomUUID().slice(0, 8);
const NAME = `Yuki Moreau ${tag}`; // the erased person
const OTHER = `Léa Martin ${tag}`;

// Everything the fixture creates, for the assertions and the cleanup.
const ids: Record<string, string> = {};
let myLog: string[] = []; // AD-10: my action log rows (the erasure nulls their actor)
let zip: JSZip;

const archive = { createPrivateArchive: jest.fn().mockResolvedValue({ mediaId: null }) };
const queue = { enqueue: jest.fn().mockResolvedValue(undefined) };
const provider = { cancelSubscription: jest.fn().mockResolvedValue(undefined), expireCheckout: jest.fn().mockResolvedValue(undefined) };
// The real MediaService decides which rows go; only the S3 calls are faked (and recorded).
const s3 = { deleteObject: jest.fn().mockResolvedValue(undefined), presignGet: jest.fn(async (key: string) => `https://signed/${key}`) };
let media: MediaService;
let deletion: ProjectDeletionService;
/** The erasure processor with the real media + CS-16 services, the given queue and the faked provider. */
const email = { send: jest.fn().mockResolvedValue(undefined) };
const eraserWith = (q: { enqueue: jest.Mock }) => new AccountErasureProcessor(prisma as never, media, deletion, q as never, provider as never, email as never);

beforeAll(async () => {
  try {
    // Never write fixtures into a database that is not Encre & Plume's: it must carry the F-14 migration.
    const [mine] = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "_prisma_migrations" WHERE migration_name = '20260702200947_f14_rgpd_privacy'`;
    dbAvailable = (mine?.n ?? 0) > 0;
  } catch {
    dbAvailable = false;
  }
  if (!dbAvailable) {
    dbUnreachable('rgpd.integration');
    return;
  }
  const account = (name: string, slug: string) =>
    prisma.account.create({ data: { displayName: name, email: `rgpd-${slug}-${tag}@example.test`, passwordHash: 'x', profileSlug: `rgpd-${slug}-${tag}`, birthdate: new Date('1990-05-01') } });
  const [me, other, staff] = await Promise.all([account(NAME, 'me'), account(OTHER, 'other'), account(`Staff ${tag}`, 'staff')]);
  Object.assign(ids, { me: me.id, other: other.id, staff: staff.id });

  // Works: W belongs to the other person, W2 is co-credited (me + other).
  const work = await prisma.work.create({ data: { slug: `rgpd-w-${tag}`, title: 'Lames de Brume', genre: 'Seinen', publishedAt: new Date() } });
  const work2 = await prisma.work.create({ data: { slug: `rgpd-w2-${tag}`, title: 'Ciel de cendre', genre: 'Shōnen', publishedAt: new Date() } });
  await prisma.workCreator.createMany({
    data: [
      { workId: work.id, accountId: other.id, role: 'scenariste' },
      { workId: work2.id, accountId: me.id, role: 'dessinateur', sharePct: 40, groupRole: 'coleader', permissions: ['ecriture'] },
      { workId: work2.id, accountId: other.id, role: 'scenariste', order: 1, sharePct: 60, groupRole: 'leader' },
    ],
  });
  const illus = await prisma.illustration.create({ data: { title: 'Brume', artistId: me.id, artistName: NAME, category: 'personnages', publishedAt: new Date() } });
  const call = await prisma.projectCall.create({ data: { title: '« Ciel de cendre »', authorId: me.id, authorName: NAME } });
  Object.assign(ids, { work: work.id, work2: work2.id, illus: illus.id, call: call.id });

  // PUB-2: my top-level comment, the other person's reply under it, my heart on that reply.
  const myComment = await prisma.comment.create({ data: { targetType: 'work', targetId: work.id, authorId: me.id, body: 'Je suis Yuki, 06 12 34 56 78' } });
  const reply = await prisma.comment.create({ data: { targetType: 'work', targetId: work.id, authorId: other.id, body: 'Merci !', parentId: myComment.id, moderatedById: me.id } });
  await prisma.commentHeart.create({ data: { commentId: reply.id, accountId: me.id } });
  // PUB-3: my review.
  const review = await prisma.review.create({ data: { workId: work.id, authorId: me.id, authorName: NAME, storyRating: 4, artRating: 5, text: 'Superbe, signé Yuki' } });
  Object.assign(ids, { myComment: myComment.id, reply: reply.id, review: review.id });

  // PUB-6 / AD-2: a report I filed; reports others filed about my profile, comment and co-credited work.
  const filed = await prisma.report.create({ data: { targetType: 'profile', targetId: other.id, reporterId: me.id, reason: 'usurpation', details: 'Je suis Yuki Moreau, ce profil me copie' } });
  const aboutProfile = await prisma.report.create({ data: { targetType: 'profile', targetId: me.id, reporterId: other.id, reason: 'spam', targetTitle: NAME, targetPath: `/rgpd-me-${tag}`, resolvedById: me.id } });
  const aboutComment = await prisma.report.create({ data: { targetType: 'comment', targetId: myComment.id, reporterId: other.id, reason: 'spam', targetTitle: 'Je suis Yuki, 06 12…', targetPath: `/oeuvre/rgpd-w-${tag}`, targetOwnerName: NAME } });
  const aboutWork = await prisma.report.create({ data: { targetType: 'work', targetId: work2.id, reporterId: other.id, reason: 'autre', targetTitle: 'Ciel de cendre', targetPath: `/oeuvre/rgpd-w2-${tag}`, targetOwnerName: `${NAME}, ${OTHER}` } });
  const unrelated = await prisma.report.create({ data: { targetType: 'work', targetId: work.id, reporterId: staff.id, reason: 'autre', targetTitle: 'Lames de Brume', targetOwnerName: OTHER } });
  await prisma.reportAction.create({ data: { reportId: aboutProfile.id, actorId: me.id, action: 'resolve' } });
  Object.assign(ids, { filed: filed.id, aboutProfile: aboutProfile.id, aboutComment: aboutComment.id, aboutWork: aboutWork.id, unrelated: unrelated.id });

  // AD-5: staff moderated my comment (export: a decision about my content); I moderated someone else's.
  const modAboutMe = await prisma.moderationAction.create({ data: { targetType: 'comment', targetId: myComment.id, action: 'hide', actorId: staff.id, actorWasStaff: true } });
  const modByMe = await prisma.moderationAction.create({ data: { targetType: 'comment', targetId: reply.id, action: 'hide', actorId: me.id, actorWasStaff: true } });
  const roleAudit = await prisma.roleChangeAudit.create({ data: { userId: other.id, oldRole: 'utilisateur', newRole: 'maintainer', changedBy: me.id } });
  const verif = await prisma.editorVerificationRequest.create({ data: { accountId: other.id, houseName: 'Maison Kaze', status: 'approved', decidedById: me.id, decidedAt: new Date() } });
  Object.assign(ids, { modAboutMe: modAboutMe.id, modByMe: modByMe.id, roleAudit: roleAudit.id, verif: verif.id });

  // PUB-4 both directions, DR-15, PE-3 both directions.
  await prisma.follow.createMany({ data: [{ followerId: me.id, creatorId: other.id }, { followerId: other.id, creatorId: me.id }] });
  await prisma.releaseFollow.create({ data: { accountId: me.id, workId: work.id } });
  await prisma.shortlistEntry.createMany({ data: [{ editorId: me.id, talentId: other.id }, { editorId: other.id, talentId: me.id }] });

  // PUB-7: K1 still running (my entry + a vote on it; my vote on the other entry), K2 results published.
  const contest = (title: string, resultsPublishedAt: Date | null) =>
    prisma.contest.create({ data: { category: 'CONCOURS', title, subtitle: 'Doté par un éditeur', ctaLabel: 'Participer', href: '/concours', publishedAt: new Date(), resultsPublishedAt } });
  const [k1, k2] = await Promise.all([contest(`Prix ${tag}`, null), contest(`Prix clos ${tag}`, new Date())]);
  const myEntryOpen = await prisma.contestEntry.create({ data: { contestId: k1.id, participantId: me.id, workId: work2.id } });
  const otherEntry = await prisma.contestEntry.create({ data: { contestId: k1.id, participantId: other.id, workId: work.id } });
  const myEntryClosed = await prisma.contestEntry.create({ data: { contestId: k2.id, participantId: me.id, illustrationId: illus.id, rank: 1, scores: { dessin: 9 } } });
  await prisma.contestVote.createMany({ data: [{ entryId: myEntryOpen.id, voterId: other.id }, { entryId: otherEntry.id, voterId: me.id }] });
  Object.assign(ids, { k1: k1.id, k2: k2.id, myEntryOpen: myEntryOpen.id, otherEntry: otherEntry.id, myEntryClosed: myEntryClosed.id });

  // MR-1 / MR-3: my subscription + donation to the other person; an earning I received (my profile scope).
  const tier = await prisma.supportTier.create({ data: { scope: 'profile', scopeId: other.id, name: 'Mécène', priceCents: 500 } });
  const periodEnd = new Date(Date.now() + 20 * 86_400_000);
  const sub = await prisma.subscription.create({ data: { supporterId: me.id, scope: 'profile', scopeId: other.id, tierId: tier.id, status: 'active', startedAt: new Date(), currentPeriodEnd: periodEnd, providerRef: `sub_rgpd_${tag}` } });
  const donation = await prisma.donation.create({ data: { donorId: me.id, scope: 'profile', scopeId: other.id, amountCents: 500, message: 'Bravo Léa, signé Yuki', status: 'paid', paidAt: new Date() } });
  const split = await prisma.revenueSplit.create({ data: { scope: 'profile', scopeId: me.id, version: 1, shares: [{ accountId: me.id, pct: 100 }] } });
  const splitOther = await prisma.revenueSplit.create({ data: { scope: 'profile', scopeId: other.id, version: 1, shares: [{ accountId: other.id, pct: 100 }] } });
  const earning = await prisma.earning.create({ data: { kind: 'donation', scope: 'profile', scopeId: me.id, amountCents: 1000, earnedAt: new Date(), providerRef: `rgpd_in_${tag}`, splitId: split.id } });
  const otherEarning = await prisma.earning.create({ data: { kind: 'donation', scope: 'profile', scopeId: other.id, amountCents: 500, earnedAt: new Date(), providerRef: `rgpd_don_${tag}`, splitId: splitOther.id, donationId: donation.id } });
  Object.assign(ids, { tier: tier.id, sub: sub.id, donation: donation.id, split: split.id, splitOther: splitOther.id, earning: earning.id, otherEarning: otherEarning.id });

  // MR-4 seam: what others pay to MY page, to a work I am the last live member of (W3: the staff account
  // left it), and to W2 (the other person is still a live member there: it keeps earning); my open checkouts.
  const work3 = await prisma.work.create({ data: { slug: `rgpd-w3-${tag}`, title: 'Carnet seul', genre: 'Seinen', publishedAt: new Date() } });
  await prisma.workCreator.createMany({
    data: [
      { workId: work3.id, accountId: me.id, role: 'dessinateur', sharePct: 100 },
      { workId: work3.id, accountId: staff.id, role: 'scenariste', order: 1, retiredAt: new Date() },
    ],
  });
  const [tierPage, tierW3, tierW2] = await Promise.all([
    prisma.supportTier.create({ data: { scope: 'profile', scopeId: me.id, name: 'Soutien', priceCents: 300 } }),
    prisma.supportTier.create({ data: { scope: 'project', scopeId: work3.id, name: 'Lecture', priceCents: 600 } }),
    prisma.supportTier.create({ data: { scope: 'project', scopeId: work2.id, name: 'Lecture', priceCents: 400 } }),
  ]);
  const othersSub = (scope: string, scopeId: string, tierId: string, ref: string) =>
    prisma.subscription.create({ data: { supporterId: other.id, scope, scopeId, tierId, status: 'active', startedAt: new Date(), currentPeriodEnd: periodEnd, providerRef: `${ref}_${tag}` } });
  const [subPage, subW3, subW2] = await Promise.all([
    othersSub('profile', me.id, tierPage.id, 'sub_rgpd_page'),
    othersSub('project', work3.id, tierW3.id, 'sub_rgpd_w3'),
    othersSub('project', work2.id, tierW2.id, 'sub_rgpd_w2'),
  ]);
  // F-14 × CS-10: W2 earned under version 1 (me 40 / other 60) before the erasure.
  // (Shares in account id order, as the ledger writes them: an unordered copy would read as a change.)
  const w2Shares = [{ accountId: me.id, pct: 40 }, { accountId: other.id, pct: 60 }].sort((a, b) => (a.accountId < b.accountId ? -1 : 1));
  const w2Split = await prisma.revenueSplit.create({ data: { scope: 'project', scopeId: work2.id, version: 1, shares: w2Shares, createdAt: new Date(Date.now() - 86_400_000) } });
  const w2Earning = await prisma.earning.create({ data: { kind: 'subscription', scope: 'project', scopeId: work2.id, amountCents: 400, earnedAt: new Date(Date.now() - 3_600_000), providerRef: `rgpd_w2_${tag}`, splitId: w2Split.id, subscriptionId: subW2.id, tierId: tierW2.id, reason: 'first' } });
  Object.assign(ids, { w2Split: w2Split.id, w2Earning: w2Earning.id });
  // MR-6: my verified payout method (money is owed to me: my page's 10 €, 40 % of W2's 4 €, P5's 3 €).
  await prisma.payoutMethod.create({ data: { accountId: me.id, ibanLast4: '0189', providerRef: `acct_rgpd_${tag}`, verified: true } });
  const myOpenSub = await prisma.subscription.create({ data: { supporterId: me.id, scope: 'profile', scopeId: other.id, tierId: tier.id, status: 'pending', checkoutRef: `cs_rgpd_sub_${tag}` } });
  const myOpenDon = await prisma.donation.create({ data: { donorId: me.id, scope: 'profile', scopeId: other.id, amountCents: 300, status: 'pending', checkoutRef: `cs_rgpd_don_${tag}` } });
  Object.assign(ids, {
    work3: work3.id, tierPage: tierPage.id, tierW3: tierW3.id, tierW2: tierW2.id,
    subPage: subPage.id, subW3: subW3.id, subW2: subW2.id, myOpenSub: myOpenSub.id, myOpenDon: myOpenDon.id,
  });

  // PE-4: the other person (editor) proposed a contract to me.
  const contract = await prisma.contractProposal.create({ data: { editorId: other.id, talentId: me.id, houseName: 'Maison Kaze', scope: 'Ciel de cendre, tome 1', contractType: 'edition', amountCents: 300000, royaltyBps: 850, message: 'Ravis de vous lire', status: 'proposed' } });
  await prisma.contractEvent.create({ data: { contractId: contract.id, status: 'proposed', actorId: other.id } });
  Object.assign(ids, { contract: contract.id });

  // Notification text baking my name (MR-3), F-18 credentials, and the export request.
  const notif = await prisma.notification.create({ data: { recipientId: other.id, type: 'donation', sourceUserId: me.id, message: `${NAME} vous a fait un don de 5 €` } });
  await prisma.twoFactorCredential.create({ data: { accountId: me.id, secretEncrypted: 'iv:tag:ct' } });
  await prisma.emailChangeToken.create({ data: { accountId: me.id, newEmail: `nouveau-${tag}@example.test`, tokenHash: `rgpd-${tag}`, expiresAt: new Date(Date.now() + 86_400_000) } });
  const exp = await prisma.dataExport.create({ data: { accountId: me.id } });
  Object.assign(ids, { notif: notif.id, exp: exp.id });

  // ── Part 2 ──
  // F-10: my media of every kind. Personal kinds go; work / project kinds stay (co-creators, publications).
  const kinds = ['avatar', 'portfolio', 'attachment', 'application_sample', 'chapter_page', 'asset', 'cover', 'illustration', 'contest', 'call_sample'] as const;
  for (const kind of kinds) {
    const m = await prisma.media.create({ data: { ownerId: me.id, kind, bucketKey: `${kind}/${me.id}/${tag}.webp`, contentType: 'image/webp', size: 10, status: 'ready' } });
    ids[`media_${kind}`] = m.id;
  }

  // AD-6: staff banned me then lifted it; I (as staff) banned the other person and lifted it.
  const banOnMe = await prisma.sanction.create({ data: { userId: me.id, reason: 'Spam répété', sourceContext: 'profil', actorId: staff.id, liftedById: staff.id, liftedAt: new Date(), liftReason: 'Erreur' } });
  const banByMe = await prisma.sanction.create({ data: { userId: other.id, reason: 'Harcèlement', actorId: me.id, liftedById: me.id, liftedAt: new Date(), liftReason: 'Recours accepté' } });
  Object.assign(ids, { banOnMe: banOnMe.id, banByMe: banByMe.id });

  // MC-9: a DM with the other person (one message each, a like each way) and the public salon.
  const dm = await prisma.conversation.create({ data: { type: 'dm', participants: { create: [{ accountId: me.id }, { accountId: other.id }] } } });
  const salon = await prisma.conversation.create({ data: { type: 'salon', name: `Salon ${tag}`, participants: { create: [{ accountId: me.id }, { accountId: other.id }] } } });
  const myMsg = await prisma.message.create({ data: { conversationId: dm.id, senderId: me.id, body: 'Bonjour Léa, ici Yuki' } });
  const otherMsg = await prisma.message.create({ data: { conversationId: dm.id, senderId: other.id, body: 'Salut !' } });
  await prisma.message.create({ data: { conversationId: salon.id, senderId: other.id, body: 'Bienvenue au salon' } });
  await prisma.messageLike.createMany({ data: [{ messageId: myMsg.id, accountId: other.id }, { messageId: otherMsg.id, accountId: me.id }] });
  Object.assign(ids, { dm: dm.id, salon: salon.id, myMsg: myMsg.id, otherMsg: otherMsg.id });

  // CS-*: the project I own (on the co-credited work W2), a chapter of W read by me.
  const project = await prisma.project.create({ data: { ownerId: me.id, title: 'Ciel de cendre', workId: work2.id, slug: `rgpd-p-${tag}` } });
  const chapter = await prisma.chapter.create({ data: { workId: work.id, number: 1, title: 'Brume' } });
  Object.assign(ids, { project: project.id, chapter: chapter.id });

  // Personal relations (deleted) and the counters others see (kept).
  await prisma.readingProgress.create({ data: { accountId: me.id, chapterId: chapter.id, workId: work.id, page: 3 } });
  await prisma.watchlistItem.create({ data: { accountId: me.id, workId: work.id } });
  await prisma.userBlock.createMany({ data: [{ blockerId: me.id, blockedId: staff.id, kind: 'mute' }, { blockerId: other.id, blockedId: me.id, kind: 'block' }] });
  await prisma.connection.create({ data: { requesterId: me.id, addresseeId: other.id, status: 'accepted' } });
  await prisma.favorite.create({ data: { accountId: me.id, workId: work.id } });
  await prisma.reaction.create({ data: { accountId: me.id, targetType: 'chapter', targetId: chapter.id, kind: 'like' } });

  // ── Fix round 1 ──
  // Attachments my messages reference follow the messages (a DM and a project chat): kept and readable.
  const att = (k: string) => prisma.media.create({ data: { ownerId: me.id, kind: 'attachment', bucketKey: `attachment/${me.id}/${tag}-${k}.pdf`, contentType: 'application/pdf', size: 10, status: 'ready', visibility: 'private' } });
  const [dmAtt, chatAtt] = await Promise.all([att('dm'), att('chat')]);
  await prisma.message.update({ where: { id: myMsg.id }, data: { attachmentIds: [dmAtt.id], attachments: [{ mediaId: dmAtt.id, name: 'storyboard.pdf', kind: 'document' }] } });
  const chat = await prisma.conversation.create({ data: { type: 'group', name: 'Ciel de cendre', projectId: project.id, participants: { create: [{ accountId: me.id }, { accountId: other.id }] } } });
  await prisma.message.create({ data: { conversationId: chat.id, senderId: me.id, body: 'Le découpage', attachmentIds: [chatAtt.id], attachments: [{ mediaId: chatAtt.id, name: 'decoupage.pdf', kind: 'document' }] } });
  Object.assign(ids, { dmAtt: dmAtt.id, chatAtt: chatAtt.id, chat: chat.id });

  // F-14 sole-owned projects: P3 unpublished (deleted with its private file), P4 with a published chapter,
  // P5 that earned money (both stay). The co-credited project on W2 stays too (CS-10).
  const soleWork = async (k: string) => {
    const w = await prisma.work.create({ data: { slug: `rgpd-${k}-${tag}`, title: `Solo ${k}`, genre: 'Seinen' } });
    await prisma.workCreator.create({ data: { workId: w.id, accountId: me.id, role: 'scenariste', groupRole: 'leader' } });
    const pr = await prisma.project.create({ data: { ownerId: me.id, title: `Solo ${k}`, workId: w.id, slug: `rgpd-${k}-${tag}` } });
    return { w, pr };
  };
  const [p3, p4, p5] = [await soleWork('p3'), await soleWork('p4'), await soleWork('p5')];
  // P3's chat, where I am alone: it goes with the project, and its attachment with it.
  const p3Att = await att('p3chat');
  const p3Chat = await prisma.conversation.create({ data: { type: 'group', name: 'Solo p3', projectId: p3.pr.id, participants: { create: [{ accountId: me.id }] } } });
  await prisma.message.create({ data: { conversationId: p3Chat.id, senderId: me.id, body: 'Notes', attachmentIds: [p3Att.id], attachments: [{ mediaId: p3Att.id, name: 'notes.pdf', kind: 'document' }] } });
  Object.assign(ids, { p3Att: p3Att.id, p3Chat: p3Chat.id });
  const p3File = await prisma.media.create({ data: { ownerId: me.id, kind: 'asset', bucketKey: `asset/${me.id}/${tag}-p3.png`, contentType: 'image/png', size: 10, status: 'ready', visibility: 'private' } });
  await prisma.asset.create({ data: { projectId: p3.pr.id, type: 'dessin', filename: 'planche-01.png', size: 10, mediaId: p3File.id, versions: { create: [{ version: 1, mediaId: p3File.id, size: 10, authorId: me.id }] } } });
  // P3's Work was never published: a draft chapter whose planche still shows the private file (a past publish kept it).
  const p3Chapter = await prisma.chapter.create({ data: { workId: p3.w.id, number: 1, status: 'draft' } });
  await prisma.planche.create({ data: { workId: p3.w.id, chapterId: p3Chapter.id, image: p3File.bucketKey } });
  // Its own cover (goes) and a cover file reused by a kept Work (survives): a draft Work never takes a shared file with it.
  const cover = (k: string) => prisma.media.create({ data: { ownerId: me.id, kind: 'asset', bucketKey: `asset/${me.id}/${tag}-${k}.png`, contentType: 'image/png', size: 10, status: 'ready', visibility: 'public' } });
  const [ownCover, sharedCover] = await Promise.all([cover('own-cover'), cover('shared-cover')]);
  await prisma.work.update({ where: { id: p3.w.id }, data: { coverImage: ownCover.bucketKey } });
  await prisma.chapter.update({ where: { id: p3Chapter.id }, data: { coverImage: sharedCover.bucketKey } });
  await prisma.work.update({ where: { id: p4.w.id }, data: { coverImage: sharedCover.bucketKey } });
  // P6: never published but referenced elsewhere (a favorite): the Work and its credit stay, the drafts go.
  const p6 = await soleWork('p6');
  const p6Chapter = await prisma.chapter.create({ data: { workId: p6.w.id, number: 1, status: 'draft' } });
  await prisma.favorite.create({ data: { accountId: other.id, workId: p6.w.id } });
  Object.assign(ids, { p3Chapter: p3Chapter.id, ownCover: ownCover.id, sharedCover: sharedCover.id, w6: p6.w.id, p6: p6.pr.id, p6Chapter: p6Chapter.id });
  const p4Chapter = await prisma.chapter.create({ data: { workId: p4.w.id, number: 1, status: 'published' } });
  const p5Split = await prisma.revenueSplit.create({ data: { scope: 'project', scopeId: p5.w.id, version: 1, shares: [{ accountId: me.id, pct: 100 }] } });
  const p5Earning = await prisma.earning.create({ data: { kind: 'donation', scope: 'project', scopeId: p5.w.id, amountCents: 300, earnedAt: new Date(), providerRef: `rgpd_p5_${tag}`, splitId: p5Split.id } });
  Object.assign(ids, { w3: p3.w.id, w4: p4.w.id, w5: p5.w.id, p3: p3.pr.id, p4: p4.pr.id, p5: p5.pr.id, p3File: p3File.id, p4Chapter: p4Chapter.id, p5Split: p5Split.id, p5Earning: p5Earning.id });

  // MC-4: two calls by the other person; my pending application (counted) and my accepted one, each with a sample.
  const callBy = (t: string, applicationCount: number) => prisma.projectCall.create({ data: { title: t, authorId: other.id, authorName: OTHER, applicationCount } });
  const [openCall, doneCall] = await Promise.all([callBy(`Appel ouvert ${tag}`, 1), callBy(`Appel pourvu ${tag}`, 1)]);
  const apply = (callId: string, status: 'pending' | 'accepted') =>
    prisma.application.create({ data: { callId, applicantId: me.id, sampleUrl: 'https://cdn/yuki.webp', message: 'Ma candidature', status, assets: { create: [{ url: 'https://cdn/yuki.webp', kind: 'image', position: 0 }] } } });
  const [pendingApp, acceptedApp] = await Promise.all([apply(openCall.id, 'pending'), apply(doneCall.id, 'accepted')]);
  Object.assign(ids, { openCall: openCall.id, doneCall: doneCall.id, pendingApp: pendingApp.id, acceptedApp: acceptedApp.id });

  // AD-3: my old rejected request and a pending one.
  const verifOld = await prisma.editorVerificationRequest.create({ data: { accountId: me.id, houseName: 'Éditions Yuki', website: 'https://yuki.example', message: 'Je suis Yuki Moreau', status: 'rejected', decisionNote: 'Site introuvable' } });
  const verifPending = await prisma.editorVerificationRequest.create({ data: { accountId: me.id, houseName: 'Éditions Yuki', website: 'https://yuki.example', message: 'Nouvelle demande' } });
  Object.assign(ids, { verifOld: verifOld.id, verifPending: verifPending.id });

  // AD-10: a session event of mine (the audit rows above were mirrored into my log by their triggers).
  await prisma.userActionLog.create({ data: { actorId: me.id, action: 'login', ip: '203.0.113.9', userAgent: 'Mozilla/5.0 Firefox/133.0' } });
  myLog = (await prisma.userActionLog.findMany({ where: { actorId: me.id }, select: { id: true } })).map((r) => r.id);

  // Export first (it reads what the erasure is about to change), then the erasure.
  const exporter = new DataExportProcessor(prisma as never, archive as never, { create: jest.fn().mockResolvedValue({}) } as never, { send: jest.fn().mockResolvedValue(undefined) } as never);
  await exporter.process({ accountId: me.id, exportId: exp.id }, {} as never);
  const [, buffer] = archive.createPrivateArchive.mock.calls[0] as [string, Buffer];
  zip = await JSZip.loadAsync(buffer);

  media = new MediaService(prisma as never, s3 as never, {} as never, {} as never);
  deletion = new ProjectDeletionService(prisma as never, { create: jest.fn().mockResolvedValue(null) } as never, { del: jest.fn(), delByPattern: jest.fn() } as never, { enqueueBulk: jest.fn(), enqueue: jest.fn() } as never, { send: jest.fn() } as never);
  const eraser = eraserWith(queue); // the one queue mock: CS-11 void notices, MR-4/MR-6 jobs
  await eraser.process({ accountId: me.id }, {} as never);
  Object.assign(ids, { periodEnd: periodEnd.toISOString() });
});

afterAll(async () => {
  if (dbAvailable && ids.me) {
    const accounts = [ids.me, ids.other, ids.staff];
    const works = [ids.work, ids.work2, ids.work3, ids.w3, ids.w4, ids.w5, ids.w6];
    await prisma.payout.deleteMany({ where: { creatorId: { in: accounts } } }); // items cascade
    await prisma.payoutMethod.deleteMany({ where: { accountId: { in: accounts } } });
    await prisma.conversation.deleteMany({ where: { id: { in: [ids.dm, ids.salon, ids.chat, ids.p3Chat] } } }); // participants, messages, likes cascade
    await prisma.projectCall.deleteMany({ where: { id: { in: [ids.openCall, ids.doneCall] } } }); // applications cascade
    await prisma.earning.deleteMany({ where: { id: { in: [ids.p5Earning, ids.w2Earning] } } });
    await prisma.revenueSplit.deleteMany({ where: { scope: 'project', scopeId: ids.work2 } });
    await prisma.revenueSplit.deleteMany({ where: { id: ids.p5Split } });
    await prisma.asset.deleteMany({ where: { projectId: { in: [ids.p3, ids.p4, ids.p5, ids.p6] } } }); // versions cascade
    await prisma.project.deleteMany({ where: { id: { in: [ids.p3, ids.p4, ids.p5, ids.p6] } } });
    await prisma.groupEvent.deleteMany({ where: { workId: { in: works } } });
    await prisma.chapter.deleteMany({ where: { workId: { in: works } } });
    await prisma.sanction.deleteMany({ where: { id: { in: [ids.banOnMe, ids.banByMe] } } });
    await prisma.media.deleteMany({ where: { ownerId: { in: accounts } } });
    await prisma.readingProgress.deleteMany({ where: { accountId: { in: accounts } } });
    await prisma.watchlistItem.deleteMany({ where: { accountId: { in: accounts } } });
    await prisma.favorite.deleteMany({ where: { accountId: { in: accounts } } });
    await prisma.reaction.deleteMany({ where: { accountId: { in: accounts } } });
    await prisma.userBlock.deleteMany({ where: { OR: [{ blockerId: { in: accounts } }, { blockedId: { in: accounts } }] } });
    await prisma.connection.deleteMany({ where: { OR: [{ requesterId: { in: accounts } }, { addresseeId: { in: accounts } }] } });
    await prisma.editorVerificationRequest.deleteMany({ where: { accountId: { in: accounts } } });
    await prisma.project.deleteMany({ where: { id: ids.project } });
    await prisma.chapter.deleteMany({ where: { id: ids.chapter } });
    await prisma.notification.deleteMany({ where: { OR: [{ recipientId: { in: accounts } }, { id: ids.notif }] } });
    await prisma.userActionLog.deleteMany({ where: { OR: [{ actorId: { in: accounts } }, { id: { in: myLog } }] } });
    await prisma.contractEvent.deleteMany({ where: { contractId: ids.contract } });
    await prisma.contractProposal.deleteMany({ where: { id: ids.contract } });
    await prisma.earning.deleteMany({ where: { id: { in: [ids.earning, ids.otherEarning] } } });
    await prisma.revenueSplit.deleteMany({ where: { id: { in: [ids.split, ids.splitOther] } } });
    await prisma.donation.deleteMany({ where: { id: { in: [ids.donation, ids.myOpenDon] } } });
    await prisma.subscription.deleteMany({ where: { id: { in: [ids.sub, ids.subPage, ids.subW3, ids.subW2, ids.myOpenSub] } } });
    await prisma.supportTier.deleteMany({ where: { id: { in: [ids.tier, ids.tierPage, ids.tierW3, ids.tierW2] } } });
    await prisma.contest.deleteMany({ where: { id: { in: [ids.k1, ids.k2] } } }); // entries, votes cascade
    await prisma.shortlistEntry.deleteMany({ where: { OR: [{ editorId: { in: accounts } }, { talentId: { in: accounts } }] } });
    await prisma.releaseFollow.deleteMany({ where: { accountId: { in: accounts } } });
    await prisma.follow.deleteMany({ where: { OR: [{ followerId: { in: accounts } }, { creatorId: { in: accounts } }] } });
    await prisma.editorVerificationRequest.deleteMany({ where: { id: ids.verif } });
    await prisma.roleChangeAudit.deleteMany({ where: { id: ids.roleAudit } });
    await prisma.moderationAction.deleteMany({ where: { id: { in: [ids.modAboutMe, ids.modByMe] } } });
    await prisma.report.deleteMany({ where: { id: { in: [ids.filed, ids.aboutProfile, ids.aboutComment, ids.aboutWork, ids.unrelated] } } });
    await prisma.commentHeart.deleteMany({ where: { accountId: { in: accounts } } });
    await prisma.comment.deleteMany({ where: { id: { in: [ids.reply, ids.myComment] } } });
    await prisma.review.deleteMany({ where: { id: ids.review } });
    await prisma.projectCall.deleteMany({ where: { id: ids.call } });
    await prisma.illustration.deleteMany({ where: { id: ids.illus } });
    await prisma.workCreator.deleteMany({ where: { workId: { in: works } } });
    await prisma.work.deleteMany({ where: { id: { in: works } } });
    await prisma.twoFactorCredential.deleteMany({ where: { accountId: { in: accounts } } });
    await prisma.emailChangeToken.deleteMany({ where: { accountId: { in: accounts } } });
    await prisma.dataExport.deleteMany({ where: { accountId: { in: accounts } } });
    await prisma.account.deleteMany({ where: { id: { in: accounts } } });
  }
  await prisma.$disconnect();
});

const read = async <T = Record<string, unknown>[]>(file: string): Promise<T> => {
  const f = zip.files[file];
  if (!f) throw new Error(`${file} missing from the archive`);
  return JSON.parse(await f.async('string')) as T;
};

describe('F-14 follow-up: the export covers the new personal data (real Postgres)', () => {
  it('README lists every new file', async () => {
    if (!dbAvailable) return;
    const readme = await zip.files['README.txt']!.async('string');
    for (const f of ['comments.json', 'reviews.json', 'reports.json', 'follows.json', 'release-follows.json', 'shortlist.json', 'contracts.json', 'subscriptions.json', 'donations.json', 'earnings.json', 'contest-entries.json', 'contest-votes.json', 'moderation.json', 'sanctions.json', 'messages.json', 'works.json', 'projects.json']) {
      expect(readme).toContain(f);
    }
  });

  it('own comments and reviews, with their text', async () => {
    if (!dbAvailable) return;
    const comments = await read('comments.json');
    expect(comments).toEqual([expect.objectContaining({ id: ids.myComment, body: 'Je suis Yuki, 06 12 34 56 78', targetType: 'work', targetId: ids.work })]);
    const reviews = await read('reviews.json');
    expect(reviews).toEqual([expect.objectContaining({ id: ids.review, text: 'Superbe, signé Yuki', storyRating: 4, artRating: 5 })]);
  });

  it('reports filed by the account (with its details), never the reports others filed about it', async () => {
    if (!dbAvailable) return;
    const reports = await read('reports.json');
    expect(reports).toEqual([expect.objectContaining({ id: ids.filed, details: 'Je suis Yuki Moreau, ce profil me copie', reason: 'usurpation' })]);
    expect(JSON.stringify(reports)).not.toContain(ids.aboutComment);
  });

  it('follows it made and release follows; shortlist entries it made as editor, never being shortlisted', async () => {
    if (!dbAvailable) return;
    expect(await read('follows.json')).toEqual([expect.objectContaining({ creatorId: ids.other })]);
    expect(await read('release-follows.json')).toEqual([expect.objectContaining({ workId: ids.work })]);
    const shortlist = await read('shortlist.json');
    expect(shortlist).toEqual([expect.objectContaining({ talentId: ids.other })]);
    expect(JSON.stringify(shortlist)).not.toContain(`"editorId":"${ids.other}"`); // PE-3: never exposed to the talent
  });

  it('contracts it is party to, with their history', async () => {
    if (!dbAvailable) return;
    const contracts = await read('contracts.json');
    expect(contracts).toEqual([
      expect.objectContaining({ id: ids.contract, houseName: 'Maison Kaze', amountCents: 300000, royaltyBps: 850, events: [expect.objectContaining({ status: 'proposed' })] }),
    ]);
  });

  it('money: subscriptions and donations made (amounts, dates, message), earnings received with its own share only', async () => {
    if (!dbAvailable) return;
    // Its own (made), the open checkout included; never what others pay to its page.
    expect(await read('subscriptions.json')).toEqual([
      expect.objectContaining({ id: ids.myOpenSub, status: 'pending' }),
      expect.objectContaining({ id: ids.sub, status: 'active', tier: { name: 'Mécène', priceCents: 500 } }),
    ]);
    expect(await read('donations.json')).toEqual([
      expect.objectContaining({ id: ids.myOpenDon, amountCents: 300, status: 'pending' }),
      expect.objectContaining({ id: ids.donation, amountCents: 500, message: 'Bravo Léa, signé Yuki', status: 'paid' }),
    ]);
    const earnings = await read('earnings.json');
    expect(earnings).toEqual(expect.arrayContaining([expect.objectContaining({ id: ids.earning, amountCents: 1000, splitVersion: 1, sharePct: 100 })]));
    expect(JSON.stringify(earnings)).not.toContain(ids.otherEarning);
    expect(JSON.stringify(earnings)).not.toContain('"shares"'); // the other members' shares are not its data
  });

  it('contest entries (rank only once results are published) and votes', async () => {
    if (!dbAvailable) return;
    const entries = await read<{ id: string; rank: number | null }[]>('contest-entries.json');
    expect(entries.find((e) => e.id === ids.myEntryClosed)).toMatchObject({ rank: 1, contestId: ids.k2 });
    expect(entries.find((e) => e.id === ids.myEntryOpen)).toMatchObject({ rank: null, contestId: ids.k1 });
    expect(await read('contest-votes.json')).toEqual([expect.objectContaining({ entryId: ids.otherEntry, contestId: ids.k1 })]);
  });

  it('AD-10: its action log: session events with ip and browser, and the audit decisions it took', async () => {
    if (!dbAvailable) return;
    const log = await read<{ action: string; ip: string | null; userAgent: string | null; targetId: string | null }[]>('action-log.json');
    expect(log).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'login', ip: '203.0.113.9', userAgent: 'Mozilla/5.0 Firefox/133.0' })]));
    expect(log).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'role_change', targetId: ids.other })]));
    expect(log).toHaveLength(myLog.length);
  });

  it('moderation decisions about its content, without the staff identity', async () => {
    if (!dbAvailable) return;
    const moderation = await read('moderation.json');
    expect(moderation).toEqual([expect.objectContaining({ targetType: 'comment', targetId: ids.myComment, action: 'hide' })]);
    expect(JSON.stringify(moderation)).not.toContain(ids.staff);
  });
});

describe('F-14 follow-up part 2: the export (real Postgres)', () => {
  it('AD-6 sanctions about me, with the reason and the lift, never the staff who acted', async () => {
    if (!dbAvailable) return;
    const sanctions = await read('sanctions.json');
    expect(sanctions).toEqual([expect.objectContaining({ id: ids.banOnMe, type: 'ban', reason: 'Spam répété', sourceContext: 'profil', liftReason: 'Erreur' })]);
    expect(JSON.stringify(sanctions)).not.toContain(ids.staff);
    expect(JSON.stringify(sanctions)).not.toContain(ids.banByMe); // a ban I issued is about someone else
  });

  it('MC-9: my own messages per conversation, the others reduced to display names, no salon roster', async () => {
    if (!dbAvailable) return;
    const convs = await read<{ id: string; participants: string[]; messages: { id: string; body: string }[] }[]>('messages.json');
    const dm = convs.find((c) => c.id === ids.dm)!;
    expect(dm.participants).toEqual([OTHER]);
    expect(dm.messages).toEqual([expect.objectContaining({ id: ids.myMsg, body: 'Bonjour Léa, ici Yuki' })]);
    const salon = convs.find((c) => c.id === ids.salon)!;
    expect(salon).toMatchObject({ participants: [], messages: [] });
    expect(JSON.stringify(convs)).not.toContain('Salut !');
    expect(JSON.stringify(convs)).not.toContain(ids.other);
  });

  it('works I am credited on (with chapters) and the projects I own', async () => {
    if (!dbAvailable) return;
    const works = await read<{ role: string; work: { id: string } }[]>('works.json');
    expect(works).toEqual(expect.arrayContaining([expect.objectContaining({ role: 'dessinateur', work: expect.objectContaining({ id: ids.work2, title: 'Ciel de cendre' }) })]));
    expect(JSON.stringify(works)).not.toContain(ids.work); // credited to the other person only
    expect(await read('projects.json')).toEqual(expect.arrayContaining([expect.objectContaining({ id: ids.project, workId: ids.work2 })]));
  });
});

describe('F-14 follow-up: the erasure decides every new model (real Postgres)', () => {
  it('tombstone: name, birthdate gone; F-18 credential and email-change token deleted', async () => {
    if (!dbAvailable) return;
    const me = await prisma.account.findUniqueOrThrow({ where: { id: ids.me } });
    expect(me).toMatchObject({ displayName: ANONYMIZED_DISPLAY_NAME, birthdate: null });
    expect(await prisma.twoFactorCredential.count({ where: { accountId: ids.me } })).toBe(0);
    expect(await prisma.emailChangeToken.count({ where: { accountId: ids.me } })).toBe(0);
  });

  it('comments: mine kept with the body erased; the reply under it and my heart on it survive', async () => {
    if (!dbAvailable) return;
    expect(await prisma.comment.findUniqueOrThrow({ where: { id: ids.myComment } })).toMatchObject({ body: '', authorId: ids.me });
    expect(await prisma.comment.findUniqueOrThrow({ where: { id: ids.reply } })).toMatchObject({ body: 'Merci !', moderatedById: null });
    expect(await prisma.commentHeart.count({ where: { commentId: ids.reply } })).toBe(1);
  });

  it('review kept, authorName tombstoned, text erased; denormalised names on illustration and call too', async () => {
    if (!dbAvailable) return;
    expect(await prisma.review.findUniqueOrThrow({ where: { id: ids.review } })).toMatchObject({ authorName: ANONYMIZED_DISPLAY_NAME, text: '', storyRating: 4 });
    expect(await prisma.illustration.findUniqueOrThrow({ where: { id: ids.illus } })).toMatchObject({ artistName: ANONYMIZED_DISPLAY_NAME, artistId: ids.me });
    expect(await prisma.projectCall.findUniqueOrThrow({ where: { id: ids.call } })).toMatchObject({ authorName: ANONYMIZED_DISPLAY_NAME });
  });

  it('reports: the one I filed kept without me or my details; snapshots about my content scrubbed; others untouched', async () => {
    if (!dbAvailable) return;
    expect(await prisma.report.findUniqueOrThrow({ where: { id: ids.filed } })).toMatchObject({ reporterId: null, details: null, reason: 'usurpation' });
    expect(await prisma.report.findUniqueOrThrow({ where: { id: ids.aboutProfile } })).toMatchObject({ targetTitle: ANONYMIZED_DISPLAY_NAME, targetPath: null, resolvedById: null, reporterId: ids.other });
    expect(await prisma.report.findUniqueOrThrow({ where: { id: ids.aboutComment } })).toMatchObject({ targetTitle: null, targetOwnerName: ANONYMIZED_DISPLAY_NAME });
    expect(await prisma.report.findUniqueOrThrow({ where: { id: ids.aboutWork } })).toMatchObject({ targetTitle: 'Ciel de cendre', targetOwnerName: `${ANONYMIZED_DISPLAY_NAME}, ${OTHER}` });
    expect(await prisma.report.findUniqueOrThrow({ where: { id: ids.unrelated } })).toMatchObject({ targetOwnerName: OTHER, targetTitle: 'Lames de Brume' });
  });

  it('AD-10: my action log kept without me: actor, ip and browser nulled', async () => {
    if (!dbAvailable) return;
    expect(await prisma.userActionLog.count({ where: { actorId: ids.me } })).toBe(0);
    const kept = await prisma.userActionLog.findMany({ where: { id: { in: myLog } } });
    expect(kept).toHaveLength(myLog.length);
    expect(kept.every((r) => r.actorId === null && r.ip === null && r.userAgent === null)).toBe(true);
    expect(kept.find((r) => r.action === 'role_change')).toMatchObject({ targetId: ids.other }); // the decision stays on record
  });

  it('audit rows kept with my actor id nulled', async () => {
    if (!dbAvailable) return;
    expect(await prisma.reportAction.findFirstOrThrow({ where: { reportId: ids.aboutProfile } })).toMatchObject({ actorId: null, action: 'resolve' });
    expect(await prisma.moderationAction.findUniqueOrThrow({ where: { id: ids.modByMe } })).toMatchObject({ actorId: null, actorWasStaff: true });
    expect(await prisma.moderationAction.findUniqueOrThrow({ where: { id: ids.modAboutMe } })).toMatchObject({ actorId: ids.staff });
    expect(await prisma.roleChangeAudit.findUniqueOrThrow({ where: { id: ids.roleAudit } })).toMatchObject({ changedBy: null, userId: ids.other });
    expect(await prisma.editorVerificationRequest.findUniqueOrThrow({ where: { id: ids.verif } })).toMatchObject({ decidedById: null, status: 'approved' });
  });

  it('follows, release follows and shortlist rows gone in both directions', async () => {
    if (!dbAvailable) return;
    expect(await prisma.follow.count({ where: { OR: [{ followerId: ids.me }, { creatorId: ids.me }] } })).toBe(0);
    expect(await prisma.releaseFollow.count({ where: { accountId: ids.me } })).toBe(0);
    expect(await prisma.shortlistEntry.count({ where: { OR: [{ editorId: ids.me }, { talentId: ids.me }] } })).toBe(0);
  });

  it('contests: my vote gone; my entries KEPT, the running one too (owner 2026-12-15), until a remaining co-author withdraws it', async () => {
    if (!dbAvailable) return;
    expect(await prisma.contestVote.count({ where: { voterId: ids.me } })).toBe(0);
    expect(await prisma.contestEntry.findUniqueOrThrow({ where: { id: ids.myEntryClosed } })).toMatchObject({ rank: 1 });
    expect(await prisma.contestEntry.findUnique({ where: { id: ids.otherEntry } })).not.toBeNull();
    // The co-created entry stays in the running contest, its person served as « Utilisateur supprimé ».
    const contests = new ContestsService(prisma as never, { hiddenAuthorIds: jest.fn().mockResolvedValue(new Set()) } as never, { assertMayView18Plus: jest.fn() } as never, { create: jest.fn() } as never, { enqueue: jest.fn() } as never);
    const kept = (await contests.entries(ids.k1, ids.other, false)).items.find((i) => i.id === ids.myEntryOpen);
    expect(kept).toMatchObject({ participant: { id: ids.me, name: ANONYMIZED_DISPLAY_NAME, slug: null, avatar: null }, isOwn: true, canWithdraw: true });
    // Its notices go to the remaining live co-author, who also enters on their own: told once.
    const fanout = { enqueue: jest.fn().mockResolvedValue(undefined) };
    await new NotificationsFanoutProcessor({ create: jest.fn() } as never, prisma as never, fanout as never).process({ contestId: ids.k1 } as never, { name: 'contest-closed' } as never);
    expect(fanout.enqueue.mock.calls.map((c) => [c[2].recipientId, c[3].idempotencyKey])).toEqual([[ids.other, `contest-closed-${ids.myEntryOpen}-${ids.other}-first`]]);
    // The remaining co-author (W2's leader) withdraws it: gone with the votes on it, recorded in the contest audit.
    await contests.withdraw(ids.other, ids.k1, ids.myEntryOpen);
    expect(await prisma.contestEntry.findUnique({ where: { id: ids.myEntryOpen } })).toBeNull();
    expect(await prisma.contestVote.count({ where: { entryId: ids.myEntryOpen } })).toBe(0);
    expect(await prisma.contestEntryAudit.findFirstOrThrow({ where: { entryId: ids.myEntryOpen } })).toMatchObject({ contestId: ids.k1, actorId: ids.other, action: 'withdraw' });
  });

  it('money and credits untouched (accounting + droit de paternité); only the donation message erased', async () => {
    if (!dbAvailable) return;
    expect(await prisma.donation.findUniqueOrThrow({ where: { id: ids.donation } })).toMatchObject({ message: null, amountCents: 500, status: 'paid', donorId: ids.me });
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: ids.sub } })).toMatchObject({
      supporterId: ids.me,
      tierId: ids.tier,
      currentPeriodEnd: new Date(ids.periodEnd),
      status: 'cancelled', // MR-4 seam: it stops renewing now
      cancelledAt: expect.any(Date),
    });
    expect(await prisma.earning.findUniqueOrThrow({ where: { id: ids.earning } })).toMatchObject({ amountCents: 1000, splitId: ids.split });
    expect((await prisma.revenueSplit.findUniqueOrThrow({ where: { id: ids.split } })).shares).toEqual([{ accountId: ids.me, pct: 100 }]);
    // CS-11: the record is KEPT, but the open proposal addressed to me (bound to no title: nobody else can sign) is closed
    // as VOID at the source, as the platform's act, and the editor is told without my name.
    expect(await prisma.contractProposal.findUniqueOrThrow({ where: { id: ids.contract } })).toMatchObject({ talentId: ids.me, message: 'Ravis de vous lire', status: 'void' });
    const events = await prisma.contractEvent.findMany({ where: { contractId: ids.contract }, orderBy: { at: 'asc' } });
    expect(events.map((e) => [e.status, e.actorId, e.reason])).toEqual([['proposed', ids.other, null], ['void', null, 'account_erased']]);
    expect(queue.enqueue).toHaveBeenCalledWith('notifications-fanout', 'contract-void', { recipientId: ids.other, type: 'contract_reply', refId: ids.contract, message: 'Proposition close : compte supprimé' }, { idempotencyKey: `contract-void-${ids.contract}` });
    // AD-10: nobody's action (no actor), so no action-log row for the void.
    expect(await prisma.userActionLog.count({ where: { targetId: ids.contract, action: 'contract_status', metadata: { path: ['status'], equals: 'void' } } })).toBe(0);
    expect(await prisma.workCreator.count({ where: { workId: ids.work2, accountId: ids.me } })).toBe(1);
  });

  it('MR-4 seam: my live subscription is cancelled at the provider NOW, through a queued, idempotent job', async () => {
    if (!dbAvailable) return;
    expect(queue.enqueue).toHaveBeenCalledWith('account-erasure', 'subscription-cancel', { providerRef: `sub_rgpd_${tag}` }, expect.objectContaining({ idempotencyKey: `erasure-cancel-${ids.sub}` }));
    const [queueName, name, data] = queue.enqueue.mock.calls.find((c) => c[2].providerRef === `sub_rgpd_${tag}`)!;
    expect(queueName).toBe('account-erasure');
    const eraser = eraserWith(queue);
    await eraser.process(data as never, { name } as never);
    expect(provider.cancelSubscription).toHaveBeenCalledWith(`sub_rgpd_${tag}`, { atPeriodEnd: false });
  });

  it('MR-4 seam: what others pay to my page and to the work I was the last live member of stops too; a work with a live member keeps earning', async () => {
    if (!dbAvailable) return;
    const cancels = queue.enqueue.mock.calls.filter((c) => c[1] === 'subscription-cancel').map((c) => c[2].providerRef).sort();
    expect(cancels).toEqual([`sub_rgpd_${tag}`, `sub_rgpd_page_${tag}`, `sub_rgpd_w3_${tag}`].sort());
    for (const id of [ids.sub, ids.subPage, ids.subW3]) {
      // The durable mark the provider cancels are queued from, after commit (and again on a retry).
      expect(await prisma.subscription.findUniqueOrThrow({ where: { id } })).toMatchObject({
        status: 'cancelled', cancelledAt: expect.any(Date), currentPeriodEnd: new Date(ids.periodEnd), cancelledByErasure: ids.me,
      });
    }
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: ids.subW2 } })).toMatchObject({ status: 'active', cancelledAt: null, cancelledByErasure: null });
  });

  it('MR-6: the other person, whose subscriptions to my page and to W3 stopped, is told in-app and by e-mail, once each', async () => {
    if (!dbAvailable) return;
    const told = queue.enqueue.mock.calls.filter((c) => c[0] === 'notifications-fanout' && c[1] === 'support' && c[2].recipientId === ids.other);
    expect(told.map((c) => c[3].idempotencyKey).sort()).toEqual([`erasure-notice-${ids.subPage}`, `erasure-notice-${ids.subW3}`].sort());
    expect(told.map((c) => c[2].message)).toEqual(
      expect.arrayContaining([
        'Une page de soutien que vous suiviez a fermé : votre abonnement de 3 € par mois est arrêté, aucun autre prélèvement ne sera effectué.',
        'La page de soutien de « Carnet seul » a fermé : votre abonnement de 6 € par mois est arrêté, aucun autre prélèvement ne sera effectué.',
      ]),
    );
    const mails = email.send.mock.calls.filter((c) => c[1] === `rgpd-other-${tag}@example.test`);
    expect(mails.map((c) => [c[0], c[3].idempotencyKey]).sort()).toEqual(
      [['support_page_closed', `erasure-notice-mail-${ids.subPage}`], ['support_page_closed', `erasure-notice-mail-${ids.subW3}`]].sort(),
    );
    expect(email.send.mock.calls.filter((c) => c[1] === `rgpd-me-${tag}@example.test`)).toEqual([]); // never the erased person
  });

  it('MR-4 seam: a retry after commit (the account is a tombstone) queues the same cancels again, same keys', async () => {
    if (!dbAvailable) return;
    const retryQueue = { enqueue: jest.fn().mockResolvedValue(undefined) };
    await eraserWith(retryQueue).process({ accountId: ids.me }, {} as never);
    const keys = (q: { enqueue: jest.Mock }) => q.enqueue.mock.calls.filter((c) => c[1] === 'subscription-cancel').map((c) => c[3].idempotencyKey).sort();
    expect(keys(retryQueue)).toEqual(keys(queue));
    expect(keys(retryQueue)).toEqual([ids.sub, ids.subPage, ids.subW3].map((id) => `erasure-cancel-${id}`).sort());
  });

  it('MR-4 seam: my open checkouts (a subscription, a donation) are expired through the same queue', async () => {
    if (!dbAvailable) return;
    expect(queue.enqueue.mock.calls.filter((c) => c[1] === 'checkout-expire').map((c) => [c[2], c[3].idempotencyKey])).toEqual(
      expect.arrayContaining([
        [{ sessionId: `cs_rgpd_sub_${tag}`, subscriptionId: ids.myOpenSub }, `erasure-expire-${ids.myOpenSub}`],
        [{ sessionId: `cs_rgpd_don_${tag}` }, `erasure-expire-${ids.myOpenDon}`],
      ]),
    );
    const eraser = eraserWith(queue);
    await eraser.process({ sessionId: `cs_rgpd_don_${tag}` } as never, { name: 'checkout-expire' } as never);
    expect(provider.expireCheckout).toHaveBeenCalledWith(`cs_rgpd_don_${tag}`);
  });

  it('a notification that baked my name keeps its slot but loses the name', async () => {
    if (!dbAvailable) return;
    expect(await prisma.notification.findUniqueOrThrow({ where: { id: ids.notif } })).toMatchObject({ sourceUserId: null, message: null, type: 'donation' });
  });
});

describe('F-14 × CS-10: an erased member of a work that still has live members (real Postgres)', () => {
  it('its project passes to the remaining member', async () => {
    if (!dbAvailable) return;
    expect(await prisma.project.findUniqueOrThrow({ where: { id: ids.project } })).toMatchObject({ ownerId: ids.other });
  });

  it('its credit is RETIRED, never deleted: role and order stay, access, rights and share go', async () => {
    if (!dbAvailable) return;
    expect(await prisma.workCreator.findUniqueOrThrow({ where: { workId_accountId: { workId: ids.work2, accountId: ids.me } } })).toMatchObject({
      role: 'dessinateur', retiredAt: expect.any(Date), sharePct: 0, groupRole: 'member', permissions: [],
    });
  });

  it('its share goes to the remaining live members pro rata, in a NEW split version marked account_erased; the past keeps its version', async () => {
    if (!dbAvailable) return;
    expect(await prisma.workCreator.findUniqueOrThrow({ where: { workId_accountId: { workId: ids.work2, accountId: ids.other } } })).toMatchObject({ sharePct: 100, retiredAt: null });
    const versions = await prisma.revenueSplit.findMany({ where: { scope: 'project', scopeId: ids.work2 }, orderBy: { version: 'asc' } });
    expect(versions.map((v) => [v.version, v.shares, v.reason])).toEqual([
      [1, [{ accountId: ids.me, pct: 40 }, { accountId: ids.other, pct: 60 }].sort((a, b) => (a.accountId < b.accountId ? -1 : 1)), null],
      [2, [{ accountId: ids.other, pct: 100 }], 'account_erased'],
    ]);
    expect(await prisma.earning.findUniqueOrThrow({ where: { id: ids.w2Earning } })).toMatchObject({ splitId: ids.w2Split });
  });

  it('the group\'s append-only history says so: its departure and the share it moved', async () => {
    if (!dbAvailable) return;
    const events = await prisma.groupEvent.findMany({ where: { workId: ids.work2 }, orderBy: { kind: 'asc' } });
    expect(events.map((e) => ({ kind: e.kind, projectId: e.projectId, actorId: e.actorId, subjectId: e.subjectId, before: e.before, after: e.after }))).toEqual([
      // W2's project was mine: it passes to the other member, already its leader (fix round 1).
      { kind: 'leader_changed', projectId: null, actorId: ids.me, subjectId: ids.other, before: { groupRole: 'leader' }, after: { groupRole: 'leader', owner: true, reason: 'account_erased' } },
      { kind: 'left', projectId: null, actorId: ids.me, subjectId: ids.me, before: { groupRole: 'coleader', permissions: ['ecriture'], sharePct: 40 }, after: { reason: 'account_erased' } },
      { kind: 'share_changed', projectId: null, actorId: ids.me, subjectId: ids.other, before: { sharePct: 60 }, after: { sharePct: 100, reason: 'account_erased' } },
    ]);
    // AD-10: those events are mirrored into the action log, which still never names the erased account.
    expect(await prisma.userActionLog.count({ where: { actorId: ids.me } })).toBe(0);
  });
});

describe('MR-6 × F-14: money owed to the erased person (real Postgres)', () => {
  it('a final payout of its whole available balance, to its payout account, queued after commit like any payout', async () => {
    if (!dbAvailable) return;
    const payouts = await prisma.payout.findMany({ where: { creatorId: ids.me }, include: { items: true } });
    expect(payouts).toHaveLength(1);
    expect(payouts[0]).toMatchObject({ grossCents: 1000 + 160 + 300, status: 'processing', destinationRef: `acct_rgpd_${tag}` });
    expect(payouts[0].items.map((i) => i.earningId).sort()).toEqual([ids.earning, ids.w2Earning, ids.p5Earning].sort());
    expect(queue.enqueue).toHaveBeenCalledWith('payouts', 'payout', { payoutId: payouts[0].id }, expect.objectContaining({ idempotencyKey: `payout-${payouts[0].id}` }));
    // A retry after commit (a tombstone) queues it again under the same key: a no-op.
    const retryQueue = { enqueue: jest.fn().mockResolvedValue(undefined) };
    await eraserWith(retryQueue).process({ accountId: ids.me }, {} as never);
    expect(retryQueue.enqueue).toHaveBeenCalledWith('payouts', 'payout', { payoutId: payouts[0].id }, expect.objectContaining({ idempotencyKey: `payout-${payouts[0].id}` }));
  });

  it('the bank details go; the payout record stays for the accounting retention, naming the tombstone id only', async () => {
    if (!dbAvailable) return;
    expect(await prisma.payoutMethod.findUnique({ where: { accountId: ids.me } })).toBeNull();
    const kept = await prisma.payout.findFirstOrThrow({ where: { creatorId: ids.me } });
    expect(JSON.stringify(kept)).not.toContain(NAME);
    expect(JSON.stringify(kept)).not.toContain('@');
    expect(await prisma.account.findUniqueOrThrow({ where: { id: ids.me } })).toMatchObject({ displayName: ANONYMIZED_DISPLAY_NAME });
  });
});

describe('F-14 × CS-10 (fix round 1): the project of an erased OWNER passes on, and stays manageable (real Postgres)', () => {
  const g: Record<string, string> = {};
  const members = () => new MembersService(prisma as never, { create: jest.fn().mockResolvedValue(null) } as never, { incrOrThrow: async () => 1, expire: async () => undefined } as never);
  const total = async () => (await prisma.workCreator.findMany({ where: { workId: g.work, retiredAt: null }, select: { sharePct: true } })).reduce((s, r) => s + r.sharePct, 0);

  afterAll(async () => {
    if (!dbAvailable || !g.work) return;
    const works = [g.work, g.work2, g.work3, g.work4].filter(Boolean);
    const projects = [g.project, g.project2, g.project3, g.project4].filter(Boolean);
    await prisma.groupEvent.deleteMany({ where: { workId: { in: works } } });
    await prisma.revenueSplit.deleteMany({ where: { scope: 'project', scopeId: { in: works } } });
    await prisma.conversation.deleteMany({ where: { projectId: { in: projects } } });
    await prisma.project.deleteMany({ where: { id: { in: projects } } });
    await prisma.workCreator.deleteMany({ where: { workId: { in: works } } });
    await prisma.work.deleteMany({ where: { id: { in: works } } });
    const extra = [...(g.r ?? '').split(','), ...(g.r4 ?? '').split(',')].filter(Boolean);
    await prisma.userActionLog.deleteMany({ where: { actorId: { in: extra } } });
    await prisma.account.deleteMany({ where: { id: { in: [g.owner, g.lead, g.m1, g.m2, ...extra] } } });
  });

  it('ownership goes to the earliest live co-leader (recorded); GET members works for the others; a revoke keeps the shares at 100', async () => {
    if (!dbAvailable) return;
    const t = randomUUID().slice(0, 8);
    const mk = (n: string) => prisma.account.create({ data: { displayName: `Own ${n} ${t}`, email: `own-${n}-${t}@example.test`, passwordHash: 'x', profileSlug: `own-${n}-${t}` } });
    const owner = await mk('owner');
    const m1 = await mk('m1'); // joined first, a plain member
    const lead = await mk('lead'); // joined later, but a co-leader: preferred
    const m2 = await mk('m2');
    Object.assign(g, { owner: owner.id, lead: lead.id, m1: m1.id, m2: m2.id });
    const work = await prisma.work.create({ data: { slug: `own-${t}`, title: 'Atelier partagé', genre: 'Seinen', publishedAt: new Date() } });
    const project = await prisma.project.create({ data: { ownerId: owner.id, title: 'Atelier partagé', workId: work.id, slug: `own-${t}` } });
    Object.assign(g, { work: work.id, project: project.id });
    for (const [accountId, groupRole, sharePct, order] of [[owner.id, 'leader', 40, 0], [m1.id, 'member', 20, 1], [lead.id, 'coleader', 30, 2], [m2.id, 'member', 10, 3]] as const) {
      await prisma.workCreator.create({ data: { workId: work.id, accountId, role: 'dessinateur', groupRole, sharePct, order } });
    }
    await prisma.account.update({ where: { id: owner.id }, data: { deletedAt: new Date() } });
    await eraserWith({ enqueue: jest.fn().mockResolvedValue(undefined) }).process({ accountId: owner.id }, {} as never);

    expect(await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).toMatchObject({ ownerId: lead.id });
    expect(await prisma.workCreator.findFirstOrThrow({ where: { workId: work.id, accountId: lead.id } })).toMatchObject({ groupRole: 'leader', retiredAt: null });
    expect(await total()).toBe(100);
    const handover = await prisma.groupEvent.findFirstOrThrow({ where: { workId: work.id, kind: 'leader_changed' } });
    expect(handover).toMatchObject({ actorId: owner.id, subjectId: lead.id, before: { groupRole: 'coleader' }, after: { groupRole: 'leader', owner: true, reason: 'account_erased' } });

    // The remaining members read and manage the group: no 500, the erased owner never recreated.
    const view = await members().getMembers(m1.id, project.slug!);
    expect(view.members.map((m) => m.accountId).sort()).toEqual([lead.id, m1.id, m2.id].sort());
    const m2row = await prisma.workCreator.findFirstOrThrow({ where: { workId: work.id, accountId: m2.id } });
    await members().revokeMember(lead.id, m2row.id);
    expect(await total()).toBe(100);
  });

  it('a project whose owner has no live row any more (erased before this rule): GET members skips the repair, a revoke shares pro rata', async () => {
    if (!dbAvailable) return;
    const t = randomUUID().slice(0, 8);
    const work = await prisma.work.create({ data: { slug: `own2-${t}`, title: 'Atelier ancien', genre: 'Seinen', publishedAt: new Date() } });
    const project = await prisma.project.create({ data: { ownerId: g.owner, title: 'Atelier ancien', workId: work.id, slug: `own2-${t}` } });
    Object.assign(g, { work2: work.id, project2: project.id });
    await prisma.workCreator.createMany({
      data: [
        { workId: work.id, accountId: g.owner, role: 'scenariste', groupRole: 'member', sharePct: 0, retiredAt: new Date() },
        { workId: work.id, accountId: g.m1, role: 'dessinateur', groupRole: 'leader', sharePct: 50, order: 1 },
        { workId: work.id, accountId: g.m2, role: 'dessinateur', groupRole: 'member', sharePct: 30, order: 2 },
        { workId: work.id, accountId: g.lead, role: 'dessinateur', groupRole: 'member', sharePct: 20, order: 3 },
      ],
    });
    await expect(members().getMembers(g.m1, project.slug!)).resolves.toBeDefined();
    expect(await prisma.workCreator.count({ where: { workId: work.id, accountId: g.owner } })).toBe(1); // not recreated
    const row = await prisma.workCreator.findFirstOrThrow({ where: { workId: work.id, accountId: g.m2 } });
    await members().revokeMember(g.m1, row.id);
    const shares = await prisma.workCreator.findMany({ where: { workId: work.id, retiredAt: null }, select: { accountId: true, sharePct: true } });
    expect(shares.reduce((s, r) => s + r.sharePct, 0)).toBe(100);
    expect(shares.find((r) => r.accountId === g.m1)?.sharePct).toBe(50 + Math.round((30 * 50) / 70)); // 71: pro rata of 50 / 20
  });

  it('MR-7 fix round 1: the OWNER is erased between a departure\'s read and its transaction: its share goes to who owns it NOW, the shares stay at 100', async () => {
    if (!dbAvailable) return;
    const t = randomUUID().slice(0, 8);
    const mk = (n: string) => prisma.account.create({ data: { displayName: `Race4 ${n} ${t}`, email: `race4-${n}-${t}@example.test`, passwordHash: 'x', profileSlug: `race4-${n}-${t}` } });
    const [owner, heir, leaver] = await Promise.all([mk('owner'), mk('heir'), mk('leaver')]);
    g.r4 = [owner.id, heir.id, leaver.id].join(',');
    const work = await prisma.work.create({ data: { slug: `own4-${t}`, title: 'Atelier en relais', genre: 'Seinen', publishedAt: new Date() } });
    const project = await prisma.project.create({ data: { ownerId: owner.id, title: 'Atelier en relais', workId: work.id, slug: `own4-${t}` } });
    Object.assign(g, { work4: work.id, project4: project.id });
    await prisma.workCreator.createMany({
      data: [
        { workId: work.id, accountId: owner.id, role: 'scenariste', groupRole: 'leader', sharePct: 40, order: 0 },
        { workId: work.id, accountId: heir.id, role: 'dessinateur', groupRole: 'coleader', sharePct: 30, order: 1 },
        { workId: work.id, accountId: leaver.id, role: 'dessinateur', groupRole: 'member', sharePct: 30, order: 2 },
      ],
    });
    // The departure reads the group (the owner still live), then waits at its transaction while the erasure commits.
    let reached!: () => void;
    let open!: () => void;
    const atGate = new Promise<void>((r) => (reached = r));
    const gate = new Promise<void>((r) => (open = r));
    const gated = new Proxy(prisma, {
      get(target, key) {
        if (key === '$transaction') {
          return async (...args: unknown[]) => {
            reached();
            await gate;
            return (target.$transaction as (...a: unknown[]) => unknown)(...args);
          };
        }
        const v = (target as unknown as Record<string | symbol, unknown>)[key];
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
    const row = await prisma.workCreator.findFirstOrThrow({ where: { workId: work.id, accountId: leaver.id } });
    const leaving = new MembersService(gated as never, { create: jest.fn().mockResolvedValue(null) } as never, { incrOrThrow: async () => 1, expire: async () => undefined } as never).revokeMember(leaver.id, row.id);
    await atGate;
    await prisma.account.update({ where: { id: owner.id }, data: { deletedAt: new Date() } });
    await eraserWith({ enqueue: jest.fn().mockResolvedValue(undefined) }).process({ accountId: owner.id }, {} as never);
    open();
    await leaving;

    const live = await prisma.workCreator.findMany({ where: { workId: work.id, retiredAt: null }, select: { accountId: true, sharePct: true } });
    expect(live).toEqual([{ accountId: heir.id, sharePct: 100 }]);
    expect(await prisma.workCreator.findFirstOrThrow({ where: { workId: work.id, accountId: owner.id } })).toMatchObject({ sharePct: 0 }); // never the retired owner's
  });

  it('MR-7 carry: two members of such a project leave AT ONCE: the credits are locked (Project, Work, then WorkCreator), the shares stay at 100', async () => {
    if (!dbAvailable) return;
    const t = randomUUID().slice(0, 8);
    const mk = (n: string) => prisma.account.create({ data: { displayName: `Race ${n} ${t}`, email: `race-${n}-${t}@example.test`, passwordHash: 'x', profileSlug: `race-${n}-${t}` } });
    const [a, b, c] = await Promise.all([mk('a'), mk('b'), mk('c')]);
    g.r = [a.id, b.id, c.id].join(',');
    const work = await prisma.work.create({ data: { slug: `own3-${t}`, title: 'Atelier en course', genre: 'Seinen', publishedAt: new Date() } });
    const project = await prisma.project.create({ data: { ownerId: g.owner, title: 'Atelier en course', workId: work.id, slug: `own3-${t}` } });
    Object.assign(g, { work3: work.id, project3: project.id });
    await prisma.workCreator.createMany({
      data: [
        { workId: work.id, accountId: g.owner, role: 'scenariste', groupRole: 'member', sharePct: 0, retiredAt: new Date() },
        { workId: work.id, accountId: a.id, role: 'dessinateur', groupRole: 'leader', sharePct: 40, order: 1 },
        { workId: work.id, accountId: b.id, role: 'dessinateur', groupRole: 'member', sharePct: 30, order: 2 },
        { workId: work.id, accountId: c.id, role: 'dessinateur', groupRole: 'member', sharePct: 30, order: 3 },
      ],
    });
    const [rb, rc] = await Promise.all([b, c].map((x) => prisma.workCreator.findFirstOrThrow({ where: { workId: work.id, accountId: x.id } })));
    // Both leave in the same instant (leaving is each one's own call): each one's share goes to whoever is left.
    const results = await Promise.allSettled([members().revokeMember(b.id, rb.id), members().revokeMember(c.id, rc.id)]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    const live = await prisma.workCreator.findMany({ where: { workId: work.id, retiredAt: null }, select: { accountId: true, sharePct: true } });
    expect(live).toEqual([{ accountId: a.id, sharePct: 100 }]);
    // Each departure versioned the split it left behind, and the last one is the live split.
    const latest = await prisma.revenueSplit.findFirstOrThrow({ where: { scope: 'project', scopeId: work.id }, orderBy: { version: 'desc' } });
    expect(latest.shares).toEqual([{ accountId: a.id, pct: 100 }]);
  });
});

describe('MR-4 seam × CS-10: « last live member » is decided under lock (real Postgres)', () => {
  const race: Record<string, string> = {};

  afterAll(async () => {
    if (!dbAvailable || !race.work) return;
    await prisma.subscription.deleteMany({ where: { scopeId: race.work } });
    await prisma.supportTier.deleteMany({ where: { scopeId: race.work } });
    await prisma.groupEvent.deleteMany({ where: { workId: race.work } });
    await prisma.revenueSplit.deleteMany({ where: { scope: 'project', scopeId: race.work } });
    await prisma.workCreator.deleteMany({ where: { workId: race.work } });
    await prisma.work.deleteMany({ where: { id: race.work } });
    await prisma.account.deleteMany({ where: { id: { in: [race.solo, race.joiner, race.fan] } } });
  });

  it('a member joining while the erasure decides makes it wait; seen once committed, the work keeps its subscriptions', async () => {
    if (!dbAvailable) return;
    const t = randomUUID().slice(0, 8);
    const mk = (n: string) => prisma.account.create({ data: { displayName: `Race ${n} ${t}`, email: `race-${n}-${t}@example.test`, passwordHash: 'x', profileSlug: `race-${n}-${t}` } });
    const [solo, joiner, fan] = await Promise.all([mk('solo'), mk('joiner'), mk('fan')]);
    await prisma.account.update({ where: { id: solo.id }, data: { deletedAt: new Date() } }); // what DELETE /me/account does first
    const work = await prisma.work.create({ data: { slug: `race-${t}`, title: 'Course', genre: 'Seinen', publishedAt: new Date() } });
    Object.assign(race, { solo: solo.id, joiner: joiner.id, fan: fan.id, work: work.id });
    await prisma.workCreator.create({ data: { workId: work.id, accountId: solo.id, role: 'dessinateur', sharePct: 100 } });
    const tier = await prisma.supportTier.create({ data: { scope: 'project', scopeId: work.id, name: 'Lecture', priceCents: 300 } });
    const sub = await prisma.subscription.create({
      data: { supporterId: fan.id, scope: 'project', scopeId: work.id, tierId: tier.id, status: 'active', startedAt: new Date(), currentPeriodEnd: new Date(Date.now() + 20 * 86_400_000), providerRef: `sub_race_${t}` },
    });

    // The join's INSERT runs (its FK holds FOR KEY SHARE on the Work), its transaction stays open.
    let inserted!: () => void;
    let commit!: () => void;
    const insertedP = new Promise<void>((r) => (inserted = r));
    const join = prisma.$transaction(
      async (tx) => {
        await tx.workCreator.create({ data: { workId: work.id, accountId: joiner.id, role: 'scenariste', order: 1 } });
        inserted();
        await new Promise<void>((r) => (commit = r));
      },
      { timeout: 20_000 },
    );
    await insertedP;
    const raceQueue = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const erasure = eraserWith(raceQueue).process({ accountId: solo.id }, {} as never);

    // Proven, not slept on: the erasure's lock is waiting on the join.
    let waiting = false;
    for (let i = 0; i < 50 && !waiting; i++) {
      const [{ n }] = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%JOIN "WorkCreator" wc%FOR UPDATE%'`;
      waiting = n > 0;
      if (!waiting) await new Promise((r) => setTimeout(r, 100));
    }
    expect(waiting).toBe(true);
    commit();
    await join;
    await erasure;

    // The re-check under the lock saw the new live member: the work keeps earning, nothing was cancelled.
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } })).toMatchObject({ status: 'active', cancelledAt: null, cancelledByErasure: null });
    expect(raceQueue.enqueue.mock.calls.filter((c) => c[1] === 'subscription-cancel')).toEqual([]);
    expect(await prisma.account.findUniqueOrThrow({ where: { id: solo.id } })).toMatchObject({ displayName: ANONYMIZED_DISPLAY_NAME });
    // …and, a live member being there, the erased one's credit is retired and its share is the joiner's.
    expect(await prisma.workCreator.findMany({ where: { workId: work.id }, orderBy: { order: 'asc' }, select: { accountId: true, retiredAt: true, sharePct: true } })).toEqual([
      { accountId: solo.id, retiredAt: expect.any(Date), sharePct: 0 },
      { accountId: joiner.id, retiredAt: null, sharePct: 100 },
    ]);
  });
});

describe('F-14 follow-up part 2: the erasure (real Postgres)', () => {
  it('F-10: personal media rows and bytes go; work and project media stay, still owned by the tombstone', async () => {
    if (!dbAvailable) return;
    for (const kind of ['avatar', 'portfolio', 'attachment', 'application_sample']) {
      expect(await prisma.media.findUnique({ where: { id: ids[`media_${kind}`] } })).toBeNull();
    }
    for (const kind of ['chapter_page', 'asset', 'cover', 'illustration', 'contest', 'call_sample']) {
      expect(await prisma.media.findUniqueOrThrow({ where: { id: ids[`media_${kind}`] } })).toMatchObject({ ownerId: ids.me, kind });
      expect(s3.deleteObject).not.toHaveBeenCalledWith(`${kind}/${ids.me}/${tag}.webp`);
    }
    expect(s3.deleteObject).toHaveBeenCalledWith(`avatar/${ids.me}/${tag}.webp`);
  });

  it('AD-6: the sanction about me is kept whole; the one I issued keeps its record without me', async () => {
    if (!dbAvailable) return;
    expect(await prisma.sanction.findUniqueOrThrow({ where: { id: ids.banOnMe } })).toMatchObject({ userId: ids.me, actorId: ids.staff, liftedById: ids.staff, reason: 'Spam répété' });
    expect(await prisma.sanction.findUniqueOrThrow({ where: { id: ids.banByMe } })).toMatchObject({ userId: ids.other, actorId: null, liftedById: null, reason: 'Harcèlement', liftReason: 'Recours accepté' });
  });

  it('personal relations gone in both directions; favorites, reactions and message likes kept', async () => {
    if (!dbAvailable) return;
    expect(await prisma.readingProgress.count({ where: { accountId: ids.me } })).toBe(0);
    expect(await prisma.watchlistItem.count({ where: { accountId: ids.me } })).toBe(0);
    expect(await prisma.userBlock.count({ where: { OR: [{ blockerId: ids.me }, { blockedId: ids.me }] } })).toBe(0);
    expect(await prisma.connection.count({ where: { OR: [{ requesterId: ids.me }, { addresseeId: ids.me }] } })).toBe(0);
    expect(await prisma.favorite.count({ where: { accountId: ids.me } })).toBe(1);
    expect(await prisma.reaction.count({ where: { accountId: ids.me } })).toBe(1);
    expect(await prisma.messageLike.count({ where: { messageId: { in: [ids.myMsg, ids.otherMsg] } } })).toBe(2);
  });

  it('AD-3: my pending request deleted, the decided one kept without my free text (staff note kept)', async () => {
    if (!dbAvailable) return;
    expect(await prisma.editorVerificationRequest.findUnique({ where: { id: ids.verifPending } })).toBeNull();
    expect(await prisma.editorVerificationRequest.findUniqueOrThrow({ where: { id: ids.verifOld } })).toMatchObject({
      houseName: '', website: null, message: null, status: 'rejected', decisionNote: 'Site introuvable',
    });
  });

  it('PUB-2: the other person\'s reply under my erased comment is still served, under a « Commentaire supprimé » placeholder', async () => {
    if (!dbAvailable) return;
    const comments = new CommentsService(prisma as never, {} as never, {} as never, { assertMayView18Plus: jest.fn() } as never);
    const res = await comments.list(undefined, { targetType: 'work', targetId: ids.work });
    expect(res.items).toEqual([
      expect.objectContaining({ id: ids.myComment, deleted: true, authorName: ANONYMIZED_DISPLAY_NAME, authorSlug: '', body: '', replies: [expect.objectContaining({ id: ids.reply, body: 'Merci !' })] }),
    ]);
    expect(JSON.stringify(res)).not.toContain(NAME);
  });
});

describe('F-14 follow-up fix round 1 (real Postgres)', () => {
  it('attachments my messages reference survive (DM and project chat) and still resolve for the other participant', async () => {
    if (!dbAvailable) return;
    for (const id of [ids.dmAtt, ids.chatAtt]) {
      expect(await prisma.media.findUniqueOrThrow({ where: { id } })).toMatchObject({ ownerId: ids.me, kind: 'attachment' });
      await expect(media.signedUrl(ids.other, id)).resolves.toMatchObject({ url: expect.stringContaining(`attachment/${ids.me}/`) });
    }
    expect((await prisma.message.findUniqueOrThrow({ where: { id: ids.myMsg } })).attachmentIds).toEqual([ids.dmAtt]);
    // the unreferenced one (an abandoned upload) is gone
    expect(await prisma.media.findUnique({ where: { id: ids.media_attachment } })).toBeNull();
  });

  it('a sole-owned unpublished project is deleted through CS-16 with its private file; published, earning and shared ones stay', async () => {
    if (!dbAvailable) return;
    expect(await prisma.project.findUnique({ where: { id: ids.p3 } })).toBeNull();
    expect(await prisma.media.findUnique({ where: { id: ids.p3File } })).toBeNull();
    expect(s3.deleteObject).toHaveBeenCalledWith(`asset/${ids.me}/${tag}-p3.png`);
    // its chat (I was alone in it) and that chat's attachment went with it
    expect(await prisma.conversation.findUnique({ where: { id: ids.p3Chat } })).toBeNull();
    expect(await prisma.media.findUnique({ where: { id: ids.p3Att } })).toBeNull();
    // the chat of the shared project stays
    expect(await prisma.conversation.findUnique({ where: { id: ids.chat } })).not.toBeNull();
    // the never-published Work goes too: draft chapter, planche and credit with it; its group history goes with it in the same transaction
    expect(await prisma.work.findUnique({ where: { id: ids.w3 } })).toBeNull();
    expect(await prisma.chapter.findUnique({ where: { id: ids.p3Chapter } })).toBeNull();
    expect(await prisma.planche.count({ where: { workId: ids.w3 } })).toBe(0);
    // a Work that was published is never touched
    expect(await prisma.work.findUnique({ where: { id: ids.w4 } })).not.toBeNull();
    // covers: its own went, the one a kept Work still shows survived
    expect(await prisma.media.findUnique({ where: { id: ids.ownCover } })).toBeNull();
    expect(await prisma.media.findUnique({ where: { id: ids.sharedCover } })).not.toBeNull();
  });

  it('a never-published Work something else references keeps its row and credit (P2003 rolled back whole), the drafts go', async () => {
    if (!dbAvailable) return;
    expect(await prisma.project.findUnique({ where: { id: ids.p6 } })).toBeNull();
    expect(await prisma.work.findUnique({ where: { id: ids.w6 } })).not.toBeNull();
    expect(await prisma.workCreator.count({ where: { workId: ids.w6 } })).toBe(1);
    expect(await prisma.chapter.findUnique({ where: { id: ids.p6Chapter } })).toBeNull();
    expect(await prisma.groupEvent.count({ where: { workId: ids.w6, kind: 'project_deleted' } })).toBe(1); // the history stays with the Work
    for (const id of [ids.p4, ids.p5, ids.project]) {
      expect(await prisma.project.findUniqueOrThrow({ where: { id } })).toMatchObject({ deletedAt: null });
    }
  });

  it('applications: my pending one deleted (the call counter follows), my accepted one kept without its samples', async () => {
    if (!dbAvailable) return;
    expect(await prisma.application.findUnique({ where: { id: ids.pendingApp } })).toBeNull();
    expect(await prisma.projectCall.findUniqueOrThrow({ where: { id: ids.openCall } })).toMatchObject({ applicationCount: 0 });
    expect(await prisma.application.findUniqueOrThrow({ where: { id: ids.acceptedApp } })).toMatchObject({ status: 'accepted', sampleUrl: '', message: '' });
    expect(await prisma.applicationAsset.count({ where: { applicationId: ids.acceptedApp } })).toBe(0);
    expect(await prisma.projectCall.findUniqueOrThrow({ where: { id: ids.doneCall } })).toMatchObject({ applicationCount: 1 });
  });
});
