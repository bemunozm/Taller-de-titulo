import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches } from 'class-validator';

/**
 * Body de `POST /visits/lookup`. El código va en el cuerpo (no en la URL) para
 * que no quede en los registros de acceso. Acepta el código del QR (hash
 * alfanumérico de 32) o el código corto escrito, con o sin guion o espacios
 * (`K7M2-X9PQ`). Se acota el formato antes de tocar la BD.
 */
export class LookupVisitDto {
  @ApiProperty({
    description:
      'Código del QR de la visita o código corto de 8 caracteres (con o sin guion)',
    example: 'K7M2-X9PQ',
    minLength: 6,
    maxLength: 64,
  })
  @IsString()
  @Matches(/^[A-Za-z0-9 -]{6,64}$/, {
    message:
      'El código debe ser alfanumérico (se permiten guiones y espacios), de 6 a 64 caracteres',
  })
  code: string;
}
