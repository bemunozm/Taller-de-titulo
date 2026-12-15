import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MaxLength } from 'class-validator';
import {
  USER_PRIVACY_POLICY_VERSION_MAX_LENGTH,
  USER_TERMS_VERSION_MAX_LENGTH,
} from '../../users/entities/user.entity';

/** `1.0`, `2.10`: números separados por un punto. */
export const PRIVACY_POLICY_VERSION_PATTERN = /^\d+\.\d+$/;

/** Body de `POST /auth/onboarding/accept-privacy` (política y términos, juntos). */
export class AcceptPrivacyDto {
  @ApiProperty({
    description: 'Versión de la política de privacidad que se acepta',
    example: '1.0',
    maxLength: USER_PRIVACY_POLICY_VERSION_MAX_LENGTH,
    pattern: PRIVACY_POLICY_VERSION_PATTERN.source,
  })
  @IsString({ message: 'La versión debe ser una cadena de texto' })
  @MaxLength(USER_PRIVACY_POLICY_VERSION_MAX_LENGTH, {
    message: `La versión no puede exceder los ${USER_PRIVACY_POLICY_VERSION_MAX_LENGTH} caracteres`,
  })
  @Matches(PRIVACY_POLICY_VERSION_PATTERN, {
    message: 'La versión debe tener el formato N.N (por ejemplo 1.0)',
  })
  version: string;

  @ApiProperty({
    description: 'Versión de los términos y condiciones de uso que se acepta',
    example: '1.0',
    maxLength: USER_TERMS_VERSION_MAX_LENGTH,
    pattern: PRIVACY_POLICY_VERSION_PATTERN.source,
  })
  @IsString({
    message: 'La versión de los términos debe ser una cadena de texto',
  })
  @MaxLength(USER_TERMS_VERSION_MAX_LENGTH, {
    message: `La versión de los términos no puede exceder los ${USER_TERMS_VERSION_MAX_LENGTH} caracteres`,
  })
  @Matches(PRIVACY_POLICY_VERSION_PATTERN, {
    message:
      'La versión de los términos debe tener el formato N.N (por ejemplo 1.0)',
  })
  termsVersion: string;
}
