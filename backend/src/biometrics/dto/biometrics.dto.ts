import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import {
  Allow,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { PagedQueryDto } from '../../common/validation/paged-query.dto';
import {
  CONSENT_TEXT_VERSION_MAX_LENGTH,
  FACE_POSES,
  REVOKE_NOTE_MAX_LENGTH,
  type FacePose,
} from '../biometrics.constants';

/** Body de `POST /biometrics/me/consent`. */
export class GrantBiometricConsentDto {
  @ApiProperty({
    description:
      'Versión del texto de consentimiento que la persona leyó y aceptó (debe ser la vigente: `consentTextVersion` de GET /biometrics/me)',
    example: '1.0',
    maxLength: CONSENT_TEXT_VERSION_MAX_LENGTH,
  })
  @IsString({ message: 'La versión del texto debe ser una cadena de texto' })
  @IsNotEmpty({ message: 'La versión del texto es obligatoria' })
  @MaxLength(CONSENT_TEXT_VERSION_MAX_LENGTH, {
    message: `La versión del texto no puede exceder los ${CONSENT_TEXT_VERSION_MAX_LENGTH} caracteres`,
  })
  textVersion: string;

  @ApiPropertyOptional({
    description:
      'Declara ser mayor de 18 años. Obligatorio (true) SIEMPRE, también si la cuenta registra una edad >= 18',
  })
  @IsOptional()
  @IsBoolean({ message: 'adultDeclared debe ser verdadero o falso' })
  adultDeclared?: boolean;
}

/**
 * Campos de texto de `POST /biometrics/me/enrollments` (multipart). El archivo
 * (`file`) lo lee multer; el `ValidationPipe` valida solo `pose`.
 */
export class EnrollFaceDto {
  @ApiProperty({ enum: FACE_POSES, description: 'Pose que muestra la foto' })
  @IsIn(FACE_POSES, {
    message: `La pose debe ser una de: ${FACE_POSES.join(', ')}`,
  })
  pose: FacePose;

  @ApiPropertyOptional({
    type: String,
    description:
      'Yaw medido por el navegador (número en [-99, 99], máx. 16 caracteres). Opcional: ausente o inválido se ignora, nunca da 400. No se guarda; solo va a un log técnico para calibrar',
  })
  @Allow()
  clientYaw?: unknown;

  @ApiPropertyOptional({
    type: String,
    description:
      'Pitch medido por el navegador (número en [-99, 99], máx. 16 caracteres). Opcional: ausente o inválido se ignora, nunca da 400. No se guarda; solo va a un log técnico para calibrar',
  })
  @Allow()
  clientPitch?: unknown;
}

/** Query de `GET /biometrics/users`: paginación y filtro opcional por persona (sin búsqueda de texto). */
export class ListBiometricUsersQueryDto extends OmitType(PagedQueryDto, [
  'search',
] as const) {
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Solo esta persona (misma forma y paginación; vacío si no está en el condominio o no tiene registro)',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.toLowerCase() : value,
  )
  @IsUUID('all', { message: 'userId debe ser un UUID' })
  userId?: string;
}

/**
 * Query de `DELETE /biometrics/users/:userId/consent`. `organizationId` es
 * OBLIGATORIO para el super-administrador (no tiene condominio en la sesión);
 * el administrador de condominio usa el de su sesión y lo ignora.
 */
export class AdminRevokeBiometricConsentQueryDto {
  @ApiPropertyOptional({
    description:
      'Condominio del consentimiento que se revoca. Obligatorio para el super-administrador (query o body); se ignora para el administrador de condominio',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID('all', { message: 'organizationId debe ser un UUID' })
  organizationId?: string;
}

/** Body (opcional) de `DELETE /biometrics/users/:userId/consent`. */
export class AdminRevokeBiometricConsentDto {
  @ApiPropertyOptional({
    description:
      'Alternativa al query: condominio del consentimiento que se revoca (obligatorio para el super-administrador, query o body)',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID('all', { message: 'organizationId debe ser un UUID' })
  organizationId?: string;

  @ApiPropertyOptional({
    description:
      'Nota del administrador (queda en la auditoría de la acción, nunca el rostro)',
    maxLength: REVOKE_NOTE_MAX_LENGTH,
  })
  @IsOptional()
  @IsString({ message: 'El motivo debe ser una cadena de texto' })
  @MaxLength(REVOKE_NOTE_MAX_LENGTH, {
    message: `El motivo no puede exceder los ${REVOKE_NOTE_MAX_LENGTH} caracteres`,
  })
  reason?: string;
}

/** Body de `POST /biometrics/derived/regenerate` (job de la galería degradada). */
export class RegenerateDerivedGalleryDto {
  @ApiPropertyOptional({
    description:
      'Condominio. Obligatorio para el super-administrador; se ignora para el administrador de condominio',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID('all', { message: 'organizationId debe ser un UUID' })
  organizationId?: string;

  @ApiPropertyOptional({
    description:
      'Continuar después de esta persona (el nextAfterUserId de la llamada anterior)',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID('all', { message: 'afterUserId debe ser un UUID' })
  afterUserId?: string;

  @ApiPropertyOptional({
    description: 'Personas por llamada (1..50, default 20)',
    minimum: 1,
    maximum: 50,
  })
  @IsOptional()
  @IsInt({ message: 'limit debe ser un entero' })
  @Min(1)
  @Max(50)
  limit?: number;
}
