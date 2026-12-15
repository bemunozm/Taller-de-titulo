import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { AuditAction, AuditModule } from '../entities/audit-log.entity';
import { AUDIT_KINDS, type AuditKind } from '../audit-catalog';

/** Largo máximo del término de búsqueda (se acota también en el servicio). */
export const AUDIT_SEARCH_MAX_LENGTH = 100;

/** Tope de filas por página de la bitácora. */
export const AUDIT_MAX_PAGE_SIZE = 200;

/** Tope de filas por página del historial de una entidad. */
export const AUDIT_ENTITY_HISTORY_MAX_PAGE_SIZE = 100;

/**
 * `?flag=true|false|1|0` → booleano. `@Type(() => Boolean)` no sirve: el texto
 * `"false"` es truthy. Cualquier otro valor llega sin tocar y lo rechaza
 * `@IsBoolean()`.
 */
export function toBooleanQuery({ value }: { value: unknown }): unknown {
  if (value === 'true' || value === '1') {
    return true;
  }
  if (value === 'false' || value === '0') {
    return false;
  }
  return value;
}

/**
 * Filtros comunes de la bitácora: los de la lista (`GET /audit`) y los de las
 * estadísticas (`GET /audit/stats`) son LOS MISMOS, para que las cifras de
 * arriba describan exactamente las filas de abajo.
 */
export class AuditFilterDto {
  /** Agrupación: cambios, apertura del portón, sesiones, privacidad o todo. */
  @IsOptional()
  @IsIn(AUDIT_KINDS)
  kind?: AuditKind = 'all';

  /** Incluye las lecturas (`READ`). Por defecto se excluyen. */
  @IsOptional()
  @Transform(toBooleanQuery)
  @IsBoolean()
  includeReads?: boolean = false;

  @IsOptional()
  @IsEnum(AuditModule)
  module?: AuditModule;

  @IsOptional()
  @IsEnum(AuditAction)
  action?: AuditAction;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  userId?: string;

  /** Solo el super administrador; para los demás se ignora (ya están acotados). */
  @IsOptional()
  @IsUUID('all')
  organizationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  entityType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  entityId?: string;

  @IsOptional()
  @IsDateString()
  startDate?: string;

  @IsOptional()
  @IsDateString()
  endDate?: string;

  /** Busca (sin distinguir mayúsculas) en descripción, rótulo de la entidad y nombre o correo del actor. */
  @IsOptional()
  @IsString()
  @MaxLength(AUDIT_SEARCH_MAX_LENGTH)
  search?: string;
}

export class QueryAuditLogsDto extends AuditFilterDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(AUDIT_MAX_PAGE_SIZE)
  limit?: number = 20;
}

/** `GET /audit/people`: actores con actividad en el rango. */
export class AuditPeopleQueryDto {
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @IsOptional()
  @IsDateString()
  endDate?: string;

  /** Solo el super administrador. */
  @IsOptional()
  @IsUUID('all')
  organizationId?: string;
}

/** `GET /audit/entity/:entityType/:entityId`. */
export class AuditEntityHistoryQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(AUDIT_ENTITY_HISTORY_MAX_PAGE_SIZE)
  limit?: number = 50;
}
