// F-16: Template renderers — one per EmailTemplateKey; called by EmailProcessor.
// Moved from email.processor.ts (was subject+text only); now adds html via wrapHtml.
import { EMAIL_TEMPLATES } from '@encre-et-plume/shared';
import type { EmailTemplateKey } from '@encre-et-plume/shared';
import { esc, wrapHtml, wrapText } from './layout';

// ── Individual renderers (pure, no I/O) ──────────────────────────────────────

export function renderVerificationEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: `Confirmez votre adresse e-mail | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      `Merci pour votre inscription sur Encre & Plume.`,
      `Cliquez sur le lien ci-dessous pour confirmer votre adresse e-mail :`,
      ``,
      params['verifyUrl'] ?? '',
      ``,
      `Ce lien expire dans 24 heures.`,
      ``,
      `À bientôt,`,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

export function renderPasswordResetEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: `Réinitialisation de votre mot de passe | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      `Vous avez demandé la réinitialisation de votre mot de passe sur Encre & Plume.`,
      `Cliquez sur le lien ci-dessous pour choisir un nouveau mot de passe :`,
      ``,
      params['resetUrl'] ?? '',
      ``,
      `Ce lien expire dans 1 heure.`,
      ``,
      `Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail : votre mot de passe reste inchangé.`,
      ``,
      `À bientôt,`,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

export function renderPasswordChangedEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: `Votre mot de passe a été modifié | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      `Votre mot de passe sur Encre & Plume vient d'être modifié.`,
      ``,
      `Si vous n'êtes pas à l'origine de ce changement, contactez-nous immédiatement.`,
      ``,
      `À bientôt,`,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

export function renderWelcomeEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: `Bienvenue sur Encre & Plume !`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      `Bienvenue sur Encre & Plume, la plateforme de création manga en France.`,
      `Vous pouvez dès maintenant compléter votre profil et trouver votre prochain partenaire de création.`,
      ``,
      `À bientôt,`,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

export function renderDataExportReadyEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: `Vos données sont prêtes à télécharger | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      `L'export de vos données est prêt.`,
      `Connectez-vous à votre compte et rendez-vous dans Paramètres > Mes données pour télécharger votre archive.`,
      ``,
      `Le lien de téléchargement est valable quelques minutes.`,
      ``,
      `À bientôt,`,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

export function renderEmailChangeVerificationEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: `Confirmez votre nouvelle adresse e-mail | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      `Vous avez demandé à changer votre adresse e-mail pour ${params['newEmail'] ?? ''}.`,
      `Cliquez sur le lien ci-dessous pour confirmer ce changement :`,
      ``,
      params['verifyUrl'] ?? '',
      ``,
      `Ce lien expire dans 24 heures.`,
      ``,
      `Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail : votre adresse actuelle reste inchangée.`,
      ``,
      `À bientôt,`,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

export function renderEmailChangeNoticeEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: `Votre adresse e-mail a été modifiée | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      `L'adresse e-mail de votre compte Encre & Plume vient d'être changée pour ${params['newEmail'] ?? ''}.`,
      ``,
      `Si vous n'êtes pas à l'origine de ce changement, contactez-nous immédiatement.`,
      ``,
      `À bientôt,`,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

export function renderSupportReplyEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: `Réponse à votre message | Encre & Plume`,
    text: [
      `Bonjour ${params['name'] ?? ''},`,
      ``,
      `Voici la réponse de notre équipe à votre message :`,
      ``,
      params['reply'] ?? '',
      ``,
      `Votre message :`,
      (params['original'] ?? '').split('\n').map((l) => `> ${l}`).join('\n'),
      ``,
      `Pour poursuivre l'échange, écrivez-nous depuis la page Contact.`,
      ``,
      `À bientôt,`,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

export function renderSupportTicketReceivedEmail(params: Record<string, string>): { subject: string; text: string } {
  const contextSummary = params['contextSummary'] ?? '';
  return {
    subject: `[Support] ${params['category'] ?? ''}, ticket ${params['ticketId'] ?? ''}`,
    text: [
      `Nouveau message reçu via le formulaire d'aide & contact.`,
      ``,
      `Catégorie : ${params['category'] ?? ''}`,
      `Nom : ${params['name'] ?? ''}`,
      `Répondre à : ${params['email'] ?? ''}`,
      ``,
      `Message :`,
      params['message'] ?? '',
      ``,
      ...(contextSummary ? [`Contexte technique : ${contextSummary}`, ``] : []),
      `Ticket : ${params['ticketId'] ?? ''}`,
    ].join('\n'),
  };
}

export function renderAccountBannedEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: `Votre compte a été banni | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      `L'équipe d'Encre & Plume a banni votre compte. Vous ne pouvez plus vous connecter, publier ni commenter, et vos contenus publics ne sont plus visibles.`,
      ``,
      `Motif : ${params['reason'] ?? ''}`,
      ``,
      ...(params['appealUrl'] ? [] : [`Si vous pensez qu'il s'agit d'une erreur, répondez à cet e-mail ou écrivez-nous depuis la page d'aide.`, ``]),
      ...appealLine(params),
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

const appealLine = (params: Record<string, string>) =>
  params['appealUrl'] ? [`Si vous contestez cette décision, vous pouvez faire appel (une seule fois) depuis ce lien personnel : ${params['appealUrl']}`, ``] : [];

export function renderAccountWarnedEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: `Avertissement sur votre compte | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      `L'équipe d'Encre & Plume vous adresse un avertissement. Votre compte reste pleinement actif, mais cette décision est conservée dans votre historique.`,
      ``,
      `Motif : ${params['reason'] ?? ''}`,
      ``,
      ...appealLine(params),
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

export function renderAccountSuspendedEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: `Votre compte est suspendu | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      `L'équipe d'Encre & Plume a suspendu votre compte jusqu'au ${params['until'] ?? ''}. Vous pouvez vous connecter et lire, mais pas publier, commenter, écrire ni payer avant cette date.`,
      ``,
      `Motif : ${params['reason'] ?? ''}`,
      ``,
      ...appealLine(params),
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

export function renderSanctionLiftedEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: `Sanction levée | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      `L'équipe d'Encre & Plume a levé la sanction suivante : ${params['level'] ?? ''}. Votre compte n'est plus concerné.`,
      ``,
      ...(params['note'] ? [`Message de l'équipe : ${params['note']}`, ``] : []),
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

export function renderAppealDecidedEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: `Réponse à votre appel | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      `Votre appel a été examiné. Décision : ${params['decision'] ?? ''}. ${params['outcome'] ?? ''} Cette décision est définitive.`,
      ``,
      `Message de l'équipe : ${params['note'] ?? ''}`,
      ``,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

export function renderSupportPageClosedEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: `Votre abonnement de soutien est arrêté | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      params['notice'] ?? '',
      ``,
      `Vous n'avez rien à faire. Vos autres soutiens sont dans « Mes abonnements ».`,
      ``,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

/** MR-7: the receipt, sent when the payment is recorded; the PDF is in « Mes paiements ». */
export function renderPaymentReceiptEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: `Votre reçu ${params['receiptNumber'] ?? ''} | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      `Merci pour votre soutien. Voici le reçu de votre paiement.`,
      ``,
      `Reçu n° ${params['receiptNumber'] ?? ''}`,
      `Date : ${params['date'] ?? ''}`,
      `Description : ${params['description'] ?? ''}`,
      // No VAT is computed on a support payment yet (finance to confirm): the amount paid, never a « TTC » claim.
      `Montant payé : ${params['amount'] ?? ''}`,
      // C. conso L221-13: the waiver of withdrawal confirmed on a durable medium (COUNSEL REVIEW of the wording).
      ...(params['waiver'] ? [``, params['waiver']] : []),
      ``,
      `Le reçu en PDF et vos autres paiements sont dans « Mes paiements » : ${params['paymentsUrl'] ?? ''}`,
      ``,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

/** MR-7: a refund decided or started on one of the person's payments. */
export function renderRefundUpdateEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: `Votre remboursement | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      params['notice'] ?? '',
      ``,
      `Le suivi de vos paiements est dans « Mes paiements ».`,
      ``,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

/** AD-12: an admin change to the person's money (payouts frozen or reactivated, balance adjusted, support cancelled). */
export function renderFinanceNoticeEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: `Un changement sur votre argent | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      params['notice'] ?? '',
      ``,
      `Vos revenus et vos versements sont dans « Revenus », vos paiements dans « Mes paiements ». Une question : écrivez-nous depuis la page d'aide.`,
      ``,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

/** MR-4: a refused renewal; a later attempt is the relance. */
export function renderPaymentFailedEmail(params: Record<string, string>): { subject: string; text: string } {
  const relance = Number(params['attempt'] ?? '1') > 1;
  const page = params['pageTitle'] ? `à « ${params['pageTitle']} » ` : '';
  return {
    subject: relance
      ? `Relance : le paiement de votre soutien n'a toujours pas abouti | Encre & Plume`
      : `Le paiement de votre soutien n'a pas abouti | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      relance
        ? `Nouvel échec : le renouvellement de votre soutien ${page}(${params['amount'] ?? ''}) n'a toujours pas pu être prélevé.`
        : `Le renouvellement de votre soutien ${page}(${params['amount'] ?? ''}) n'a pas pu être prélevé.`,
      ``,
      params['nextAttempt']
        ? `Une nouvelle tentative aura lieu le ${params['nextAttempt']}. Vérifiez d'ici là que votre carte est valide et approvisionnée.`
        : `C'était la dernière tentative : sans paiement, votre soutien prendra fin et ses avantages avec lui.`,
      ``,
      `Votre soutien est dans « Mes abonnements » : ${params['url'] ?? ''}`,
      ``,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

/** MR-6: a payout transferred. */
export function renderPayoutSentEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: `Votre versement de ${params['amount'] ?? ''} est en route | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      `Votre versement de ${params['amount'] ?? ''} est parti. Il arrive en général sur votre compte bancaire sous quelques jours ouvrés.`,
      ``,
      `Le détail de vos versements est dans Revenus, onglet Versements : ${params['url'] ?? ''}`,
      ``,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

/** MR-6: a payout refused (the provider for good, or the bank). */
export function renderPayoutFailedEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: `Votre versement n'a pas abouti | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      params['notice'] ?? '',
      ``,
      `Vos versements : ${params['url'] ?? ''}`,
      ``,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

/** PUB-6 × AD-2: the decision on the person's report; never which measure (it concerns someone else). */
export function renderReportDecidedEmail(params: Record<string, string>): { subject: string; text: string } {
  const report = `votre signalement du ${params['date'] ?? ''} concernant ${params['target'] ?? ''}`;
  return {
    subject: `Votre signalement a été traité | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      params['outcome'] === 'actioned'
        ? `Merci pour ${report}. Notre équipe l'a examiné et a pris les mesures nécessaires. Pour respecter la vie privée de chacun, nous ne détaillons pas ces mesures.`
        : `Merci pour ${report}. Après examen, notre équipe n'a pas relevé de manquement à la charte : le contenu reste en ligne.`,
      ``,
      `Vos signalements nous aident à garder Encre & Plume accueillant pour tout le monde.`,
      ``,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

// ── Engagement (opt-out: EmailProcessor adds the unsubscribe link of each one's category) ─────────────────

/** PUB-1/PUB-4: a new chapter of a work the person follows. */
export function renderNewChapterEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: `Nouveau chapitre : ${params['workTitle'] ?? ''} | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      `« ${params['workTitle'] ?? ''} » vient de publier : ${params['chapter'] ?? ''}.`,
      ``,
      `Lire maintenant : ${params['url'] ?? ''}`,
      ``,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

/** MC-5: someone applied to the person's call. */
export function renderApplicationReceivedEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: `Nouvelle candidature : ${params['callTitle'] ?? ''} | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      `${params['applicantName'] ?? ''} a candidaté à votre appel « ${params['callTitle'] ?? ''} ».`,
      ``,
      `Découvrir sa candidature et y répondre : ${params['url'] ?? ''}`,
      ``,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

/** MC-3: someone proposes to collaborate (on a project, or in general). */
export function renderInvitationReceivedEmail(params: Record<string, string>): { subject: string; text: string } {
  const on = params['projectTitle'] ? ` sur « ${params['projectTitle']} »` : '';
  return {
    subject: `${params['senderName'] ?? ''} vous propose de collaborer | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      `${params['senderName'] ?? ''} vous propose de collaborer${on}.`,
      ``,
      `Voir la proposition et y répondre : ${params['url'] ?? ''}`,
      ``,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

/** MC-6/MC-7: the call owner's answer to the person's application. */
export function renderApplicationAnsweredEmail(params: Record<string, string>): { subject: string; text: string } {
  const accepted = params['decision'] === 'accepted';
  return {
    subject: accepted ? `Votre candidature est acceptée | Encre & Plume` : `Réponse à votre candidature | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      accepted
        ? `Bonne nouvelle : votre candidature à « ${params['callTitle'] ?? ''} » est acceptée. Vous êtes maintenant en contact avec la personne qui a publié l'appel.`
        : `Votre candidature à « ${params['callTitle'] ?? ''} » n'a pas été retenue. D'autres appels vous attendent sur Encre & Plume.`,
      ``,
      `Vos candidatures : ${params['url'] ?? ''}`,
      ``,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

/** MR-1/MR-3: a new supporter or a donation (the in-app sentence). */
export function renderSupportReceivedEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: params['kind'] === 'donation' ? `Vous avez reçu un don | Encre & Plume` : `Vous avez un nouveau soutien | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      `${params['notice'] ?? ''}.`,
      ``,
      `Le détail est dans vos revenus : ${params['url'] ?? ''}`,
      ``,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

/** F-16: the weekly digest (only unread notices that had no e-mail of their own). */
export function renderActivityDigestEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: `Votre semaine sur Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      `Voici ce qui vous attend sur Encre & Plume depuis la semaine dernière :`,
      ``,
      params['summary'] ?? '',
      ``,
      `Tout voir dans vos notifications : ${params['url'] ?? ''}`,
      ``,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

export function renderAccountUnbannedEmail(params: Record<string, string>): { subject: string; text: string } {
  return {
    subject: `Votre compte est de nouveau actif | Encre & Plume`,
    text: [
      `Bonjour ${params['displayName'] ?? ''},`,
      ``,
      `Votre compte Encre & Plume est de nouveau actif : vous pouvez vous reconnecter. Vos contenus masqués lors de la suspension sont rétablis, sauf ceux que l'équipe éditoriale a retirés pour une autre raison.`,
      ``,
      `L'équipe Encre & Plume`,
    ].join('\n'),
  };
}

// ── html helper ───────────────────────────────────────────────────────────────

/** Convert newline-delimited plain text to simple HTML paragraphs (e-mail-safe). Escaped: names and titles are user content. */
function textToHtml(text: string): string {
  return esc(text)
    .split('\n\n')
    .map((para) => `<p style="margin:0 0 12px 0;">${para.replace(/\n/g, '<br>')}</p>`)
    .join('\n');
}

// ── Dispatcher ────────────────────────────────────────────────────────────────

/**
 * Render any catalog template into { subject, html, text }.
 * Called by EmailProcessor — rendering happens in the worker, not in EmailService.send().
 */
export function renderEmail(
  template: EmailTemplateKey,
  params: Record<string, string>,
): { subject: string; html: string; text: string } {
  const entry = EMAIL_TEMPLATES[template];
  const mandatory = entry?.mandatory ?? true;

  let raw: { subject: string; text: string };
  switch (template) {
    case 'password_reset':
      raw = renderPasswordResetEmail(params);
      break;
    case 'password_changed':
      raw = renderPasswordChangedEmail(params);
      break;
    case 'welcome':
      raw = renderWelcomeEmail(params);
      break;
    case 'data_export_ready': // F-14
      raw = renderDataExportReadyEmail(params);
      break;
    case 'email_change_verification': // F-18
      raw = renderEmailChangeVerificationEmail(params);
      break;
    case 'email_change_notice': // F-18
      raw = renderEmailChangeNoticeEmail(params);
      break;
    case 'support_ticket_received': // F-21
      raw = renderSupportTicketReceivedEmail(params);
      break;
    case 'support_reply': // AD-14
      raw = renderSupportReplyEmail(params);
      break;
    case 'account_banned': // AD-6
      raw = renderAccountBannedEmail(params);
      break;
    case 'account_unbanned': // AD-6
      raw = renderAccountUnbannedEmail(params);
      break;
    case 'account_warned': // AD-13
      raw = renderAccountWarnedEmail(params);
      break;
    case 'account_suspended': // AD-13
      raw = renderAccountSuspendedEmail(params);
      break;
    case 'sanction_lifted': // AD-13
      raw = renderSanctionLiftedEmail(params);
      break;
    case 'appeal_decided': // AD-13
      raw = renderAppealDecidedEmail(params);
      break;
    case 'support_page_closed': // MR-6 × F-14
      raw = renderSupportPageClosedEmail(params);
      break;
    case 'payment_receipt': // MR-7
      raw = renderPaymentReceiptEmail(params);
      break;
    case 'refund_update': // MR-7
      raw = renderRefundUpdateEmail(params);
      break;
    case 'finance_notice': // AD-12
      raw = renderFinanceNoticeEmail(params);
      break;
    case 'payment_failed': // MR-4
      raw = renderPaymentFailedEmail(params);
      break;
    case 'payout_sent': // MR-6
      raw = renderPayoutSentEmail(params);
      break;
    case 'payout_failed': // MR-6
      raw = renderPayoutFailedEmail(params);
      break;
    case 'report_decided': // PUB-6 × AD-2
      raw = renderReportDecidedEmail(params);
      break;
    case 'new_chapter': // PUB-1/PUB-4
      raw = renderNewChapterEmail(params);
      break;
    case 'application_received': // MC-5
      raw = renderApplicationReceivedEmail(params);
      break;
    case 'invitation_received': // MC-3
      raw = renderInvitationReceivedEmail(params);
      break;
    case 'application_answered': // MC-6/MC-7
      raw = renderApplicationAnsweredEmail(params);
      break;
    case 'support_received': // MR-1/MR-3
      raw = renderSupportReceivedEmail(params);
      break;
    case 'activity_digest': // F-16
      raw = renderActivityDigestEmail(params);
      break;
    default:
      raw = renderVerificationEmail(params);
      break;
  }

  const unsubscribeUrl = !mandatory ? params['unsubscribeUrl'] : undefined;
  const html = wrapHtml({ title: raw.subject, bodyHtml: textToHtml(raw.text), mandatory, unsubscribeUrl });

  return { subject: raw.subject, html, text: wrapText(raw.text, unsubscribeUrl) };
}
