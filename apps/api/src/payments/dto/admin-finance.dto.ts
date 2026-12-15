import { Type } from 'class-transformer';
import { IsIn, IsInt, IsISO8601, IsNotEmpty, IsOptional, IsString, IsUUID, Max, MaxLength, Min, NotEquals } from 'class-validator';
import { ADJUSTMENT_MAX_CENTS, DISPUTE_STATUSES, FINANCE_REASON_MAX, FINANCE_TX_STATUSES, FINANCE_TX_TYPES } from '@encre-et-plume/shared';
import type { DisputeStatus, FinanceTxStatus, FinanceTxType, RefundRequestStatus } from '@encre-et-plume/shared';

// AD-12: shape only (the global ValidationPipe, whitelist). Caps that depend on the data (a refund's remainder) are the
// services'; a blank motif is refused there too (after trim).

const MOTIF = { message: 'Le motif est obligatoire.' };
const KEY = { message: "Clé d'idempotence invalide." };

export class FinancePageQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;
}

export class FinanceTransactionsQueryDto extends FinancePageQueryDto {
  @IsOptional()
  @IsIn(FINANCE_TX_TYPES)
  type?: FinanceTxType;

  @IsOptional()
  @IsIn(FINANCE_TX_STATUSES)
  status?: FinanceTxStatus;

  @IsOptional()
  @IsUUID()
  userId?: string;

  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;
}

export class RefundRequestsQueryDto extends FinancePageQueryDto {
  @IsOptional()
  @IsIn(['pending', 'approved', 'denied'])
  status?: RefundRequestStatus;
}

export class DisputesQueryDto extends FinancePageQueryDto {
  @IsOptional()
  @IsIn([...DISPUTE_STATUSES, 'open'])
  status?: DisputeStatus | 'open';
}

export class AdjustmentsQueryDto extends FinancePageQueryDto {
  @IsOptional()
  @IsUUID()
  creatorId?: string;
}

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
  @IsIn(['received', 'evidence_required'])
  status?: 'received' | 'evidence_required';
}

export class BalanceAdjustmentDto extends FinanceReasonDto {
  @IsInt()
  @NotEquals(0, { message: "Le montant de l'ajustement ne peut pas être nul." })
  @Min(-ADJUSTMENT_MAX_CENTS)
  @Max(ADJUSTMENT_MAX_CENTS)
  amountCents!: number;
}
