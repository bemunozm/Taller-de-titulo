import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ParseUuidLowercasePipe } from '../common/validation/parse-uuid-lowercase.pipe';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { LogsService } from './logs.service';
import {
  GetLogsQueryDto,
  GetLogsStatsQueryDto,
} from './dto/get-logs-query.dto';
import { AuthGuard } from '../auth/auth.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { CurrentTenant } from '../common/tenant/tenant-actor';
import type { TenantContext } from '../common/tenant/tenant-context.types';

/**
 * Logs del sistema (Fase 4 · P5): son de plataforma, sin condominio. Solo el
 * super-admin los lee (chequeo explícito en LogsService, 403 para el resto).
 */
@ApiTags('System Logs')
@Controller('logs')
@UseGuards(AuthGuard, AuthorizationGuard)
@ApiBearerAuth('JWT-auth')
export class LogsController {
  constructor(private readonly logsService: LogsService) {}

  @Get()
  @RequirePermissions('logs.read')
  @ApiOperation({
    summary: 'Obtener logs del sistema',
    description:
      'Retorna logs filtrados de comunicación entre servicios, APIs externas y eventos del sistema. Solo super-admin (403 para el resto).',
  })
  @ApiResponse({
    status: 200,
    description: 'Lista de logs paginada',
    schema: {
      type: 'object',
      properties: {
        data: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', example: 'uuid-123' },
              level: { type: 'string', example: 'INFO' },
              type: { type: 'string', example: 'HTTP_REQUEST' },
              service: { type: 'string', example: 'MEDIAMTX' },
              message: {
                type: 'string',
                example: 'POST /v3/paths/add - 200 (150ms)',
              },
              statusCode: { type: 'number', example: 200 },
              responseTime: { type: 'number', example: 150 },
              createdAt: { type: 'string', example: '2024-12-01T10:30:00Z' },
            },
          },
        },
        meta: {
          type: 'object',
          properties: {
            total: { type: 'number', example: 1523 },
            page: { type: 'number', example: 1 },
            limit: { type: 'number', example: 50 },
            totalPages: { type: 'number', example: 31 },
          },
        },
      },
    },
  })
  getLogs(
    @Query() query: GetLogsQueryDto,
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.logsService.getLogs(query, tenant);
  }

  @Get('stats')
  @RequirePermissions('logs.read')
  @ApiOperation({
    summary: 'Obtener estadísticas de logs',
    description: 'Retorna estadísticas agregadas de logs del sistema',
  })
  @ApiResponse({
    status: 200,
    description: 'Estadísticas de logs',
    schema: {
      type: 'object',
      properties: {
        totalLogs: { type: 'number', example: 15234 },
        errorCount: { type: 'number', example: 45 },
        averageResponseTime: { type: 'number', example: 125 },
        medianResponseTime: { type: 'number', example: 90 },
        byLevel: {
          type: 'object',
          example: { INFO: 12000, WARN: 2189, ERROR: 45 },
        },
        byType: {
          type: 'object',
          example: {
            HTTP_REQUEST: 5000,
            HTTP_RESPONSE: 5000,
            MEDIAMTX_API: 3000,
          },
        },
        byService: {
          type: 'object',
          example: { BACKEND: 8000, MEDIAMTX: 4000, WORKER_PYTHON: 3234 },
        },
        topErrors: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              message: { type: 'string' },
              count: { type: 'number', example: 12 },
              lastAt: { type: 'string', example: '2026-12-08T10:30:00.000Z' },
            },
          },
        },
      },
    },
  })
  getStats(
    @CurrentTenant() tenant: TenantContext,
    @Query() query: GetLogsStatsQueryDto,
  ) {
    return this.logsService.getStats(tenant, query.startDate, query.endDate);
  }

  /** Declarada DESPUÉS de `stats`: si no, "stats" se leería como un id. */
  @Get(':id')
  @RequirePermissions('logs.read')
  @ApiOperation({
    summary: 'Detalle de un registro técnico',
    description:
      'Retorna el registro completo (cuerpos de request/response, metadatos, traza), redactado al leer. Solo super-admin (403 para el resto); 404 si no existe.',
  })
  getLog(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentTenant() tenant: TenantContext,
  ) {
    return this.logsService.getLog(id, tenant);
  }
}
