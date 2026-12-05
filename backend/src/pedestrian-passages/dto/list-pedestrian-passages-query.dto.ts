import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import {
  DEFAULT_ANOMALIES_LIMIT,
  MAX_ANOMALIES_LIMIT,
  MAX_ANOMALIES_OFFSET,
} from '../../anomalies/dto/list-anomalies-query.dto';
import {
  PASSAGE_DIRECTIONS,
  type PassageDirection,
} from '../pedestrian-passage.types';
import { IsIsoInstant } from './iso-instant';

// Misma paginación que `GET /anomalies` (mismos nombres y topes): se
// reutilizan las constantes para que no diverjan.
export const DEFAULT_PASSAGES_LIMIT = DEFAULT_ANOMALIES_LIMIT;
export const MAX_PASSAGES_LIMIT = MAX_ANOMALIES_LIMIT;
export const MAX_PASSAGES_OFFSET = MAX_ANOMALIES_OFFSET;

/** Query de `GET /pedestrian-passages` (todos los filtros son opcionales). */
export class ListPedestrianPassagesQueryDto {
  @ApiPropertyOptional({ description: 'Id (UUID) de la cámara' })
  @IsOptional()
  @IsUUID()
  cameraId?: string;

  @ApiPropertyOptional({ enum: PASSAGE_DIRECTIONS })
  @IsOptional()
  @IsIn(PASSAGE_DIRECTIONS, {
    message: `direction debe ser uno de: ${PASSAGE_DIRECTIONS.join(', ')}`,
  })
  direction?: PassageDirection;

  @ApiPropertyOptional({
    description: 'Desde (inclusive), ISO 8601 con hora y zona',
    example: '2026-12-04T00:00:00.000Z',
  })
  @IsOptional()
  @IsIsoInstant()
  from?: string;

  @ApiPropertyOptional({
    description: 'Hasta (inclusive), ISO 8601 con hora y zona',
    example: '2026-12-04T23:59:59.999Z',
  })
  @IsOptional()
  @IsIsoInstant()
  to?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: MAX_PASSAGES_LIMIT,
    default: DEFAULT_PASSAGES_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PASSAGES_LIMIT)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_PASSAGES_OFFSET)
  offset?: number;
}

/** Query de `GET /pedestrian-passages/stats`: `from` y `to` son obligatorios. */
export class PedestrianPassageStatsQueryDto {
  @ApiProperty({
    description: 'Desde (inclusive), ISO 8601 con hora y zona',
    example: '2026-12-04T00:00:00.000Z',
  })
  @IsIsoInstant()
  from: string;

  @ApiProperty({
    description: 'Hasta (inclusive), ISO 8601 con hora y zona',
    example: '2026-12-04T23:59:59.999Z',
  })
  @IsIsoInstant()
  to: string;

  @ApiPropertyOptional({ description: 'Id (UUID) de la cámara' })
  @IsOptional()
  @IsUUID()
  cameraId?: string;
}
