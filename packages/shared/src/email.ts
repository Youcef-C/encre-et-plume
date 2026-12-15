// F-16: Transactional e-mail catalog & shared contracts.

export type EmailGroup = 'compte' | 'argent' | 'moderation' | 'engagement';

/**
 * All transactional e-mail template keys.
 * Compte group (this round); Argent/Modération/Engagement keys added with their feature stories.
 */
export type EmailTemplateKey =
  | 'email_verification'
  | 'password_reset'
  | 'password_changed'
  | 'welcome'
  | 'data_export_ready'      // F-14: notifies when a data export archive is ready
  | 'email_change_verification' // F-18: sent to new address during email-change flow
  | 'email_change_notice'    // F-18: sent to old address after email-change commits
  | 'support_ticket_received' // F-21: notifies the staff inbox of a new support ticket
  | 'support_reply' // AD-14: a staff reply to the person who wrote to the support
  | 'account_banned' // AD-6
  | 'account_unbanned' // AD-6
  | 'account_warned' // AD-13
  | 'account_suspended' // AD-13
  | 'sanction_lifted' // AD-13
  | 'appeal_decided' // AD-13
  | 'support_page_closed' // MR-6 × F-14: an erasure closed a page the person supported
  | 'payment_receipt' // MR-7: the receipt of a payment, sent when it is paid
  | 'refund_update' // MR-7: a refund of one of the person's payments (the decision, or a refund started)
  | 'finance_notice'; // AD-12: an admin change to the person's money (payouts frozen or reactivated, balance adjusted, support cancelled)

export interface EmailCatalogEntry {
  key: EmailTemplateKey;
  group: EmailGroup;
  mandatory: boolean;
}

/**
 * Catalog — ground truth for validate+dispatch in EmailService.send().
 * Argent/Modération/Engagement entries land with their stories (YAGNI — no pre-add).
 */
export const EMAIL_TEMPLATES: Record<EmailTemplateKey, EmailCatalogEntry> = {
  email_verification: { key: 'email_verification', group: 'compte', mandatory: true },
  password_reset: { key: 'password_reset', group: 'compte', mandatory: true },
  password_changed: { key: 'password_changed', group: 'compte', mandatory: true },
  welcome: { key: 'welcome', group: 'compte', mandatory: true },
  data_export_ready: { key: 'data_export_ready', group: 'compte', mandatory: true }, // F-14
  email_change_verification: { key: 'email_change_verification', group: 'compte', mandatory: true }, // F-18
  email_change_notice: { key: 'email_change_notice', group: 'compte', mandatory: true }, // F-18
  support_ticket_received: { key: 'support_ticket_received', group: 'compte', mandatory: true }, // F-21 (staff inbox → skips F-15 preference check)
  support_reply: { key: 'support_reply', group: 'compte', mandatory: true }, // AD-14 (an answer to the person's own request)
  account_banned: { key: 'account_banned', group: 'moderation', mandatory: true }, // AD-6
  account_unbanned: { key: 'account_unbanned', group: 'moderation', mandatory: true }, // AD-6
  account_warned: { key: 'account_warned', group: 'moderation', mandatory: true }, // AD-13
  account_suspended: { key: 'account_suspended', group: 'moderation', mandatory: true }, // AD-13
  sanction_lifted: { key: 'sanction_lifted', group: 'moderation', mandatory: true }, // AD-13
  appeal_decided: { key: 'appeal_decided', group: 'moderation', mandatory: true }, // AD-13
  // MR-6 × F-14: a subscription stopped by an erasure (money: the person must know no further charge comes).
  support_page_closed: { key: 'support_page_closed', group: 'argent', mandatory: true },
  // MR-7: proof of payment and the outcome of a refund are owed to the payer, never opted out of.
  payment_receipt: { key: 'payment_receipt', group: 'argent', mandatory: true },
  refund_update: { key: 'refund_update', group: 'argent', mandatory: true },
  // AD-12: nothing consequential to someone's money is silent.
  finance_notice: { key: 'finance_notice', group: 'argent', mandatory: true },
};

// ── Per-template typed payload shapes ────────────────────────────────────────

export interface WelcomeEmailData {
  displayName: string;
}

export interface VerificationEmailData {
  displayName: string;
  verifyUrl: string;
}

export interface PasswordResetEmailData {
  displayName: string;
  resetUrl: string;
}

export interface PasswordChangedEmailData {
  displayName: string;
}

export interface DataExportReadyEmailData {
  displayName: string;
}

export interface EmailChangeVerificationEmailData {
  displayName: string;
  verifyUrl: string;
  newEmail: string;
}

export interface EmailChangeNoticeEmailData {
  displayName: string;
  newEmail: string;
}

export interface SupportTicketReceivedEmailData {
  ticketId: string;
  category: string;
  name: string;
  email: string;
  message: string;
  /** Pre-joined "url: … / UA: … / requestId: …" (or '') — keeps params Record<string,string>. */
  contextSummary: string;
}

/** AD-14: the staff answer; `original` is the person's own message, quoted. */
export interface SupportReplyEmailData {
  name: string;
  reply: string;
  original: string;
}

export interface AccountBannedEmailData {
  displayName: string;
  reason: string;
  /** AD-13: signed one-time link to the appeal page (a banned person has no session). */
  appealUrl?: string;
}

/** AD-13: warning or suspension notice; `until` is a pre-formatted French date (suspension only). */
export interface AccountSanctionEmailData {
  displayName: string;
  reason: string;
  until?: string;
  appealUrl?: string;
}

/** AD-13: an early lift (suspension or warning withdrawn) with the staff motif. */
export interface SanctionLiftedEmailData {
  displayName: string;
  level: string;
  note?: string;
}

/** AD-13: the ruling on an appeal; `decision` is the French label, `outcome` a one-line consequence. */
export interface AppealDecidedEmailData {
  displayName: string;
  decision: string;
  outcome: string;
  note: string;
}

/** MR-6 × F-14: `notice` is the in-app sentence (which page, the amount, no further charge). */
export interface SupportPageClosedEmailData {
  displayName: string;
  notice: string;
}

/** MR-7: the receipt's own lines, pre-formatted in French (number, date, what it paid for, the amount paid: no VAT is computed yet). */
export interface PaymentReceiptEmailData {
  displayName: string;
  receiptNumber: string;
  date: string;
  description: string;
  amount: string;
  /** « Mes paiements », where the PDF is downloaded. */
  paymentsUrl: string;
  /**
   * A subscription charge: the confirmation, on this durable medium, of the express request for immediate access and of the
   * acknowledged loss of the right of withdrawal (C. conso L221-13, L221-28 13°), with its date. Absent for a gift.
   */
  waiver?: string;
}

/** MR-7: `notice` is the in-app sentence (the decision and the amount, or why it is refunded). */
export interface RefundUpdateEmailData {
  displayName: string;
  notice: string;
}

export interface AccountUnbannedEmailData {
  displayName: string;
}

/**
 * Map from EmailTemplateKey → its typed params.
 * Used by EmailService.send<K>(template: K, to, data: EmailDataByTemplate[K]).
 */
export type EmailDataByTemplate = {
  email_verification: VerificationEmailData;
  password_reset: PasswordResetEmailData;
  password_changed: PasswordChangedEmailData;
  welcome: WelcomeEmailData;
  data_export_ready: DataExportReadyEmailData; // F-14
  email_change_verification: EmailChangeVerificationEmailData; // F-18
  email_change_notice: EmailChangeNoticeEmailData; // F-18
  support_ticket_received: SupportTicketReceivedEmailData; // F-21
  support_reply: SupportReplyEmailData; // AD-14
  account_banned: AccountBannedEmailData; // AD-6
  account_unbanned: AccountUnbannedEmailData; // AD-6
  account_warned: AccountSanctionEmailData; // AD-13
  account_suspended: AccountSanctionEmailData; // AD-13
  sanction_lifted: SanctionLiftedEmailData; // AD-13
  appeal_decided: AppealDecidedEmailData; // AD-13
  support_page_closed: SupportPageClosedEmailData; // MR-6 × F-14
  payment_receipt: PaymentReceiptEmailData; // MR-7
  refund_update: RefundUpdateEmailData; // MR-7
  finance_notice: RefundUpdateEmailData; // AD-12 (the same shape: a name and the notice)
};
