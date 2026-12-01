import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { HUB_ACCESS_TYPES, type HubAccessType } from '../hub-access-type';

/**
 * Body de `POST /access/manual-open`. Solo el tipo de acceso: el condominio
 * NUNCA viene del cliente (sale de la sesión).
 */
export class ManualOpenDto {
  @ApiProperty({
    enum: HUB_ACCESS_TYPES,
    description: 'Acceso a abrir: portón vehicular o puerta peatonal',
  })
  @IsIn(HUB_ACCESS_TYPES)
  type!: HubAccessType;
}
