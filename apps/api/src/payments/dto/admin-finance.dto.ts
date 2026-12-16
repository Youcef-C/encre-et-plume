import { IsBoolean, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Max, MaxLength, Min, NotEquals } from 'class-validator';
import { ADJUSTMENT_MAX_CENTS, FINANCE_REASON_MAX } from '@encre-et-plume/shared';

// AD-12: shape only (the global ValidationPipe, whitelist). Caps that depend on the data (a refund's remainder) are the
// services'; a blank motif is refused there too (after trim).

const MOTIF = { message: 'Le motif est obligatoire.' };
const KEY = { message: "Clé d'idempotence invalide." };

export class FinanceActionDto {
  @IsUUID('all', KEY)
  idempotencyKey!: string;
}

export class FinanceReasonDto extends FinanceActionDto {
  @IsString(MOTIF)
  @IsNotEmpty(MOTIF)
  @MaxLength(FINANCE_REASON_MAX)
  reason!: string;
}

export class ApproveRefundRequestDto extends FinanceActionDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  amountCents?: number;

  @IsOptional()
  @IsString()
  @MaxLength(FINANCE_REASON_MAX)
  note?: string;
}

export class DenyRefundRequestDto extends FinanceActionDto {
  @IsString(MOTIF)
  @IsNotEmpty(MOTIF)
  @MaxLength(FINANCE_REASON_MAX)
  note!: string;
}

export class AdminRefundDto extends FinanceReasonDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  amountCents?: number;
}

export class UpdateDisputeDto extends FinanceActionDto {
  @IsString(MOTIF)
  @IsNotEmpty(MOTIF)
  @MaxLength(FINANCE_REASON_MAX)
  note!: string;

  @IsOptional()
  @IsBoolean()
  evidenceSubmitted?: boolean;
}

export class BalanceAdjustmentDto extends FinanceReasonDto {
  @IsInt()
  @NotEquals(0, { message: "Le montant de l'ajustement ne peut pas être nul." })
  @Min(-ADJUSTMENT_MAX_CENTS)
  @Max(ADJUSTMENT_MAX_CENTS)
  amountCents!: number;
}
