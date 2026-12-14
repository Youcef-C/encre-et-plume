import { Type } from 'class-transformer';
import { IsDefined, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import {
  CONTRACT_AMOUNT_MAX_CENTS,
  CONTRACT_MESSAGE_MAX,
  CONTRACT_SCOPE_MAX,
  CONTRACT_STATUSES,
  CONTRACT_TYPES,
  type ContractStatus,
  type ContractTerms,
  type ContractType,
  type CreateContractRequest,
  type UpdateContractStatusRequest,
} from '@encre-et-plume/shared';

// The global ValidationPipe validates nested objects through @Type but does not transform: the service trims.
export class ContractTermsDto implements ContractTerms {
  @IsString()
  @Matches(/\S/, { message: "Précisez l'objet du contrat." })
  @MaxLength(CONTRACT_SCOPE_MAX)
  scope!: string;

  @IsIn([...CONTRACT_TYPES])
  contractType!: ContractType;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(CONTRACT_AMOUNT_MAX_CENTS)
  amountCents!: number | null;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  royaltyPct!: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(CONTRACT_MESSAGE_MAX)
  message!: string | null;
}

/** POST /editeur/contracts body. */
export class CreateContractDto implements CreateContractRequest {
  @IsUUID()
  talentId!: string;

  @IsDefined()
  @ValidateNested()
  @Type(() => ContractTermsDto)
  terms!: ContractTermsDto;

  /** CS-11: the talent's public work the contract binds. */
  @IsOptional()
  @IsUUID()
  workId?: string | null;
}

/** PATCH /editeur/contracts/:id and PATCH /me/contracts/:id body. */
export class UpdateContractStatusDto implements UpdateContractStatusRequest {
  @IsIn([...CONTRACT_STATUSES])
  status!: ContractStatus;
}
