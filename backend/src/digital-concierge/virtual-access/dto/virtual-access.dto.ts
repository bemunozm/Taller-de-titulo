import { ApiProperty } from '@nestjs/swagger';

/** Documentación Swagger de `VirtualAccessStatus`. */
export class VirtualAccessStatusDto {
  @ApiProperty({
    description:
      'Nombre público del condominio (el mismo de condominium.name en POST /concierge/visitor/sessions); para rotular el afiche',
  })
  condominiumName: string;

  @ApiProperty({ description: 'El QR impreso está funcionando' })
  enabled: boolean;

  @ApiProperty({
    nullable: true,
    type: String,
    description:
      'Token que codifica el QR del afiche (22 caracteres base64url); null si está deshabilitado',
  })
  accessToken: string | null;

  @ApiProperty({ nullable: true, type: String, description: 'ISO 8601' })
  createdAt: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Última rotación del token (ISO 8601); null si nunca se rotó',
  })
  rotatedAt: string | null;
}
