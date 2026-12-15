import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  DEFAULT_ANOMALIES_LIMIT,
  MAX_ANOMALIES_LIMIT,
  MAX_ANOMALIES_OFFSET,
} from '../../anomalies/dto/list-anomalies-query.dto';
import { MAX_SEARCH_LENGTH } from '../../common/utils/like-pattern.util';
import { IsIsoInstant } from '../../pedestrian-passages/dto/iso-instant';
import { ATTEMPT_DECISIONS, type AttemptDecision } from '../access-decision';

// Misma paginación que `GET /anomalies` (mismos nombres y topes).
export const DEFAULT_ATTEMPTS_LIMIT = DEFAULT_ANOMALIES_LIMIT;
export const MAX_ATTEMPTS_LIMIT = MAX_ANOMALIES_LIMIT;
export const MAX_ATTEMPTS_OFFSET = MAX_ANOMALIES_OFFSET;

/** Query de `GET /detections/plates/attempts` (todos los filtros son opcionales). */
export class ListAttemptsQueryDto {
  @ApiPropertyOptional({ enum: ATTEMPT_DECISIONS })
  @IsOptional()
  @IsIn(ATTEMPT_DECISIONS, {
    message: `decision debe ser uno de: ${ATTEMPT_DECISIONS.join(', ')}`,
  })
  decision?: AttemptDecision;

  @ApiPropertyOptional({ description: 'Id de la cámara que leyó la patente' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  cameraId?: string;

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
    description:
      'Patente (o parte de ella): se normaliza a mayúsculas sin espacios ni símbolos',
    maxLength: MAX_SEARCH_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_SEARCH_LENGTH)
  search?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: MAX_ATTEMPTS_LIMIT,
    default: DEFAULT_ATTEMPTS_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_ATTEMPTS_LIMIT)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_ATTEMPTS_OFFSET)
  offset?: number;
}

/** Query de `GET /detections/plates/attempts/stats` (el rango es opcional). */
export class AttemptStatsQueryDto {
  @ApiProperty({
    required: false,
    description: 'Desde (inclusive), ISO 8601 con hora y zona',
  })
  @IsOptional()
  @IsIsoInstant()
  from?: string;

  @ApiProperty({
    required: false,
    description: 'Hasta (inclusive), ISO 8601 con hora y zona',
  })
  @IsOptional()
  @IsIsoInstant()
  to?: string;
}
