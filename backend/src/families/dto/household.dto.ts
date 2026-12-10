import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { OmitType } from '@nestjs/swagger';
import { PagedQueryDto } from '../../common/validation/paged-query.dto';
import { USER_AGE_MAX, USER_AGE_MIN } from '../../users/dto/create-user.dto';
import {
  HouseholdInvitationStatus,
  INVITATION_EMAIL_MAX_LENGTH,
  INVITATION_NAME_MAX_LENGTH,
  INVITATION_REJECTION_REASON_MAX_LENGTH,
  INVITATION_RUT_MAX_LENGTH,
} from '../entities/household-invitation.entity';

/**
 * Body de `POST /families/mine/invitations`: SOLO los datos de la persona. La
 * familia y el condominio salen de la sesión del titular; `roleIds`,
 * `familyId`, `organizationId` e `isHouseholdHead` no existen en este DTO y el
 * `ValidationPipe` (`forbidNonWhitelisted`) responde 400 si el cliente los
 * envía. El dígito verificador del RUT lo valida el servicio.
 */
export class CreateHouseholdInvitationDto {
  @ApiProperty({
    description: 'RUT del familiar (con dígito verificador válido)',
    example: '12.345.678-5',
    maxLength: INVITATION_RUT_MAX_LENGTH,
  })
  @IsString({ message: 'El RUT debe ser una cadena de texto' })
  @IsNotEmpty({ message: 'El RUT es obligatorio' })
  @MaxLength(INVITATION_RUT_MAX_LENGTH, {
    message: `El RUT no puede exceder los ${INVITATION_RUT_MAX_LENGTH} caracteres`,
  })
  rut: string;

  @ApiProperty({
    description: 'Nombre completo del familiar',
    example: 'María José Pérez',
    maxLength: INVITATION_NAME_MAX_LENGTH,
  })
  @IsString({ message: 'El nombre debe ser una cadena de texto' })
  @IsNotEmpty({ message: 'El nombre es obligatorio' })
  @MaxLength(INVITATION_NAME_MAX_LENGTH, {
    message: `El nombre no puede exceder los ${INVITATION_NAME_MAX_LENGTH} caracteres`,
  })
  name: string;

  @ApiProperty({
    description: 'Correo del familiar (recibirá el enlace de activación)',
    example: 'maria.perez@example.com',
    format: 'email',
    maxLength: INVITATION_EMAIL_MAX_LENGTH,
  })
  @IsEmail({}, { message: 'El correo electrónico no es válido' })
  @MaxLength(INVITATION_EMAIL_MAX_LENGTH, {
    message: `El correo no puede exceder los ${INVITATION_EMAIL_MAX_LENGTH} caracteres`,
  })
  email: string;

  @ApiPropertyOptional({
    description: 'Teléfono del familiar',
    example: '+56912345678',
    maxLength: 15,
  })
  @IsOptional()
  @IsString({ message: 'El teléfono debe ser una cadena de texto' })
  @MaxLength(15, { message: 'El teléfono no puede exceder los 15 caracteres' })
  phone?: string;

  @ApiPropertyOptional({
    description: 'Edad del familiar en años',
    example: 34,
    minimum: USER_AGE_MIN,
    maximum: USER_AGE_MAX,
  })
  @IsOptional()
  @IsInt({ message: 'La edad debe ser un número entero' })
  @Min(USER_AGE_MIN, { message: `La edad mínima es ${USER_AGE_MIN} años` })
  @Max(USER_AGE_MAX, { message: `La edad máxima es ${USER_AGE_MAX} años` })
  age?: number;
}

/** Body de `POST /families/invitations/:id/reject`. */
export class RejectHouseholdInvitationDto {
  @ApiPropertyOptional({
    description: 'Motivo del rechazo (lo ve el titular)',
    example:
      'Los datos de la solicitud no coinciden con lo que conocemos del hogar',
    maxLength: INVITATION_REJECTION_REASON_MAX_LENGTH,
  })
  @IsOptional()
  @IsString({ message: 'El motivo debe ser una cadena de texto' })
  @MaxLength(INVITATION_REJECTION_REASON_MAX_LENGTH, {
    message: `El motivo no puede exceder los ${INVITATION_REJECTION_REASON_MAX_LENGTH} caracteres`,
  })
  reason?: string;
}

/** Query de `GET /families/invitations`. */
export class ListHouseholdInvitationsQueryDto extends OmitType(PagedQueryDto, [
  'search',
] as const) {
  @ApiPropertyOptional({
    enum: HouseholdInvitationStatus,
    description: 'Estado de la solicitud (sin él, todas)',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsEnum(HouseholdInvitationStatus, {
    message:
      'El estado debe ser pending, approved, rejected, cancelled o expired',
  })
  status?: HouseholdInvitationStatus;

  @ApiPropertyOptional({ description: 'Solo las solicitudes de esta familia' })
  @IsOptional()
  @IsUUID('all', { message: 'familyId debe ser un ID válido' })
  familyId?: string;
}

/** Body de `PATCH /families/:id/head`. */
export class UpdateFamilyHeadDto {
  @ApiProperty({
    description:
      'ID del nuevo titular del hogar (miembro activo de la familia) o null para dejarla sin titular',
    example: '123e4567-e89b-12d3-a456-426614174000',
    type: 'string',
    format: 'uuid',
    nullable: true,
  })
  @ValidateIf((_object, value: unknown) => value !== null)
  @IsUUID('all', { message: 'userId debe ser un ID válido o null' })
  userId: string | null;
}
