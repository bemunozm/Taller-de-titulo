import { Controller, Get, Param, Query, Req, UseGuards } from '@nestjs/common';
import { ParseUuidLowercasePipe } from '../common/validation/parse-uuid-lowercase.pipe';
import type { Request } from 'express';
import { AuditService, type AuditReader } from './audit.service';
import {
  AuditEntityHistoryQueryDto,
  AuditFilterDto,
  AuditPeopleQueryDto,
  QueryAuditLogsDto,
} from './dto/query-audit-logs.dto';
import { buildAuditCatalog } from './audit-catalog';
import { AuthGuard } from '../auth/auth.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import type { TenantContext } from '../common/tenant/tenant-context.types';

/** Request con el `tenantContext` que deja `TenantInterceptor` (global). */
type AuditRequest = Request & { tenantContext?: TenantContext };

/**
 * Quién lee (Fase 4 · P5): super-admin, todo; el resto, solo su condominio
 * (ver `AuditReader`). Sin `tenantContext` resuelto: ni super-admin ni
 * condominio, así que no lee nada (fail-closed).
 */
export function auditReaderOf(req: AuditRequest): AuditReader {
  return {
    isSuperAdmin: req.tenantContext?.isSuperAdmin === true,
    organizationId: req.tenantContext?.organizationId ?? null,
  };
}

@Controller('audit')
@UseGuards(AuthGuard, AuthorizationGuard)
export class AuditController {
  constructor(private readonly auditService: AuditService) {}

  /** Bitácora filtrada y paginada en el servidor (`{ data, meta }`). */
  @Get()
  @RequirePermissions('audit.read')
  findAll(@Query() query: QueryAuditLogsDto, @Req() req: AuditRequest) {
    return this.auditService.findAll(query, auditReaderOf(req));
  }

  /** Cifras de la bitácora con los mismos filtros que la lista (sin `page`/`limit`). */
  @Get('stats')
  @RequirePermissions('audit.read')
  getStats(@Query() query: AuditFilterDto, @Req() req: AuditRequest) {
    return this.auditService.getStats(query, auditReaderOf(req));
  }

  /** Personas con actividad en el rango, para el filtro "Persona". */
  @Get('people')
  @RequirePermissions('audit.read')
  getPeople(@Query() query: AuditPeopleQueryDto, @Req() req: AuditRequest) {
    return this.auditService.getPeople(query, auditReaderOf(req));
  }

  /** Qué módulos, acciones y tipos de entidad tienen emisor (qué ofrecer en los filtros). */
  @Get('catalog')
  @RequirePermissions('audit.read')
  getCatalog() {
    return buildAuditCatalog();
  }

  @Get('entity/:entityType/:entityId')
  @RequirePermissions('audit.read')
  getEntityHistory(
    @Param('entityType') entityType: string,
    @Param('entityId') entityId: string,
    @Query() query: AuditEntityHistoryQueryDto,
    @Req() req: AuditRequest,
  ) {
    return this.auditService.getEntityHistory(
      entityType,
      entityId,
      auditReaderOf(req),
      query,
    );
  }

  @Get(':id')
  @RequirePermissions('audit.read')
  findOne(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @Req() req: AuditRequest,
  ) {
    return this.auditService.findOne(id, auditReaderOf(req));
  }
}
