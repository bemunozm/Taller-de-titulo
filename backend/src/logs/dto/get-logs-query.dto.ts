import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  IsInt,
  Min,
  Max,
  MaxLength,
  IsDateString,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { LogLevel, LogType, ServiceName } from '../entities/system-log.entity';

/** Tope de filas por página de los registros técnicos. */
export const LOGS_MAX_PAGE_SIZE = 200;

const LOG_LEVELS = Object.values(LogLevel);
const LEVEL_MESSAGE = `level debe ser uno o varios (separados por coma) de: ${Object.values(LogLevel).join(', ')}`;

/**
 * `level=ERROR,FATAL` (o `level=ERROR&level=FATAL`) -> `['ERROR', 'FATAL']`.
 * Un solo valor sigue siendo válido. Los valores raros pasan tal cual y los
 * rechaza la validación del enum.
 */
function toLevelList(value: unknown): unknown {
  const parts: unknown[] = Array.isArray(value) ? value : [value];
  if (!parts.every((part) => typeof part === 'string')) {
    return value;
  }
  return parts.flatMap((part) => part.split(',')).map((part) => part.trim());
}

export class GetLogsQueryDto {
  @ApiPropertyOptional({
    description:
      'Nivel de log. Admite varios separados por coma (ERROR,FATAL); sin repetidos.',
    enum: LogLevel,
    isArray: true,
    example: 'ERROR,FATAL',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => toLevelList(value))
  @IsArray({ message: LEVEL_MESSAGE })
  @ArrayMinSize(1, { message: LEVEL_MESSAGE })
  @ArrayMaxSize(LOG_LEVELS.length, { message: LEVEL_MESSAGE })
  @ArrayUnique({ message: 'level no admite valores repetidos' })
  @IsEnum(LogLevel, { each: true, message: LEVEL_MESSAGE })
  level?: LogLevel[];

  @ApiPropertyOptional({
    description: 'Tipo de log',
    enum: LogType,
    example: LogType.HTTP_REQUEST,
  })
  @IsOptional()
  @IsEnum(LogType)
  type?: LogType;

  @ApiPropertyOptional({
    description: 'Servicio origen',
    enum: ServiceName,
    example: ServiceName.MEDIAMTX,
  })
  @IsOptional()
  @IsEnum(ServiceName)
  service?: ServiceName;

  @ApiPropertyOptional({
    description: 'Búsqueda en mensaje o URL',
    example: 'error connection',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({
    description: 'Código de estado HTTP',
    example: 500,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  statusCode?: number;

  @ApiPropertyOptional({
    description: 'ID de correlación para rastreo',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @IsOptional()
  @IsString()
  correlationId?: string;

  @ApiPropertyOptional({
    description: 'Fecha inicio (ISO 8601)',
    example: '2024-01-01T00:00:00Z',
  })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({
    description: 'Fecha fin (ISO 8601)',
    example: '2024-12-31T23:59:59Z',
  })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({
    description: 'Página actual',
    example: 1,
    default: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({
    description: 'Registros por página',
    example: 50,
    default: 50,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(LOGS_MAX_PAGE_SIZE)
  limit?: number = 50;
}

/** `GET /logs/stats`: el mismo rango que la lista; sin paginación. */
export class GetLogsStatsQueryDto {
  @ApiPropertyOptional({ description: 'Fecha inicio (ISO 8601)' })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({ description: 'Fecha fin (ISO 8601)' })
  @IsOptional()
  @IsDateString()
  endDate?: string;
}
