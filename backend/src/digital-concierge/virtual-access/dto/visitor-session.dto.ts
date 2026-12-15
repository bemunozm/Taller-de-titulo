import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';

/**
 * Body de `POST /concierge/visitor/sessions`. El formato exacto del token
 * (22 caracteres base64url) NO se valida aquí: un token mal formado debe dar
 * la misma respuesta que uno desconocido (sin oráculo), así que la comprobación
 * vive en `VisitorSessionService`. Aquí solo se acota el tamaño.
 */
export class CreateVisitorSessionDto {
  @ApiProperty({
    description:
      'Token de acceso del condominio, el que lleva el QR impreso en la entrada',
    maxLength: 128,
  })
  @IsString()
  @MaxLength(128)
  accessToken: string;
}

export class VisitorSessionResponseDto {
  @ApiProperty({
    description:
      'Sesión firmada de 20 minutos; se envía en el header X-Visitor-Token',
  })
  visitorToken: string;

  @ApiProperty({ description: 'Vencimiento de la sesión (ISO 8601)' })
  expiresAt: string;

  @ApiProperty({
    description: 'Datos públicos del condominio',
    example: { name: 'Condominio San Lorenzo' },
  })
  condominium: { name: string };

  @ApiProperty({
    description:
      'true si se presentó la sesión vigente (X-Visitor-Token) y la nueva conserva su identificador',
  })
  renewed: boolean;
}
