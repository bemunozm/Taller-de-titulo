import {
  IsString,
  IsEmail,
  IsOptional,
  IsInt,
  Min,
  Max,
  MinLength,
  MaxLength,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { USER_AGE_MAX, USER_AGE_MIN } from '../../users/dto/create-user.dto';

/** Largo máximo de un correo (RFC 5321). */
const EMAIL_MAX_LENGTH = 254;

export class UpdateProfileDto {
  @ApiPropertyOptional({
    description: 'Nuevo nombre completo del usuario',
    example: 'Juan Carlos Pérez González',
    minLength: 2,
    maxLength: 100,
  })
  @IsOptional()
  @IsString({ message: 'El nombre debe ser una cadena de texto' })
  @MinLength(2, { message: 'El nombre debe tener al menos 2 caracteres' })
  @MaxLength(100, { message: 'El nombre no puede exceder los 100 caracteres' })
  name?: string;

  @ApiPropertyOptional({
    description:
      'Solo se acepta el correo ACTUAL (el formulario del perfil puede reenviarlo): uno distinto responde 400. El cambio del correo propio es POST /auth/email-change.',
    example: 'juan.carlos@example.com',
    format: 'email',
    maxLength: EMAIL_MAX_LENGTH,
  })
  @IsOptional()
  @IsEmail(
    {},
    { message: 'El correo electrónico debe tener un formato válido' },
  )
  @MaxLength(EMAIL_MAX_LENGTH, {
    message: `El correo no puede exceder los ${EMAIL_MAX_LENGTH} caracteres`,
  })
  email?: string;

  @ApiPropertyOptional({
    description: 'Número de teléfono del usuario',
    example: '+56912345678',
  })
  @IsOptional()
  @IsString()
  phone?: string;

  @ApiPropertyOptional({
    description: 'Edad del usuario',
    example: 25,
    minimum: USER_AGE_MIN,
    maximum: USER_AGE_MAX,
  })
  @IsOptional()
  @IsInt({ message: 'La edad debe ser un número entero' })
  @Min(USER_AGE_MIN, { message: `La edad mínima es ${USER_AGE_MIN} años` })
  @Max(USER_AGE_MAX, { message: `La edad máxima es ${USER_AGE_MAX} años` })
  age?: number;
}
