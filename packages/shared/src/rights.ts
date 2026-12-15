// CS-11: the group's rights & licence agreement (« Droits & licence » in Gérer le groupe). Who owns the IP, what
// the platform may do with the work, and each member's explicit, versioned acceptance. It governs EXPLOITATION
// only: attribution (the droit de paternité, CPI L121-1) is never part of it and can never be traded away.

export const RIGHTS_OWNERSHIP_MODELS = ['equal', 'by_revenue_share', 'sole'] as const;
export type RightsOwnershipModel = (typeof RIGHTS_OWNERSHIP_MODELS)[number];
export const RIGHTS_OWNERSHIP_LABEL: Record<RightsOwnershipModel, string> = {
  equal: 'Copropriété à parts égales',
  by_revenue_share: 'Copropriété selon les parts de revenus',
  sole: 'Propriétaire unique',
};

/** The licence clauses, fixed vocabulary, in display order. `publication` is always granted (non-removable). */
export const RIGHTS_CLAUSES = ['publication', 'promotion', 'concours', 'espace_editeurs'] as const;
export type RightsClause = (typeof RIGHTS_CLAUSES)[number];
export type RightsClauses = Record<RightsClause, boolean>;
export const RIGHTS_CLAUSE_LABEL: Record<RightsClause, string> = {
  publication: 'Publication sur Encre & Plume',
  promotion: 'Extraits pour la promotion',
  concours: 'Participation aux concours',
  espace_editeurs: "Visibilité dans l'espace éditeurs",
};
/** What an unset agreement proposes: what the platform does by default today. */
export const RIGHTS_DEFAULT_CLAUSES: RightsClauses = { publication: true, promotion: true, concours: true, espace_editeurs: true };
export const RIGHTS_NOTES_MAX = 2000;

export interface RightsAgreementDto {
  version: number;
  ownershipModel: RightsOwnershipModel;
  soleOwner: { accountId: string; name: string } | null;
  clauses: RightsClauses;
  notes: string | null;
  /** When this version was written, and by whom. */
  updatedAt: string;
  updatedBy: string;
}

/** One rights-holder's consent to the version in force: a current member, or a former co-author (still credited, so
 *  still a rights-holder: CPI L113-3). */
export interface RightsMemberDto {
  accountId: string;
  name: string;
  avatar: string | null;
  /** null = « En attente » (or « Non requis » when `required` is false). */
  acceptedAt: string | null;
  /** Left or was removed from the group; keeps the credit and the rights. */
  former: boolean;
  /** A former co-author's consent is not needed for a version that only grants more than what they accepted. */
  required: boolean;
  /** CS-11 (owner 2026-12-15): the account was deleted. Still a part owner (they worked on it), named « Utilisateur
   *  supprimé »; never asked to consent (`required` false), a consent given before stays on the record. */
  erased?: boolean;
}

/** GET /projects/{slug}/rights (also returned by the PATCH and the consent). */
export interface RightsResponse {
  /** null = no agreement yet: the FE proposes RIGHTS_DEFAULT_CLAUSES. */
  agreement: RightsAgreementDto | null;
  members: RightsMemberDto[];
  /** A solo project: the owner's acceptance is implicit at first publish, nothing blocks. */
  solo: boolean;
  /** Every current member accepted the version in force (always true for a solo project). Publishing needs it. */
  complete: boolean;
  /** `former`: the viewer is a former co-author (read and consent only). */
  viewer: { canEdit: boolean; accepted: boolean; former: boolean };
}

/** One version of the append-only history, newest first (GET /projects/{slug}/rights/versions). */
export interface RightsVersionDto extends RightsAgreementDto {
  consents: { name: string; acceptedAt: string }[];
}
export interface RightsVersionsResponse {
  items: RightsVersionDto[];
  /** Pass as `?before=` for the older page; null at the first version. */
  nextBefore: number | null;
}
export const RIGHTS_VERSIONS_PAGE = 10;

/** PATCH /projects/{slug}/rights: the whole terms. A change writes a new version and resets every consent. */
export interface UpdateRightsRequest {
  ownershipModel: RightsOwnershipModel;
  /** Required for `sole` (a current member), ignored otherwise. */
  soleOwnerId?: string | null;
  clauses: RightsClauses;
  notes?: string | null;
}

/** POST /projects/{slug}/rights/consent: the version the member read (a stale one is refused). */
export interface RightsConsentRequest {
  version: number;
}

/** The rights base as a publisher contract shows it (PE-4): no free-text notes, no per-member detail. */
export interface RightsSummary {
  version: number;
  ownershipModel: RightsOwnershipModel;
  soleOwnerName: string | null;
  clauses: RightsClauses;
  complete: boolean;
}

/** GET /rights/:id/location: where a rights notification opens (the project's « Droits & licence »). */
export interface RightsLocationResponse {
  projectSlug: string;
  /** false = a former co-author: the Studio is closed to them, the standalone /droits/{slug} page opens instead. */
  member: boolean;
}
