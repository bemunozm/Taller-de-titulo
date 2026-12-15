import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { NOTIFICATION_TOPICS } from '../catalog/notification-catalog';
import type { NotificationTopic } from '../catalog/notification-catalog';
import { NotificationType } from '../entities/notification.entity';

/** Tope de avisos por página. */
export const MAX_NOTIFICATIONS_PAGE_SIZE = 100;
export const DEFAULT_NOTIFICATIONS_PAGE_SIZE = 20;

/** `true`/`false` (texto o booleano) de un parámetro de query; otro valor se deja para que lo rechace `IsBoolean`. */
function toBoolean({ value }: { value: unknown }): unknown {
  if (value === 'true' || value === true) return true;
  if (value === 'false' || value === false) return false;
  return value;
}

function toInteger({ value }: { value: unknown }): unknown {
  if (typeof value === 'string' && /^-?\d{1,9}$/.test(value)) {
    return Number.parseInt(value, 10);
  }
  return value;
}

/** Query de `GET /notifications`: los avisos del usuario de la sesión. */
export class GetNotificationsDto {
  @ApiPropertyOptional({
    description:
      'Solo los no leídos (`true`) o solo los leídos (`false`). Sinónimo de `read` invertido.',
  })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  unread?: boolean;

  @ApiPropertyOptional({
    description:
      'Filtrar por estado de lectura (compatibilidad: prefiere `unread`)',
  })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  read?: boolean;

  @ApiPropertyOptional({
    description:
      '`true`: solo los que piden respuesta y siguen pendientes (vigentes); `false`: solo los que no piden respuesta',
  })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  needsResponse?: boolean;

  @ApiPropertyOptional({ enum: NOTIFICATION_TOPICS })
  @IsOptional()
  @IsEnum(NOTIFICATION_TOPICS)
  topic?: NotificationTopic;

  @ApiPropertyOptional({
    description: 'Tipo legado (compatibilidad)',
    enum: NotificationType,
  })
  @IsOptional()
  @IsEnum(NotificationType)
  type?: NotificationType;

  @ApiPropertyOptional({
    description:
      'Texto a buscar en el título y en el mensaje (máx. 100 caracteres)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({
    description:
      'Cursor de la página siguiente (`nextCursor` de la respuesta anterior)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  cursor?: string;

  @ApiPropertyOptional({
    description:
      'Página (compatibilidad: prefiere `cursor`). Se ignora si viene `cursor`.',
    minimum: 1,
  })
  @IsOptional()
  @Transform(toInteger)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page?: number;

  @ApiPropertyOptional({
    description: `Avisos por página (por defecto ${DEFAULT_NOTIFICATIONS_PAGE_SIZE}, máximo ${MAX_NOTIFICATIONS_PAGE_SIZE})`,
    minimum: 1,
    maximum: MAX_NOTIFICATIONS_PAGE_SIZE,
  })
  @IsOptional()
  @Transform(toInteger)
  @IsInt()
  @Min(1)
  @Max(MAX_NOTIFICATIONS_PAGE_SIZE)
  limit?: number;
}
