import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import { IsIsoInstant } from '../../pedestrian-passages/dto/iso-instant';
import {
  DEFAULT_ATTEMPTS_LIMIT,
  MAX_ATTEMPTS_LIMIT,
  MAX_ATTEMPTS_OFFSET,
} from './list-attempts-query.dto';
import {
  CROSSING_READ_BY,
  type CrossingReadBy,
} from '../entities/vehicle-crossing.entity';

/** Query de `GET /detections/vehicle-crossings` (todos los filtros son opcionales). */
export class ListVehicleCrossingsQueryDto {
  @ApiPropertyOptional({ description: 'Desde (inclusive), ISO 8601 con zona' })
  @IsOptional()
  @IsIsoInstant()
  from?: string;

  @ApiPropertyOptional({ description: 'Hasta (inclusive), ISO 8601 con zona' })
  @IsOptional()
  @IsIsoInstant()
  to?: string;

  @ApiPropertyOptional({ description: 'Id (UUID) de la cámara' })
  @IsOptional()
  @IsUUID()
  cameraId?: string;

  @ApiPropertyOptional({ enum: CROSSING_READ_BY })
  @IsOptional()
  @IsIn(CROSSING_READ_BY)
  readBy?: CrossingReadBy;

  @ApiPropertyOptional({
    description:
      "'true' = solo cruces de la cámara de conteo; 'false' = solo diagnóstico",
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  counted?: boolean;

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
