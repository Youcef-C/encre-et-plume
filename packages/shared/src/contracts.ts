import type { RightsSummary } from './rights.js';

// PE-4: a verified editor proposes a contract to a talent; the talent answers in-app (no e-signature
// provider). CS-11 builds on these: parties, scope, terms, and an append-only status history.
/** `void` (CS-11): closed by the platform, never by a person (the addressee's account was erased, nobody can sign). */
export const CONTRACT_STATUSES = ['proposed', 'negotiation', 'signed', 'declined', 'void'] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];
export const CONTRACT_STATUS_LABEL: Record<ContractStatus, string> = {
  proposed: 'Proposé',
  negotiation: 'En négociation',
  signed: 'Signé',
  declined: 'Refusé',
  void: 'Close',
};
/** CS-11: the history line of a proposal the platform closed, by reason. */
export const CONTRACT_VOID_LABEL: Record<string, string> = { account_erased: 'Proposition close : compte supprimé' };

export const CONTRACT_TYPES = ['edition', 'commande', 'licence'] as const;
export type ContractType = (typeof CONTRACT_TYPES)[number];
export const CONTRACT_TYPE_LABEL: Record<ContractType, string> = {
  edition: "Contrat d'édition",
  commande: 'Contrat de commande',
  licence: "Licence d'exploitation",
};

/** Which party acts: the proposing editor or the talent the proposal is addressed to (CS-11: or a co-author of the
 *  title it binds, who acts on the talent's side: sign or decline, never negotiate). */
export type ContractSide = 'editor' | 'talent';

/**
 * The only moves, and who may make each (the server enforces this, the UI only offers these).
 * Signing is the talent's acceptance, never the editor's: nothing consequential is unilateral. The talent may sign
 * straight from `proposed`, negotiating first is optional (owner 2026-12-15).
 * Either side may decline before signature (the editor withdrawing is a decline too). Terminal: signed, declined, void.
 */
export const CONTRACT_TRANSITIONS: Record<ContractStatus, Partial<Record<ContractStatus, readonly ContractSide[]>>> = {
  proposed: { negotiation: ['editor', 'talent'], signed: ['talent'], declined: ['editor', 'talent'] },
  negotiation: { signed: ['talent'], declined: ['editor', 'talent'] },
  signed: {},
  declined: {},
  void: {}, // only the platform enters it (CS-11), nobody moves out of it
};

export const CONTRACT_SCOPE_MAX = 200;
export const CONTRACT_MESSAGE_MAX = 2000;
/** 1 000 000 € in cents: a sanity cap on the guaranteed amount, not a business rule. */
export const CONTRACT_AMOUNT_MAX_CENTS = 100_000_000;
export const CONTRACTS_PAGE_SIZE = 20;

/** The offer, fixed once proposed: a changed offer is a new proposal. */
export interface ContractTerms {
  /** The work or the perimeter the contract covers, in the editor's words. */
  scope: string;
  contractType: ContractType;
  /** Guaranteed amount in euro cents (an à-valoir, or the fee of a commande); null when none. */
  amountCents: number | null;
  /** Royalty rate in percent (up to two decimals); null when none. */
  royaltyPct: number | null;
  /** The editor's note to the creator. */
  message: string | null;
}

/** POST /editeur/contracts body. At least one of amountCents / royaltyPct is required. */
export interface CreateContractRequest {
  talentId: string;
  terms: ContractTerms;
  /** CS-11: the talent's public work the contract binds (null = the talent personally). */
  workId?: string | null;
}

/** GET /editeur/talents/:id/works: the talent's public works an editor may tie a proposal to. */
export interface TalentWorksResponse {
  items: { id: string; title: string; image: string | null }[];
}

/** CS-11: the title a contract binds, with its group's rights base (null when the group recorded none). */
export interface ContractWork {
  id: string;
  title: string;
  slug: string;
  rights: RightsSummary | null;
}

/** CS-11: on a co-authored title every rights-holder (current and former co-authors) signs; the contract is signed
 *  when the last one does. */
export interface ContractCosigner {
  party: ContractParty;
  signedAt: string | null;
  /** A former co-author: left the group, keeps the credit and the rights (CS-11), so signs too. */
  former?: boolean;
  /** CS-11 (owner 2026-12-15): a deleted account. Its part stays held (recorded on a signed contract when deleted before
   *  the signature), never asked to sign: a tombstone cannot. */
  erased?: boolean;
}

/** PATCH /editeur/contracts/:id and PATCH /me/contracts/:id body. */
export interface UpdateContractStatusRequest {
  status: ContractStatus;
}

export interface ContractParty {
  id: string;
  /** « Utilisateur supprimé » once the account is deleted. */
  name: string;
  /** null once the account is deleted. */
  slug: string | null;
  avatar: string | null;
}

/** One entry of the append-only history: the status entered, when, and by which party. */
export interface ContractEventDto {
  status: ContractStatus;
  at: string;
  /** `system`: the platform (a void), no person acted. */
  side: ContractSide | 'system';
  /** CS-11: why the platform moved it (`account_erased`). */
  reason?: string | null;
  /** CS-11: who moved it (on the talent side, a co-author may sign or refuse). Always sent; optional for old fixtures. */
  actorId?: string;
}

export interface ContractDto {
  id: string;
  /** The house the proposal was sent under (snapshot at proposal time). */
  houseName: string;
  editor: ContractParty;
  talent: ContractParty;
  terms: ContractTerms;
  status: ContractStatus;
  createdAt: string;
  signedAt: string | null;
  /** Oldest first; starts with the proposal itself. */
  history: ContractEventDto[];
  /** CS-11: null when the contract binds no particular title. */
  work: ContractWork | null;
  /** CS-11: empty when the talent signs alone (no title, or a solo title); else every co-author and their signature. */
  cosigners: ContractCosigner[];
}

/** POST /editeur/contracts response: the proposal, plus the conversation it was posted in (null when the
 *  talent's message settings refused it; the notification still reached them). */
export interface CreateContractResponse extends ContractDto {
  conversationId: string | null;
}

export interface ContractsResponse {
  items: ContractDto[];
  total: number;
  page: number;
  pageSize: number;
}
