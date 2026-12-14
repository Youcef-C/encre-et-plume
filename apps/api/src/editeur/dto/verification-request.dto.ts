import { Transform } from 'class-transformer';
import { IsOptional, IsString, IsUrl, Matches, MaxLength } from 'class-validator';

// Relies on the global ValidationPipe({ whitelist: true, transform: true }). Every text field is trimmed
// BEFORE validation, so a whitespace-only house name is rejected instead of stored as ''.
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
