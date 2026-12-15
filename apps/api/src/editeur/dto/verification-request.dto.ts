import { Transform } from 'class-transformer';
import { IsOptional, IsString, IsUrl, Matches, MaxLength } from 'class-validator';

// The global ValidationPipe (main.ts) has no `transform`, so these @Transform decorators only run when a DTO
// goes through plainToInstance (the spec). In production the @Matches(/\S/) check rejects a blank house name
// and EditeurService.request() trims every field before storing.
const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

export class VerificationRequestDto {
  @trim()
  @IsString()
  @Matches(/\S/, { message: 'Nom de la maison requis' })
  @MaxLength(120)
  houseName!: string;

  @trim()
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(300)
  website?: string;

  @trim()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  message?: string;
}
