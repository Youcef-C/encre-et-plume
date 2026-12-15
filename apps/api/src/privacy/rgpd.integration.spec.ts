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
import { dbUnreachable } from '../prisma/db-gate';

process.env['DATABASE_URL'] = (
  process.env['DIRECT_DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5436/encre_et_plume?schema=public'
).replace('localhost:5433', 'localhost:5436');

const prisma = new PrismaClient();
const erasureQueue = { enqueue: jest.fn().mockResolvedValue(undefined) }; // CS-11: the editors' void notices
let dbAvailable = false;
const tag = randomUUID().slice(0, 8);
const NAME = `Yuki Moreau ${tag}`; // the erased person
const OTHER = `Léa Martin ${tag}`;

// Everything the fixture creates, for the assertions and the cleanup.
const ids: Record<string, string> = {};
let myLog: string[] = []; // AD-10: my action log rows (the erasure nulls their actor)
let zip: JSZip;

const archive = { createPrivateArchive: jest.fn().mockResolvedValue({ mediaId: null }) };
// The real MediaService decides which rows go; only the S3 calls are faked (and recorded).
const s3 = { deleteObject: jest.fn().mockResolvedValue(undefined), presignGet: jest.fn(async (key: string) => `https://signed/${key}`) };
let media: MediaService;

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
      { workId: work2.id, accountId: me.id, role: 'dessinateur' },
      { workId: work2.id, accountId: other.id, role: 'scenariste', order: 1 },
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
  const sub = await prisma.subscription.create({ data: { supporterId: me.id, scope: 'profile', scopeId: other.id, tierId: tier.id, status: 'active', startedAt: new Date() } });
  const donation = await prisma.donation.create({ data: { donorId: me.id, scope: 'profile', scopeId: other.id, amountCents: 500, message: 'Bravo Léa, signé Yuki', status: 'paid', paidAt: new Date() } });
  const split = await prisma.revenueSplit.create({ data: { scope: 'profile', scopeId: me.id, version: 1, shares: [{ accountId: me.id, pct: 100 }] } });
  const splitOther = await prisma.revenueSplit.create({ data: { scope: 'profile', scopeId: other.id, version: 1, shares: [{ accountId: other.id, pct: 100 }] } });
  const earning = await prisma.earning.create({ data: { kind: 'donation', scope: 'profile', scopeId: me.id, amountCents: 1000, earnedAt: new Date(), providerRef: `rgpd_in_${tag}`, splitId: split.id } });
  const otherEarning = await prisma.earning.create({ data: { kind: 'donation', scope: 'profile', scopeId: other.id, amountCents: 500, earnedAt: new Date(), providerRef: `rgpd_don_${tag}`, splitId: splitOther.id, donationId: donation.id } });
  Object.assign(ids, { tier: tier.id, sub: sub.id, donation: donation.id, split: split.id, splitOther: splitOther.id, earning: earning.id, otherEarning: otherEarning.id });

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
  const deletion = new ProjectDeletionService(prisma as never, { create: jest.fn().mockResolvedValue(null) } as never);
  const eraser = new AccountErasureProcessor(prisma as never, media, deletion, erasureQueue as never);
  await eraser.process({ accountId: me.id }, {} as never);
});

afterAll(async () => {
  if (dbAvailable && ids.me) {
    const accounts = [ids.me, ids.other, ids.staff];
    const works = [ids.work, ids.work2, ids.w3, ids.w4, ids.w5, ids.w6];
    await prisma.conversation.deleteMany({ where: { id: { in: [ids.dm, ids.salon, ids.chat, ids.p3Chat] } } }); // participants, messages, likes cascade
    await prisma.projectCall.deleteMany({ where: { id: { in: [ids.openCall, ids.doneCall] } } }); // applications cascade
    await prisma.earning.deleteMany({ where: { id: ids.p5Earning } });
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
    await prisma.donation.deleteMany({ where: { id: ids.donation } });
    await prisma.subscription.deleteMany({ where: { id: ids.sub } });
    await prisma.supportTier.deleteMany({ where: { id: ids.tier } });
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
    expect(await read('subscriptions.json')).toEqual([expect.objectContaining({ id: ids.sub, status: 'active', tier: { name: 'Mécène', priceCents: 500 } })]);
    expect(await read('donations.json')).toEqual([expect.objectContaining({ id: ids.donation, amountCents: 500, message: 'Bravo Léa, signé Yuki', status: 'paid' })]);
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

  it('contests: my vote gone, my running entry withdrawn, my entry in published results kept; others intact', async () => {
    if (!dbAvailable) return;
    expect(await prisma.contestVote.count({ where: { voterId: ids.me } })).toBe(0);
    expect(await prisma.contestEntry.findUnique({ where: { id: ids.myEntryOpen } })).toBeNull();
    expect(await prisma.contestEntry.findUniqueOrThrow({ where: { id: ids.myEntryClosed } })).toMatchObject({ rank: 1 });
    expect(await prisma.contestEntry.findUnique({ where: { id: ids.otherEntry } })).not.toBeNull();
  });

  it('money and credits untouched (accounting + droit de paternité); only the donation message erased', async () => {
    if (!dbAvailable) return;
    expect(await prisma.donation.findUniqueOrThrow({ where: { id: ids.donation } })).toMatchObject({ message: null, amountCents: 500, status: 'paid', donorId: ids.me });
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: ids.sub } })).toMatchObject({ status: 'active', supporterId: ids.me });
    expect(await prisma.earning.findUniqueOrThrow({ where: { id: ids.earning } })).toMatchObject({ amountCents: 1000, splitId: ids.split });
    expect((await prisma.revenueSplit.findUniqueOrThrow({ where: { id: ids.split } })).shares).toEqual([{ accountId: ids.me, pct: 100 }]);
    // CS-11: the record is KEPT, but the open proposal addressed to me (bound to no title: nobody else can sign) is closed
    // as VOID at the source, as the platform's act, and the editor is told without my name.
    expect(await prisma.contractProposal.findUniqueOrThrow({ where: { id: ids.contract } })).toMatchObject({ talentId: ids.me, message: 'Ravis de vous lire', status: 'void' });
    const events = await prisma.contractEvent.findMany({ where: { contractId: ids.contract }, orderBy: { at: 'asc' } });
    expect(events.map((e) => [e.status, e.actorId, e.reason])).toEqual([['proposed', ids.other, null], ['void', null, 'account_erased']]);
    expect(erasureQueue.enqueue).toHaveBeenCalledWith('notifications-fanout', 'contract-void', { recipientId: ids.other, type: 'contract_reply', refId: ids.contract, message: 'Proposition close : compte supprimé' }, { idempotencyKey: `contract-void-${ids.contract}` });
    // AD-10: nobody's action (no actor), so no action-log row for the void.
    expect(await prisma.userActionLog.count({ where: { targetId: ids.contract, action: 'contract_status', metadata: { path: ['status'], equals: 'void' } } })).toBe(0);
    expect(await prisma.workCreator.count({ where: { workId: ids.work2, accountId: ids.me } })).toBe(1);
  });

  it('a notification that baked my name keeps its slot but loses the name', async () => {
    if (!dbAvailable) return;
    expect(await prisma.notification.findUniqueOrThrow({ where: { id: ids.notif } })).toMatchObject({ sourceUserId: null, message: null, type: 'donation' });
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
