import {
  Equals,
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDivisibleBy,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateBy,
  ValidateIf,
} from 'class-validator';
import {
  DONATION_MAX_CENTS,
  DONATION_MESSAGE_MAX,
  DONATION_MIN_CENTS,
  MESSAGE_MAX_LENGTH,
  REFUND_DETAILS_MAX,
  REFUND_REASONS,
  SUBSCRIBER_FILTERS,
  SUPPORT_SCOPES,
  isValidIban,
  type RefundReason,
  type SubscriberFilter,
  type SupportScope,
} from '@encre-et-plume/shared';

/** MR-7 (C. conso L221-28 13°): the express request for immediate access and the waiver of withdrawal. COUNSEL REVIEW. */
export const WAIVER_MESSAGE = "Cochez la case : vous demandez l'accès immédiat et renoncez à votre droit de rétractation.";

// MR-1: shape validation at the trust boundary (global ValidationPipe, whitelist). Ownership, scope
// membership and the « one popular tier » rule are the services' job.

/** Up to 1 000 € a month: a typo guard, not a business rule. Whole euros only (the redesign's « 3 € / mois »). */
const MAX_PRICE_CENTS = 100_000;
const NAME_MAX = { message: 'Le nom du palier ne peut pas dépasser 60 caractères.' };
const PERKS_MAX = { message: 'Un palier propose au plus 10 récompenses.' };
const PERK_MAX = { each: true, message: 'Une récompense ne peut pas dépasser 140 caractères.' };
const WHOLE_EUROS = { message: "Le prix se fixe en euros entiers." };
const SCOPE = { message: 'Soutien introuvable' };
const TIER = { message: 'Palier introuvable' };
const NAME = { message: 'Le nom du palier doit être un texte.' };
const PERKS = { message: 'Les récompenses doivent être une liste.' };
const PERK = { each: true, message: 'Chaque récompense doit être un texte.' };
const POPULAR = { message: 'Le choix « populaire » doit être oui ou non.' };
const PRICE_INT = { message: 'Le prix doit être un montant en centimes.' };
const PRICE_MIN = { message: 'Le prix doit être supérieur à 0 €.' };
const PRICE_MAX = { message: 'Le prix ne peut pas dépasser 1 000 € par mois.' };
const ORDER = { message: 'La position du palier doit être un nombre positif.' };

export class SupportTiersQueryDto {
  @IsIn([...SUPPORT_SCOPES], SCOPE)
  scope!: SupportScope;

  @IsUUID('all', SCOPE)
  id!: string;
}

export class UpdateSupportTierDto {
  @IsOptional()
  @IsString(NAME)
  @MaxLength(60, NAME_MAX)
  name?: string;

  @IsOptional()
  @IsInt(PRICE_INT)
  @Min(1, PRICE_MIN)
  @Max(MAX_PRICE_CENTS, PRICE_MAX)
  @IsDivisibleBy(100, WHOLE_EUROS)
  priceCents?: number;

  @IsOptional()
  @IsArray(PERKS)
  @ArrayMaxSize(10, PERKS_MAX)
  @IsString(PERK)
  @MaxLength(140, PERK_MAX)
  perks?: string[];

  @IsOptional()
  @IsBoolean(POPULAR)
  popular?: boolean;

  @IsOptional()
  @IsInt(ORDER)
  @Min(0, ORDER)
  order?: number;
}

export class CreateSupportTierDto {
  @IsIn([...SUPPORT_SCOPES], SCOPE)
  scope!: SupportScope;

  @IsUUID('all', SCOPE)
  scopeId!: string;

  @IsString(NAME)
  @MaxLength(60, NAME_MAX)
  name!: string;

  @IsInt(PRICE_INT)
  @Min(1, PRICE_MIN)
  @Max(MAX_PRICE_CENTS, PRICE_MAX)
  @IsDivisibleBy(100, WHOLE_EUROS)
  priceCents!: number;

  @IsArray(PERKS)
  @ArrayMaxSize(10, PERKS_MAX)
  @IsString(PERK)
  @MaxLength(140, PERK_MAX)
  perks!: string[];

  @IsBoolean(POPULAR)
  popular!: boolean;
}

export class CreateSubscriptionDto {
  @IsIn([...SUPPORT_SCOPES], SCOPE)
  scope!: SupportScope;

  @IsUUID('all', SCOPE)
  scopeId!: string;

  @IsUUID('all', TIER)
  tierId!: string;

  /**
   * MR-7 fix round 1 (C. conso L221-28 13°, counsel review): the subscription opens premium chapters and perks at once,
   * so the right of withdrawal is lost only with the supporter's express request and waiver, given here.
   */
  @Equals(true, { message: WAIVER_MESSAGE })
  withdrawalWaiver!: true;
}

// MR-2 funding goals: the monthly target is whole euros, like the tier prices.
const MAX_TARGET_CENTS = 10_000_000; // 100 000 € a month: a typo guard, not a business rule
const GOAL_TITLE = { message: "Le titre de l'objectif doit être un texte." };
const GOAL_TITLE_MAX = { message: "Le titre de l'objectif ne peut pas dépasser 80 caractères." };
const GOAL_DESC = { message: "La description de l'objectif doit être un texte." };
const GOAL_DESC_MAX = { message: "La description de l'objectif ne peut pas dépasser 300 caractères." };
const TARGET_INT = { message: "L'objectif doit être un montant en centimes." };
const TARGET_MIN = { message: "L'objectif doit être supérieur à 0 €." };
const TARGET_MAX = { message: "L'objectif ne peut pas dépasser 100 000 € par mois." };
const TARGET_WHOLE = { message: "L'objectif se fixe en euros entiers." };

export class CreateFundingGoalDto {
  @IsIn([...SUPPORT_SCOPES], SCOPE)
  scope!: SupportScope;

  @IsUUID('all', SCOPE)
  scopeId!: string;

  @IsString(GOAL_TITLE)
  @MaxLength(80, GOAL_TITLE_MAX)
  title!: string;

  @IsString(GOAL_DESC)
  @MaxLength(300, GOAL_DESC_MAX)
  description!: string;

  @IsInt(TARGET_INT)
  @Min(1, TARGET_MIN)
  @Max(MAX_TARGET_CENTS, TARGET_MAX)
  @IsDivisibleBy(100, TARGET_WHOLE)
  targetCents!: number;
}

export class UpdateFundingGoalDto {
  @IsOptional()
  @IsString(GOAL_TITLE)
  @MaxLength(80, GOAL_TITLE_MAX)
  title?: string;

  @IsOptional()
  @IsString(GOAL_DESC)
  @MaxLength(300, GOAL_DESC_MAX)
  description?: string;

  @IsOptional()
  @IsInt(TARGET_INT)
  @Min(1, TARGET_MIN)
  @Max(MAX_TARGET_CENTS, TARGET_MAX)
  @IsDivisibleBy(100, TARGET_WHOLE)
  targetCents?: number;

  @IsOptional()
  @IsInt(ORDER)
  @Min(0, ORDER)
  order?: number;
}

// MR-3 donations « Soutien libre »: whole euros like the tiers, 1 € to 500 € (a typo guard on the high side).
const DON_INT = { message: 'Le don doit être un montant en centimes.' };
const DON_MIN = { message: 'Le don minimum est de 1 €.' };
const DON_MAX = { message: 'Le don ne peut pas dépasser 500 €.' };
const DON_WHOLE = { message: 'Le don se fait en euros entiers.' };
const DON_MESSAGE = { message: 'Le message doit être un texte.' };
const DON_MESSAGE_MAX = { message: `Le message ne peut pas dépasser ${DONATION_MESSAGE_MAX} caractères.` };
const THANKS_EMPTY = { message: 'Écrivez votre message de remerciement.' };
const THANKS_MAX = { message: `Le message ne peut pas dépasser ${MESSAGE_MAX_LENGTH} caractères.` };
const CURSOR = { message: 'Curseur de pagination invalide.' };
/** A « <ISO time>~<uuid> » keyset cursor. */
const KEYSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z~[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class CreateDonationDto {
  @IsIn([...SUPPORT_SCOPES], SCOPE)
  scope!: SupportScope;

  @IsUUID('all', SCOPE)
  scopeId!: string;

  @IsInt(DON_INT)
  @Min(DONATION_MIN_CENTS, DON_MIN)
  @Max(DONATION_MAX_CENTS, DON_MAX)
  @IsDivisibleBy(100, DON_WHOLE)
  amountCents!: number;

  @IsOptional()
  @IsString(DON_MESSAGE)
  @MaxLength(DONATION_MESSAGE_MAX, DON_MESSAGE_MAX)
  message?: string;
}

/** GET /donations — every scope the viewer owns, or one (`scope` + `id`). */
export class DonationsQueryDto {
  // Required as soon as an id is given: an id alone is refused, never silently read as « every scope ».
  @ValidateIf((q: DonationsQueryDto) => q.scope !== undefined || q.id !== undefined)
  @IsIn([...SUPPORT_SCOPES], SCOPE)
  scope?: SupportScope;

  @ValidateIf((q: DonationsQueryDto) => q.scope !== undefined || q.id !== undefined)
  @IsUUID('all', SCOPE)
  id?: string;

  @IsOptional()
  @IsUUID('all', CURSOR)
  cursor?: string;
}

export class ThankDonationDto {
  @IsString(THANKS_EMPTY)
  @IsNotEmpty(THANKS_EMPTY)
  @MaxLength(MESSAGE_MAX_LENGTH, THANKS_MAX)
  message!: string;
}

// MR-4: subscriptions management.

const CHECK_AMOUNT = { message: 'Vérifiez le montant à payer avant de confirmer.' };

/** PATCH /subscriptions/:id — echoes the preview the supporter saw (its instant, the amount now, the new price). */
export class ChangeSubscriptionTierDto {
  @IsUUID('all', TIER)
  tierId!: string;

  @IsInt(CHECK_AMOUNT)
  prorationDate!: number;

  @IsInt(CHECK_AMOUNT)
  @Min(0, CHECK_AMOUNT)
  expectedAmountCents!: number;

  @IsInt(CHECK_AMOUNT)
  @Min(0, CHECK_AMOUNT)
  expectedPriceCents!: number;

  /** MR-7: an upgrade charged at once asks for the waiver too (required by the service then). COUNSEL REVIEW. */
  @IsOptional()
  @Equals(true, { message: WAIVER_MESSAGE })
  withdrawalWaiver?: true;
}

/** GET /subscriptions/:id/tier-change */
export class TierChangePreviewQueryDto {
  @IsUUID('all', TIER)
  tierId!: string;
}

/** GET /me/subscriptions */
export class MySubscriptionsQueryDto {
  @IsOptional()
  @IsUUID('all', CURSOR)
  cursor?: string;
}

/** GET /subscribers — one scope's roster; « contribution » (€ / mois, highest first) is the one sort. */
export class SubscribersQueryDto {
  @IsIn([...SUPPORT_SCOPES], SCOPE)
  scope!: SupportScope;

  @IsUUID('all', SCOPE)
  id!: string;

  @IsOptional()
  @IsIn([...SUBSCRIBER_FILTERS], { message: 'Segment inconnu.' })
  filter?: SubscriberFilter;

  @IsOptional()
  @IsIn(['contribution'], { message: 'Tri inconnu.' })
  sort?: 'contribution';

  /** The next page's offset, as handed back in `nextCursor`. */
  @IsOptional()
  @Matches(/^\d{1,6}$/, CURSOR)
  cursor?: string;
}

// MR-5 « Revenus » (the caller's own figures: no id names anyone else's).

/** GET /revenue/projects — the next page's offset, as handed back in `nextCursor`. */
export class RevenuePageQueryDto {
  @IsOptional()
  @Matches(/^\d{1,6}$/, CURSOR)
  cursor?: string;
}

/** GET /revenue/activity — the keyset « <ISO time>~<uuid> » handed back in `nextCursor`. */
export class RevenueActivityQueryDto {
  @IsOptional()
  @Matches(KEYSET, CURSOR)
  cursor?: string;
}

/** GET /revenue/trend?months= — a query string, hence matched as text: 1 to 24 months. */
export class RevenueTrendQueryDto {
  @IsOptional()
  @Matches(/^([1-9]|1\d|2[0-4])$/, { message: 'La période va de 1 à 24 mois.' })
  months?: string;
}

// ── MR-6 « Versements » ────────────────────────────────────────────────────────

/** PATCH /payouts/method — format and mod-97 checksum here; the provider runs its own checks after. */
export class PayoutMethodDto {
  @ValidateBy({ name: 'isIban', validator: { validate: (v: unknown) => typeof v === 'string' && isValidIban(v) } }, { message: "Cet IBAN n'est pas valide : vérifiez-le." })
  iban!: string;
}

/** POST /payouts/withdraw — the gross the person confirmed (the service checks it is still the balance). */
export class WithdrawDto {
  @IsInt({ message: 'Le montant du retrait est invalide.' })
  @Min(1, { message: 'Le montant du retrait est invalide.' })
  amountCents!: number;
}

/** GET /payouts — the keyset « <ISO time>~<uuid> » handed back in `nextCursor`. */
export class PayoutsQueryDto {
  @IsOptional()
  @Matches(KEYSET, CURSOR)
  cursor?: string;
}

/** MR-7: GET /me/payments (newest first, keyset `<ISO>~<uuid>`). */
export class PaymentsQueryDto {
  @IsOptional()
  @Matches(KEYSET, CURSOR)
  cursor?: string;
}

/** MR-7: POST /me/payments/:id/refund-request. The amount is never the payer's to say: the staff decides (AD-12). */
export class RefundRequestBodyDto {
  @IsIn([...REFUND_REASONS], { message: 'Choisissez un motif de remboursement.' })
  reason!: RefundReason;

  @IsOptional()
  @IsString({ message: 'Les détails doivent être un texte.' })
  @MaxLength(REFUND_DETAILS_MAX, { message: `Les détails ne peuvent pas dépasser ${REFUND_DETAILS_MAX} caractères.` })
  details?: string;
}
