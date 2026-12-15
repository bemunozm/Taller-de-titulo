import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsUUID,
} from 'class-validator';

/** Tope de ids por pedido (el centro de avisos pagina de a 100). */
export const MAX_NOTIFICATION_IDS = 100;

export class MarkAsReadDto {
  @ApiProperty({
    description: 'IDs de las notificaciones a marcar como leídas',
    example: ['2f6c7f5e-8f4d-4e6b-9b61-3f1f0a5b7a10'],
    maxItems: MAX_NOTIFICATION_IDS,
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(MAX_NOTIFICATION_IDS)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  notificationIds: string[];
}
