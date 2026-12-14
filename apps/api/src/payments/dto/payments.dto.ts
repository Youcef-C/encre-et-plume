import { ArrayMaxSize, IsArray, IsBoolean, IsDivisibleBy, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { SUPPORT_SCOPES, type SupportScope } from '@encre-et-plume/shared';

// MR-1: shape validation at the trust boundary (global ValidationPipe, whitelist). Ownership, scope
// membership and the « one popular tier » rule are the services' job.

/** Up to 1 000 € a month: a typo guard, not a business rule. Whole euros only (the redesign's « 3 € / mois »). */
const MAX_PRICE_CENTS = 100_000;
const NAME_MAX = { message: 'Le nom du palier ne peut pas dépasser 60 caractères.' };
const PERKS_MAX = { message: 'Un palier propose au plus 10 récompenses.' };
const PERK_MAX = { each: true, message: 'Une récompense ne peut pas dépasser 140 caractères.' };
const WHOLE_EUROS = { message: "Le prix se fixe en euros entiers." };

export class SupportTiersQueryDto {
  @IsIn([...SUPPORT_SCOPES], { message: 'Soutien introuvable' })
  scope!: SupportScope;

  @IsUUID('all', { message: 'Soutien introuvable' })
  id!: string;
}

export class UpdateSupportTierDto {
  @IsOptional()
  @IsString()
  @MaxLength(60, NAME_MAX)
  name?: string;

  @IsOptional()
  @IsInt({ message: 'Le prix doit être un montant en centimes.' })
  @Min(1, { message: 'Le prix doit être supérieur à 0 €.' })
  @Max(MAX_PRICE_CENTS, { message: 'Le prix ne peut pas dépasser 1 000 € par mois.' })
  @IsDivisibleBy(100, WHOLE_EUROS)
  priceCents?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10, PERKS_MAX)
  @IsString({ each: true })
  @MaxLength(140, PERK_MAX)
  perks?: string[];

  @IsOptional()
  @IsBoolean()
  popular?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  order?: number;
}

export class CreateSupportTierDto {
  @IsIn([...SUPPORT_SCOPES])
  scope!: SupportScope;

  @IsUUID()
  scopeId!: string;

  @IsString()
  @MaxLength(60, NAME_MAX)
  name!: string;

  @IsInt({ message: 'Le prix doit être un montant en centimes.' })
  @Min(1, { message: 'Le prix doit être supérieur à 0 €.' })
  @Max(MAX_PRICE_CENTS, { message: 'Le prix ne peut pas dépasser 1 000 € par mois.' })
  @IsDivisibleBy(100, WHOLE_EUROS)
  priceCents!: number;

  @IsArray()
  @ArrayMaxSize(10, PERKS_MAX)
  @IsString({ each: true })
  @MaxLength(140, PERK_MAX)
  perks!: string[];

  @IsBoolean()
  popular!: boolean;
}

export class CreateSubscriptionDto {
  @IsIn([...SUPPORT_SCOPES])
  scope!: SupportScope;

  @IsUUID()
  scopeId!: string;

  @IsUUID()
  tierId!: string;
}
