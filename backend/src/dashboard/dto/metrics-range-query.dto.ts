import { ApiProperty } from '@nestjs/swagger';
import { IsDefined } from 'class-validator';
import { IsIsoInstant } from '../../pedestrian-passages/dto/iso-instant';

/**
 * Rango de las métricas: instantes ISO 8601 con hora y zona, obligatorios.
 * Que `to > from` y el máximo de 90 días los valida
 * `parseMetricsRange` (misma regla para el resumen y la exportación).
 */
export class MetricsRangeQueryDto {
  @ApiProperty({
    description: 'Desde (inclusive), ISO 8601 con hora y zona',
    example: '2026-12-01T00:00:00-03:00',
  })
  @IsDefined({ message: 'from es obligatorio (fecha ISO 8601 con zona)' })
  @IsIsoInstant()
  from!: string;

  @ApiProperty({
    description: 'Hasta (inclusive), ISO 8601 con hora y zona',
    example: '2026-12-08T23:59:59.999-03:00',
  })
  @IsDefined({ message: 'to es obligatorio (fecha ISO 8601 con zona)' })
  @IsIsoInstant()
  to!: string;
}
