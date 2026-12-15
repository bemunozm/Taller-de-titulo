import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { CLOCK_TIME_PATTERN } from '../preferences/do-not-disturb';

/** Tope de cambios por pedido: el catálogo tiene menos de 30 avisos. */
export const MAX_PREFERENCE_CHANGES = 60;

/**
 * Cambio de un aviso. Cada canal es opcional: `true`/`false` lo fija, `null`
 * lo devuelve al valor de fábrica y omitirlo lo deja como está.
 */
export class NotificationPreferenceChangeDto {
  @ApiPropertyOptional({ example: 'visit.arrived' })
  @IsString()
  @MaxLength(64)
  eventKey: string;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'Dentro de Vigilia. No se puede apagar en los avisos bloqueados. `null`: valor de fábrica.',
  })
  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsBoolean()
  inApp?: boolean | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'Con la app cerrada. Solo en los avisos que se pueden enviar así. `null`: valor de fábrica.',
  })
  @IsOptional()
  @ValidateIf((_object, value) => value !== null)
  @IsBoolean()
  push?: boolean | null;
}

export class DoNotDisturbChangeDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    example: '22:00',
    description: 'HH:mm, hora de Chile',
  })
  @IsOptional()
  @IsString()
  @Matches(CLOCK_TIME_PATTERN, { message: 'from debe tener el formato HH:mm' })
  from?: string;

  @ApiPropertyOptional({
    example: '07:00',
    description: 'HH:mm, hora de Chile',
  })
  @IsOptional()
  @IsString()
  @Matches(CLOCK_TIME_PATTERN, { message: 'to debe tener el formato HH:mm' })
  to?: string;

  @ApiPropertyOptional({
    description:
      'Lo urgente (lo que pide respuesta y las alertas de seguridad) suena igual',
  })
  @IsOptional()
  @IsBoolean()
  allowUrgent?: boolean;
}

export class UpdateNotificationPreferencesDto {
  @ApiPropertyOptional({ type: [NotificationPreferenceChangeDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_PREFERENCE_CHANGES)
  @ValidateNested({ each: true })
  @Type(() => NotificationPreferenceChangeDto)
  preferences?: NotificationPreferenceChangeDto[];

  @ApiPropertyOptional({ type: DoNotDisturbChangeDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => DoNotDisturbChangeDto)
  doNotDisturb?: DoNotDisturbChangeDto;
}
