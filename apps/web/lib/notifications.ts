import type { ComponentType, CSSProperties } from 'react';
import type { NotifType, NotificationItem } from '@encre-et-plume/shared';
import { CheckIcon, DiamondIcon, FileTextIcon, FlagIcon, GearIcon, HeartIcon, MailIcon, PenIcon, StarIcon, UserIcon, WarningIcon } from '../components/icons';

// French label composer per notification type (single source of truth on web)
export const NOTIF_LABEL: Record<NotifType, (name: string) => string> = {
  message:          (n) => `${n} vous a envoyé un message`,
  application:      (n) => `${n} a postulé à votre projet`,
  report:           ()  => 'Nouveau signalement à traiter',
  invitation:       (n) => `${n} vous invite à collaborer`,
  project_activity: (n) => `${n} a mis à jour le projet`,
  release:          ()  => 'Nouveau chapitre disponible',
  like:             (n) => `${n} a aimé votre planche`,
  comment:          (n) => `${n} a commenté votre œuvre`,
  // MC-7: the call owner decided on the applicant's candidature
  application_accepted: (n) => `${n} a accepté votre candidature`,
  application_rejected: (n) => `${n} n'a pas retenu votre candidature`,
  // MC-8: connection request lifecycle
  connection_request:  (n) => `${n} souhaite se connecter avec vous`,
  connection_accepted: (n) => `${n} a accepté votre demande de connexion`,
  // F-14: system notification (e.g. export ready)
  system:           ()  => 'Notification système',
  // MC-12: the group creator removed you from a group
  group_removed:    (n) => `Vous ne faites plus partie d'un groupe de ${n}`,
  // CS-2: mentioned via @name in a card comment (fallback when message override is absent)
  mention:          (n) => `${n} vous mentionne dans un commentaire`,
  // MR-1: a new supporter (the server's message names the work and the tier)
  support:          (n) => `${n} vous soutient`,
  contest:          ()  => 'Votre participation au concours a bien été reçue',
  // PUB-3: new review (fallback when the message override is absent)
  review:           (n) => `${n} a laissé un avis sur votre œuvre`,
  editor_verification: () => 'Votre demande de vérification de compte éditeur a été traitée',
  // PE-4: fallbacks; the server names the house (to the talent) or the talent (to the editor) per move
  contract:         (n) => `${n} vous propose un contrat`,
  contract_reply:   (n) => `${n} a répondu à votre proposition de contrat`,
  // AD-4: fallback when the message override (with the title and the motif) is absent
  moderation:       () => "L'équipe éditoriale a modéré l'un de vos contenus",
  // MR-3: a one-off donation (the server's message names the amount and the work)
  donation:         (n) => `${n} vous a fait un don`,
  contest_jury:     () => 'Vous faites partie du jury d\'un concours',
  article_review:   () => 'Votre article a été examiné', // AD-8 (the server message carries the decision)
  contest_review:   () => 'Votre concours a été examiné', // AD-9 (the server message carries the decision)
  sanction:         () => 'Une décision de modération concerne votre compte', // AD-13 (the server message is the real copy)
  payout:           () => 'Un virement vers votre compte bancaire a été refusé', // MR-6 (the server message names the amount)
  report_outcome:   () => 'Votre signalement a été examiné', // AD-2 (the server message carries the decision)
  message_removed:  () => "L'équipe éditoriale a retiré l'un de vos messages", // MC-10 × AD-5 (the server message has the motif)
  payment:          () => "Du nouveau sur le remboursement de l'un de vos paiements", // MR-7 (the server message says which and how much)
};

// Icon component per notification type (SVG icon set — no emojis in the UI). Redesign P9 glyphs:
// ✉ invitations/messages, ♥ reactions, ◆ candidatures + sorties, ✎ project work, ⚙ system.
export const NOTIF_ICON: Record<NotifType, ComponentType<{ size?: number; style?: CSSProperties }>> = {
  message:          MailIcon,
  application:      PenIcon,
  report:           WarningIcon,
  invitation:       MailIcon,
  project_activity: PenIcon,
  release:          DiamondIcon,
  like:             HeartIcon,
  comment:          PenIcon,
  application_accepted: DiamondIcon,
  application_rejected: DiamondIcon,
  // MC-8: connection lifecycle
  connection_request:  UserIcon,
  connection_accepted: CheckIcon,
  system:           GearIcon,
  // MC-12: kicked from a group
  group_removed:    UserIcon,
  // CS-2: comment mention
  mention:          PenIcon,
  // MR-1: new supporter (« ★ Soutenir »)
  support:          StarIcon,
  contest:          StarIcon,
  review:           PenIcon,
  editor_verification: PenIcon,
  contract:         FileTextIcon,
  contract_reply:   FileTextIcon,
  moderation:       WarningIcon,
  donation:         StarIcon, // MR-3: « Soutien libre »
  contest_jury:     StarIcon,
  article_review:   FileTextIcon, // AD-8
  contest_review:   StarIcon, // AD-9
  sanction:         WarningIcon, // AD-13
  payout:           WarningIcon, // MR-6: a refused bank transfer
  report_outcome:   FlagIcon, // AD-2
  message_removed:  WarningIcon, // MC-10 × AD-5
  payment:          FileTextIcon, // MR-7: a refund of one of your payments (« Mes paiements », the receipts)
};

// ponytail: closest existing route per type until target surfaces are built (MC-7, MC-9, etc.)
export const NOTIF_HREF: Record<NotifType, string> = {
  message:          '/contacts',
  application:      '/candidatures-recues',
  report:           '/admin',
  invitation:       '/invitations',
  project_activity: '/projets',
  release:          '/lire',
  like:             '/notifications',
  comment:          '/notifications',
  // MC-7: decision on the applicant's candidature → their own "Mes candidatures"
  application_accepted: '/mes-candidatures',
  application_rejected: '/mes-candidatures',
  // MC-8: both connection notifications route to the contacts page
  connection_request:  '/contacts',
  connection_accepted: '/contacts',
  // F-14: system (export ready) → parametres for download link
  system:           '/parametres',
  // ponytail: MC-12 — the group no longer exists for the removed user, so there's no target
  // surface; route home. Change when a "left groups" archive surface exists.
  group_removed:    '/',
  // CS-2: mention lives in a project card — route to the projects surface (same as project_activity)
  mention:          '/projets',
  // ponytail: MR-1 — no supporter roster yet (MR-4 « Abonnés du projet »); point there when it exists.
  support:          '/notifications',
  contest:          '/concours',
  review:           '/notifications',
  editor_verification: '/espace-editeur',
  contract:         '/contrats',
  contract_reply:   '/espace-editeur/contrats',
  // AD-4: the refId does not say work or illustration; the creators keep their content in their projects.
  moderation:       '/projets',
  donation:         '/revenus/dons', // MR-3: the creator's « Dons » tab
  contest_jury:     '/concours',
  article_review:   '/espace-editeur/actualites', // AD-8
  contest_review:   '/espace-editeur/concours', // AD-9
  sanction:         '/sanctions', // AD-13
  payout:           '/revenus/versements', // MR-6
  report_outcome:   '/notifications', // AD-2: the decision is the whole message, there is no report page for members
  message_removed:  '/contact', // MC-10 × AD-5: where to contest the removal
  payment:          '/mes-paiements', // MR-7
};

export function notificationHref(type: NotifType, refId: string | null): string {
  // CS-24 — `refId` is a bare uuid and cannot say which producer wrote it (CS-2's card fan-out stores
  // the PROJECT id in the same column), so every project_activity notification that carries one goes
  // through the resolver route. It asks the API what the id is and FAILS CLOSED to /projets — the
  // exact destination those notifications have today — when it is not a correction.
  if (type === 'project_activity' && refId) return `/revision/c/${refId}`;
  if (type === 'contest' && refId) return `/concours/${refId}`;
  if (type === 'article_review' && refId) return `/espace-editeur/actualites/${refId}`; // AD-8: the editor's own article
  if (type === 'contest_review' && refId) return `/espace-editeur/concours/${refId}`; // AD-9: the editor's own contest
  if (type === 'contest_jury' && refId) return `/concours/${refId}/jury`; // AD-9: the judging view
  return NOTIF_HREF[type];
}

// CS-2 (B6/F7): prefer the server's per-notification copy override; fall back to the per-type map.
export function notificationLabel(item: NotificationItem): string {
  if (item.message) return item.message;
  const sourceName = item.sourceUser?.displayName ?? 'Quelqu\'un';
  return NOTIF_LABEL[item.type](sourceName);
}

// Simple French relative time (no Intl.RelativeTimeFormat needed)
export function relativeTime(isoStr: string): string {
  const diff = Date.now() - new Date(isoStr).getTime();
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return 'à l\'instant';
  const minutes = Math.floor(diff / 60000);
  if (minutes < 60) return `il y a ${minutes} min`;
  const hours = Math.floor(diff / 3600000);
  if (hours < 24) return `il y a ${hours} h`;
  const days = Math.floor(diff / 86400000);
  if (days === 1) return 'hier';
  return `il y a ${days} j`;
}
