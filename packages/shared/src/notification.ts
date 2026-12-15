// Shared notification contracts for F-5 (notifications & unread badges).

export type NotifType =
  | 'message'
  | 'application'
  | 'report'
  | 'invitation'
  | 'project_activity'
  | 'release'
  | 'like'
  | 'comment'
  | 'system' // F-14: system notifications (data export ready, etc.)
  | 'application_accepted' // MC-7: the call owner accepted the applicant's candidature
  | 'application_rejected' // MC-7: the call owner did not retain the applicant's candidature
  | 'connection_request' // MC-8: someone sent a connection request ("souhaite se connecter")
  | 'connection_accepted' // MC-8: the recipient accepted the connection request
  | 'group_removed' // MC-12: the group creator removed you from a group
  | 'mention' // CS-2: mentioned via @name in a card comment
  | 'support' // MR-1: someone started supporting your work / profile
  | 'contest' // PUB-7: contest entry received
  | 'review' // PUB-3: a new review on your work
  | 'editor_verification' // AD-3: decision on your editor-account verification
  | 'moderation' // AD-4: your work or illustration was revoked or restored
  | 'contract' // PE-4: an editor proposed you a contract, or moved a proposal addressed to you
  | 'contract_reply' // PE-4: the talent answered your contract proposal (negotiation, signed, declined)
  | 'donation' // MR-3: someone sent you a one-off donation
  | 'contest_jury' // AD-9: you were appointed to a contest's jury
  | 'article_review' // AD-8: an admin approved or refused your contest article
  | 'contest_review' // AD-9: the staff approved or refused your contest
  | 'sanction' // AD-13: a sanction or an appeal decision on your account
  | 'payout' // MR-6: the bank refused one of your payouts
  | 'report_outcome' // AD-2: the decision on a report you filed (the decision only)
  | 'message_removed' // MC-10 × AD-5: the editorial staff removed one of your messages
  | 'payment'; // MR-7: a refund of one of your payments (decision, or refunded)

export type NotifArea = 'messages' | 'demandes' | 'signalements' | 'autres';

export interface NotificationSource {
  displayName: string;
  /** Account.profileSlug */
  slug: string;
  avatar: string | null;
}

/** GET /notifications item. */
export interface NotificationItem {
  id: string;
  type: NotifType;
  /** Server-derived from type via AREA_BY_TYPE map. */
  area: NotifArea;
  refId: string | null;
  sourceUser: NotificationSource | null;
  /** CS-2: per-notification copy override; null → FE resolves copy from the type map. */
  message: string | null;
  /** ISO 8601 string. */
  createdAt: string;
  /** null = unread. ISO 8601 string when read. */
  readAt: string | null;
}

/** GET /notifications/unread-counts. signalements is 0 unless requester is admin/maintainer. */
export interface UnreadCounts {
  total: number;
  messages: number;
  demandes: number;
  signalements: number;
}

/** POST /notifications/read-all response. */
export interface MarkAllReadResponse {
  updated: number;
}
