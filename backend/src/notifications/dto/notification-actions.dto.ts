import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  Max,
  Min,
} from 'class-validator';
import {
  NotificationPriority,
  NotificationType,
} from '../entities/notification.entity';

/** Antigüedad mínima y máxima de `POST /notifications/delete-old`. */
export const DELETE_OLD_MIN_DAYS = 7;
export const DELETE_OLD_MAX_DAYS = 365;
export const DELETE_OLD_DEFAULT_DAYS = 30;

export class DeleteOldNotificationsDto {
  @ApiPropertyOptional({
    description: `Borra los avisos LEÍDOS con más de estos días (entero entre ${DELETE_OLD_MIN_DAYS} y ${DELETE_OLD_MAX_DAYS}; por defecto ${DELETE_OLD_DEFAULT_DAYS})`,
    minimum: DELETE_OLD_MIN_DAYS,
    maximum: DELETE_OLD_MAX_DAYS,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && /^\d{1,6}$/.test(value)
      ? Number.parseInt(value, 10)
      : value,
  )
  @IsInt()
  @Min(DELETE_OLD_MIN_DAYS)
  @Max(DELETE_OLD_MAX_DAYS)
  daysOld?: number;
}

/** Cuerpo de `POST /notifications/test` (solo pruebas; exige `notifications.create`). */
export class SendTestNotificationDto {
  @ApiPropertyOptional({
    enum: NotificationType,
    description: 'Tipo legado con el que se guarda el aviso de prueba',
  })
  @IsOptional()
  @IsEnum(NotificationType)
  type?: NotificationType;

  @ApiPropertyOptional({
    description:
      'Si pide respuesta (vence a los 5 minutos y nadie la resuelve)',
  })
  @IsOptional()
  @IsBoolean()
  requiresAction?: boolean;

  @ApiPropertyOptional({ enum: NotificationPriority })
  @IsOptional()
  @IsEnum(NotificationPriority)
  priority?: NotificationPriority;
}
