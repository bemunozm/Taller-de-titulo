import { ApiProperty } from '@nestjs/swagger';
import {
  IsEmail,
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

/** Largo máximo de un correo (RFC 5321). */
const EMAIL_MAX_LENGTH = 254;

/** Dirección con solo caracteres ASCII imprimibles (ver la nota en `newEmail`). */
const EMAIL_ASCII_PATTERN = /^[\x21-\x7E]+$/;

/** Tope de la contraseña actual (el mismo que el de better-auth para una contraseña). */
const PASSWORD_MAX_LENGTH = 128;

/**
 * Pedir el cambio del correo PROPIO (`POST /auth/email-change`). La contraseña
 * actual es obligatoria: una sesión robada o un equipo desatendido no alcanzan
 * para quedarse con la cuenta. No lleva largo mínimo en la contraseña: un 400 de
 * validación no debe distinguirse de "contraseña incorrecta".
 */
export class RequestEmailChangeDto {
  @ApiProperty({
    description:
      'Dirección nueva del correo de la cuenta. El correo NO cambia hasta que se abra el enlace enviado a esta dirección.',
    example: 'nuevo.correo@example.com',
    format: 'email',
    maxLength: EMAIL_MAX_LENGTH,
  })
  // Solo ASCII: el servidor guarda y compara la dirección en minúsculas con
  // `toLowerCase()` (JS, Unicode completo) y con `lower()` (Postgres, según la
  // collation): con letras no ASCII las dos pueden discrepar y la comparación
  // de "¿ya es de otra cuenta?" dejaría de coincidir con la restricción única.
  @IsEmail(
    { allow_utf8_local_part: false },
    { message: 'El correo electrónico debe tener un formato válido' },
  )
  @Matches(EMAIL_ASCII_PATTERN, {
    message:
      'El correo solo puede usar letras sin tilde, números y símbolos comunes (sin ñ, tildes ni otros caracteres especiales)',
  })
  @MaxLength(EMAIL_MAX_LENGTH, {
    message: `El correo no puede exceder los ${EMAIL_MAX_LENGTH} caracteres`,
  })
  newEmail: string;

  @ApiProperty({
    description: 'Contraseña actual de la cuenta.',
    example: 'miPasswordActual123',
    maxLength: PASSWORD_MAX_LENGTH,
  })
  @IsString({ message: 'La contraseña debe ser una cadena de texto' })
  @IsNotEmpty({ message: 'La contraseña es requerida' })
  @MaxLength(PASSWORD_MAX_LENGTH, {
    message: `La contraseña no puede superar los ${PASSWORD_MAX_LENGTH} caracteres`,
  })
  currentPassword: string;
}
