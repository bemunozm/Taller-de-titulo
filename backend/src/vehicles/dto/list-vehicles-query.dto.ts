import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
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

// Same pagination caps as `GET /anomalies` and `GET /detections/plates/attempts`.
export const DEFAULT_VEHICLES_LIMIT = DEFAULT_ANOMALIES_LIMIT;
export const MAX_VEHICLES_LIMIT = MAX_ANOMALIES_LIMIT;
export const MAX_VEHICLES_OFFSET = MAX_ANOMALIES_OFFSET;

/**
 * Tabs of the vehicles list, by what the gate does with the vehicle:
 *  - `residents`: access level `residente`;
 *  - `visits`: access level `visitante`;
 *  - `service`: access level `servicio` AND any other value (null or an
 *    unrecognised legacy literal), because the gate treats all of them the
 *    same way (the concierge decides).
 */
export const VEHICLE_GROUPS = ['residents', 'visits', 'service'] as const;
export type VehicleGroup = (typeof VEHICLE_GROUPS)[number];

export const VEHICLE_SORTS = ['activity', 'plate', 'recent'] as const;
export type VehicleSort = (typeof VEHICLE_SORTS)[number];

/** Default order: most recent gate activity first, never-seen vehicles last. */
export const DEFAULT_VEHICLE_SORT: VehicleSort = 'activity';

/** `"true"`/`"false"` (query string) to boolean; anything else is left to the validator. */
function toBoolean({ value }: { value: unknown }): unknown {
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  return value;
}

/** Query of `GET /vehicles` (every filter is optional). */
export class ListVehiclesQueryDto {
  @ApiPropertyOptional({
    minimum: 1,
    maximum: MAX_VEHICLES_LIMIT,
    default: DEFAULT_VEHICLES_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_VEHICLES_LIMIT)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_VEHICLES_OFFSET)
  offset?: number;

  @ApiPropertyOptional({
    description:
      'Texto a buscar (literal, sin comodines) en patente (normalizada), marca, modelo y nombre del propietario',
    maxLength: MAX_SEARCH_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_SEARCH_LENGTH)
  search?: string;

  @ApiPropertyOptional({
    enum: VEHICLE_GROUPS,
    description:
      'Grupo por nivel de acceso. "service" incluye servicio, sin nivel y valores no reconocidos',
  })
  @IsOptional()
  @IsIn(VEHICLE_GROUPS, {
    message: `group debe ser uno de: ${VEHICLE_GROUPS.join(', ')}`,
  })
  group?: VehicleGroup;

  @ApiPropertyOptional({
    description:
      'true: solo activos; false: solo inactivos; ausente: todos (activos e inactivos)',
  })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  active?: boolean;

  @ApiPropertyOptional({
    enum: VEHICLE_SORTS,
    default: DEFAULT_VEHICLE_SORT,
    description:
      'activity: último paso por el portón (más reciente primero, sin pasos al final); plate: patente A-Z; recent: fecha de registro',
  })
  @IsOptional()
  @IsIn(VEHICLE_SORTS, {
    message: `sort debe ser uno de: ${VEHICLE_SORTS.join(', ')}`,
  })
  sort?: VehicleSort;
}

/** Query of `GET /vehicles/:id/passages`. */
export const DEFAULT_PASSAGES_LIMIT = 3;
export const MAX_PASSAGES_LIMIT = 20;

export class ListVehiclePassagesQueryDto {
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
}
