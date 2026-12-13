import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/**
 * Confirmar el cambio de correo (`POST /auth/email-change/confirm`, público).
 * El token es el del enlace enviado a la dirección nueva (43 caracteres); el
 * tope solo evita procesar un cuerpo enorme.
 */
export class ConfirmEmailChangeDto {
  @ApiProperty({
    description:
      'Token del enlace de confirmación (`/auth/confirm-email-change?token=...`).',
    example: 'k3Jx0m1lq0Z0o2m1Qd7vZpXb2q9s0n7y3b8uWc5aLkE',
    maxLength: 128,
  })
  @IsString({ message: 'El token debe ser una cadena de texto' })
  @IsNotEmpty({ message: 'El token es requerido' })
  @MaxLength(128, { message: 'El token no es válido' })
  token: string;
}
