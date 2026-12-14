import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { SUPPORT_SCOPES, type SupportScope } from '@encre-et-plume/shared';

// MR-1: shape validation at the trust boundary (global ValidationPipe, whitelist). Ownership, scope
// membership and the « one popular tier » rule are the services' job.

/** Up to 1 000 € a month: a typo guard, not a business rule. */
const MAX_PRICE_CENTS = 100_000;

export class SupportTiersQueryDto {
  @IsIn([...SUPPORT_SCOPES])
  scope!: SupportScope;

  @IsUUID()
  id!: string;
}

export class UpdateSupportTierDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  name?: string;

  @IsOptional()
  @IsInt({ message: 'Le prix doit être un montant en centimes.' })
  @Min(1, { message: 'Le prix doit être supérieur à 0 €.' })
  @Max(MAX_PRICE_CENTS, { message: 'Le prix ne peut pas dépasser 1 000 € par mois.' })
  priceCents?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(140, { each: true })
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
  @MaxLength(60)
  name!: string;

  @IsInt({ message: 'Le prix doit être un montant en centimes.' })
  @Min(1, { message: 'Le prix doit être supérieur à 0 €.' })
  @Max(MAX_PRICE_CENTS, { message: 'Le prix ne peut pas dépasser 1 000 € par mois.' })
  priceCents!: number;

  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(140, { each: true })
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
