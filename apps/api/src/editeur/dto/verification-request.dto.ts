import { IsNotEmpty, IsOptional, IsString, IsUrl, MaxLength } from 'class-validator';

// Relies on the global ValidationPipe({ whitelist: true }); trimmed in the service.
export class VerificationRequestDto {
  @IsString()
  @IsNotEmpty({ message: 'Nom de la maison requis' })
  @MaxLength(120)
  houseName!: string;

  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(300)
  website?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  message?: string;
}
