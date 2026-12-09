import {
  IsEnum,
  IsOptional,
  IsString,
  IsObject,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { AuditAction, AuditModule } from '../entities/audit-log.entity';

export class CreateAuditLogDto {
  @IsEnum(AuditModule)
  module: AuditModule;

  @IsEnum(AuditAction)
  action: AuditAction;

  @IsOptional()
  @IsString()
  userId?: string;

  /** Condominio del evento (P5); `null`/ausente = sin condominio (solo super-admin lo lee). */
  @IsOptional()
  @IsUUID('all')
  organizationId?: string | null;

  @IsOptional()
  @IsString()
  entityId?: string;

  @IsOptional()
  @IsString()
  entityType?: string;

  /** Texto corto y legible de la entidad (ver `AuditLog.entityLabel`); sin nombres de personas. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  entityLabel?: string | null;

  @IsOptional()
  @IsObject()
  oldValue?: unknown;

  @IsOptional()
  @IsObject()
  newValue?: unknown;

  @IsOptional()
  @IsObject()
  metadata?: {
    ip?: string;
    userAgent?: string;
    requestId?: string;
    endpoint?: string;
    method?: string;
    statusCode?: number;
    duration?: number;
  };

  @IsOptional()
  @IsString()
  description?: string;
}
