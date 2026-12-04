import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { DOOR_ACCESS_TYPES, type DoorAccessType } from '../hub-access-type';

/**
 * Body de `POST /access/manual-open`. El condominio sale de la sesión; solo el
 * super-admin (sin condominio propio) lo indica con `organizationId`.
 */
export class ManualOpenDto {
  @ApiProperty({
    enum: DOOR_ACCESS_TYPES,
    description: 'Acceso a abrir: portón vehicular o puerta peatonal',
  })
  @IsIn(DOOR_ACCESS_TYPES)
  type!: DoorAccessType;

  @ApiPropertyOptional({
    description:
      'Condominio donde abrir. SOLO lo respeta el super-admin (que debe indicarlo y el condominio debe existir); un usuario normal que envíe otro condominio recibe 403.',
  })
  @IsOptional()
  @IsUUID()
  organizationId?: string;
}
