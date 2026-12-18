import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiQuery,
} from '@nestjs/swagger';
import { DashboardService } from './dashboard.service';
import { DashboardMetricsService } from './metrics/metrics.service';
import { MetricsRangeQueryDto } from './dto/metrics-range-query.dto';
import { AuthGuard } from '../auth/auth.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { TenantContextService } from '../common/tenant/tenant-context.service';
import { Auditable } from '../audit/decorators/auditable.decorator';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import type { AuditCaptureRequest } from '../audit/audit-capture';
import {
  DashboardQueryDto,
  VisitsTrendQueryDto,
  RecentActivityQueryDto,
  DetectionsQueryDto,
} from './dto/dashboard-query.dto';

/**
 * Fase 4 · P5.B (D12): cada ruta resuelve el condominio del actor
 * (`TenantContextService`) y lo pasa a `DashboardService`, que acota todos los
 * conteos y listados (ver su docstring). Super-admin: toda la plataforma.
 */
@ApiTags('Dashboard')
@ApiBearerAuth()
@Controller('dashboard')
@UseGuards(AuthGuard, AuthorizationGuard)
export class DashboardController {
  constructor(
    private readonly dashboardService: DashboardService,
    private readonly metricsService: DashboardMetricsService,
    private readonly tenantContext: TenantContextService,
  ) {}

  @Get('summary')
  @RequirePermissions('admin.dashboard')
  @ApiOperation({ summary: 'Obtener resumen completo del dashboard' })
  @ApiResponse({
    status: 200,
    description: 'Resumen del dashboard obtenido exitosamente',
  })
  @ApiResponse({ status: 401, description: 'No autorizado' })
  @ApiResponse({ status: 403, description: 'Sin permisos suficientes' })
  async getSummary(@Query() query: DashboardQueryDto) {
    return await this.dashboardService.getDashboardSummary(
      query,
      await this.tenantContext.getContext(),
    );
  }

  @Get('visits/trend')
  @RequirePermissions('admin.dashboard')
  @ApiOperation({ summary: 'Obtener tendencia de visitas por días' })
  @ApiResponse({
    status: 200,
    description: 'Tendencia de visitas obtenida exitosamente',
  })
  @ApiQuery({
    name: 'days',
    required: false,
    type: Number,
    description: 'Número de días (1-90)',
    example: 7,
  })
  async getVisitsTrend(@Query() query: VisitsTrendQueryDto) {
    return await this.dashboardService.getVisitsTrend(
      query,
      await this.tenantContext.getContext(),
    );
  }

  @Get('activity/recent')
  @RequirePermissions('admin.dashboard')
  @ApiOperation({ summary: 'Obtener actividad reciente del sistema' })
  @ApiResponse({
    status: 200,
    description: 'Actividad reciente obtenida exitosamente',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Límite de items (1-50)',
    example: 10,
  })
  @ApiQuery({
    name: 'type',
    required: false,
    enum: ['detection', 'visit', 'audit', 'error', 'notification'],
    description: 'Filtrar por tipo',
  })
  async getRecentActivity(@Query() query: RecentActivityQueryDto) {
    return await this.dashboardService.getRecentActivity(
      query,
      await this.tenantContext.getContext(),
    );
  }

  @Get('detections/latest')
  @RequirePermissions('admin.dashboard')
  @ApiOperation({ summary: 'Obtener últimas detecciones con detalles' })
  @ApiResponse({
    status: 200,
    description: 'Detecciones obtenidas exitosamente',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Límite de detecciones (1-100)',
    example: 10,
  })
  @ApiQuery({
    name: 'matchedOnly',
    required: false,
    type: Boolean,
    description: 'Solo mostrar con match',
    example: false,
  })
  async getLatestDetections(@Query() query: DetectionsQueryDto) {
    return await this.dashboardService.getLatestDetections(
      query,
      await this.tenantContext.getContext(),
    );
  }

  @Get('detections/hourly')
  @RequirePermissions('admin.dashboard')
  @ApiOperation({
    summary: 'Obtener distribución de detecciones por hora del día',
  })
  @ApiResponse({
    status: 200,
    description: 'Distribución horaria obtenida exitosamente',
  })
  async getDetectionsByHour() {
    return await this.dashboardService.getDetectionsByHour(
      await this.tenantContext.getContext(),
    );
  }

  @Get('cameras/activity')
  @RequirePermissions('admin.dashboard')
  @ApiOperation({ summary: 'Obtener actividad de detecciones por cámara' })
  @ApiResponse({
    status: 200,
    description: 'Actividad de cámaras obtenida exitosamente',
  })
  async getCameraActivity() {
    return await this.dashboardService.getCameraActivity(
      await this.tenantContext.getContext(),
    );
  }

  @Get('visits/distribution')
  @RequirePermissions('admin.dashboard')
  @ApiOperation({ summary: 'Obtener distribución de tipos de visitas' })
  @ApiResponse({
    status: 200,
    description: 'Distribución de visitas obtenida exitosamente',
  })
  async getVisitTypeDistribution() {
    return await this.dashboardService.getVisitTypeDistribution(
      await this.tenantContext.getContext(),
    );
  }

  @Get('errors/trends')
  @RequirePermissions('admin.dashboard')
  @ApiOperation({ summary: 'Obtener tendencias de errores por servicio' })
  @ApiResponse({
    status: 200,
    description: 'Tendencias de errores obtenidas exitosamente',
  })
  async getErrorTrends() {
    return await this.dashboardService.getErrorTrends(
      await this.tenantContext.getContext(),
    );
  }

  @Get('metrics/overview')
  @RequirePermissions('admin.dashboard')
  @ApiOperation({
    summary: 'Métricas consolidadas de la pantalla Métricas (por sección)',
    description:
      'Cada sección se calcula por separado y viene como { ok: true, data } o { ok: false }: si una falla, el resto se entrega igual. Días y horas en horario de Chile (America/Santiago). Rango máximo: 90 días.',
  })
  @ApiResponse({ status: 200, description: 'Métricas obtenidas' })
  @ApiResponse({
    status: 400,
    description:
      'Rango inválido (from/to ISO con zona, to > from, máx. 90 días)',
  })
  @ApiQuery({
    name: 'from',
    required: true,
    description: 'Desde, ISO 8601 con zona',
  })
  @ApiQuery({
    name: 'to',
    required: true,
    description: 'Hasta, ISO 8601 con zona',
  })
  async getMetricsOverview(@Query() query: MetricsRangeQueryDto) {
    return await this.metricsService.getOverview(
      query.from,
      query.to,
      await this.tenantContext.getContext(),
    );
  }

  @Get('metrics/response-time')
  @RequirePermissions('admin.dashboard')
  @ApiOperation({
    summary: 'Obtener métricas del tiempo de respuesta del sistema (legado)',
    deprecated: true,
    description:
      'Reemplazado por GET /dashboard/metrics/overview. Cuenta intentos de acceso (no detecciones) y los rangos period usan la hora del servidor.',
  })
  @ApiResponse({
    status: 200,
    description: 'Métricas de tiempo de respuesta obtenidas exitosamente',
    schema: {
      type: 'object',
      properties: {
        avgResponseTimeMs: {
          type: 'number',
          description: 'Tiempo promedio en milisegundos',
        },
        minResponseTimeMs: {
          type: 'number',
          description: 'Tiempo mínimo en milisegundos',
        },
        maxResponseTimeMs: {
          type: 'number',
          description: 'Tiempo máximo en milisegundos',
        },
        medianResponseTimeMs: {
          type: 'number',
          description: 'Mediana en milisegundos',
        },
        totalDetections: {
          type: 'number',
          description: 'Intentos de acceso con tiempo medido (no detecciones)',
        },
        detectionsUnder5s: {
          type: 'number',
          description: 'Intentos resueltos en 5 segundos o menos',
        },
        complianceRate: {
          type: 'number',
          description:
            'Porcentaje (0-100) de cumplimiento de la meta de 5 segundos',
        },
        byDecision: {
          type: 'object',
          description:
            'Por decisión (Permitido, Denegado, Pendiente, Expirado): promedio en ms y cantidad. En Pendiente el tiempo llega hasta AVISAR al conserje, no hasta que aprueba.',
          additionalProperties: {
            type: 'object',
            properties: {
              avgMs: { type: 'number' },
              count: { type: 'number' },
            },
          },
          example: {
            Permitido: { avgMs: 1800, count: 120 },
            Pendiente: { avgMs: 2100, count: 8 },
          },
        },
        slaTarget: { type: 'number', description: 'Meta en ms (5000)' },
        period: { type: 'string' },
        startDate: { type: 'string', format: 'date-time' },
        endDate: { type: 'string', format: 'date-time' },
      },
    },
  })
  @ApiQuery({
    name: 'period',
    required: false,
    enum: ['today', 'week', 'month', 'custom'],
    description: 'Período de tiempo',
    example: 'today',
  })
  async getResponseTimeMetrics(@Query() query: DashboardQueryDto) {
    return await this.dashboardService.getResponseTimeMetrics(
      query,
      await this.tenantContext.getContext(),
    );
  }

  @Get('metrics/plate-read-rate/detailed')
  @RequirePermissions('admin.dashboard')
  @Auditable({
    module: AuditModule.DETECTIONS,
    action: AuditAction.DATA_EXPORT,
    description: 'Exportación de la lectura de patentes',
    captureResponse: false,
  })
  @ApiOperation({
    summary:
      'Detalle de los cruces contados (lectura de patentes), para exportar',
    description:
      'Un cruce por vehículo contado (cámaras con countsTraffic), del más nuevo al más viejo, con cómo se leyó su patente (readBy) y la cámara que la leyó. Sin patente en ninguna forma. Tope de 5.000 filas: si hay más, truncated es true y total trae el conteo real. Fechas en ISO con zona. Queda registrada en la auditoría.',
  })
  @ApiResponse({
    status: 200,
    description: '{ range, rows, total, truncated }',
  })
  @ApiResponse({ status: 400, description: 'Rango inválido' })
  @ApiQuery({
    name: 'from',
    required: true,
    description: 'Desde, ISO 8601 con zona',
  })
  @ApiQuery({
    name: 'to',
    required: true,
    description: 'Hasta, ISO 8601 con zona',
  })
  async getPlateReadRateDetailed(
    @Query() query: MetricsRangeQueryDto,
    @Req() request: AuditCaptureRequest,
  ) {
    const result = await this.metricsService.getPlateReadExport(
      query.from,
      query.to,
      await this.tenantContext.getContext(),
    );
    request.auditNewValue = {
      range: result.range,
      rowCount: result.rows.length,
      total: result.total,
      truncated: result.truncated,
    };
    return result;
  }

  @Get('metrics/gate-response/detailed')
  @RequirePermissions('admin.dashboard')
  @Auditable({
    module: AuditModule.DETECTIONS,
    action: AuditAction.DATA_EXPORT,
    description: 'Exportación de la respuesta de apertura del portón',
    captureResponse: false,
  })
  @ApiOperation({
    summary:
      'Detalle de las aperturas medidas (respuesta del portón), para exportar',
    description:
      'Aperturas automáticas por patente con la cadena de instantes completa, de la más nueva a la más vieja (por openConfirmedAt), con el total y cada tramo en ms. Sin patente en ninguna forma. Tope de 5.000 filas. Queda registrada en la auditoría.',
  })
  @ApiResponse({
    status: 200,
    description: '{ range, rows, total, truncated }',
  })
  @ApiResponse({ status: 400, description: 'Rango inválido' })
  @ApiQuery({
    name: 'from',
    required: true,
    description: 'Desde, ISO 8601 con zona',
  })
  @ApiQuery({
    name: 'to',
    required: true,
    description: 'Hasta, ISO 8601 con zona',
  })
  async getGateResponseDetailed(
    @Query() query: MetricsRangeQueryDto,
    @Req() request: AuditCaptureRequest,
  ) {
    const result = await this.metricsService.getGateResponseExport(
      query.from,
      query.to,
      await this.tenantContext.getContext(),
    );
    request.auditNewValue = {
      range: result.range,
      rowCount: result.rows.length,
      total: result.total,
      truncated: result.truncated,
    };
    return result;
  }

  @Get('metrics/response-time/detailed')
  @RequirePermissions('admin.dashboard')
  @Auditable({
    module: AuditModule.DETECTIONS,
    action: AuditAction.DATA_EXPORT,
    description: 'Exportación de tiempos de respuesta',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Detalle de pasadas con tiempo de respuesta, para exportar',
    description:
      'Mismas pasadas que la sección response de metrics/overview, de la más nueva a la más vieja (por decidedAt). La patente sale enmascarada (plateMasked). Tope de 5.000 filas: si hay más, truncated es true y total trae el conteo real. Fechas en ISO con zona. Queda registrada en la auditoría.',
  })
  @ApiResponse({
    status: 200,
    description: '{ range, rows, total, truncated }',
  })
  @ApiResponse({ status: 400, description: 'Rango inválido' })
  @ApiQuery({
    name: 'from',
    required: true,
    description: 'Desde, ISO 8601 con zona',
  })
  @ApiQuery({
    name: 'to',
    required: true,
    description: 'Hasta, ISO 8601 con zona',
  })
  async getResponseTimeDetailed(
    @Query() query: MetricsRangeQueryDto,
    @Req() request: AuditCaptureRequest,
  ) {
    const result = await this.metricsService.getResponseTimeExport(
      query.from,
      query.to,
      await this.tenantContext.getContext(),
    );
    // Qué se exportó (rango normalizado y cuántas filas), sin las filas: la
    // patente ya sale enmascarada, pero la bitácora no guarda el contenido.
    request.auditNewValue = {
      range: result.range,
      rowCount: result.rows.length,
      total: result.total,
      truncated: result.truncated,
    };
    return result;
  }
}
