import {
  Controller,
  Post,
  Body,
  Get,
  UseGuards,
  Req,
  Param,
  Patch,
  Query,
  Res,
  type StreamableFile,
} from '@nestjs/common';
import { ParseUuidLowercasePipe } from '../common/validation/parse-uuid-lowercase.pipe';
import type { Response } from 'express';
import { imageResponse } from '../storage/send-image';
import { TenantContextService } from '../common/tenant/tenant-context.service';
import { RateLimit } from '../common/rate-limit/rate-limit.decorator';
import { BrowserSessionGuard } from '../common/http/browser-session.guard';
import { MANUAL_OPEN_PERMISSION } from '../common/constants/default-permissions.constant';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import {
  getUserPermissionNames,
  type UserWithPermissions,
} from '../auth/utils/permissions.util';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBody,
  ApiBearerAuth,
  ApiUnauthorizedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiParam,
} from '@nestjs/swagger';
import { DetectionsService } from './detections.service';
import { CreatePlateDetectionDto } from './dto/create-plate-detection.dto';
import { CreateAccessAttemptDto } from './dto/create-access-attempt.dto';
import {
  AttemptStatsQueryDto,
  ListAttemptsQueryDto,
} from './dto/list-attempts-query.dto';
import { RespondPendingDetectionDto } from './dto/respond-pending-detection.dto';
import { AuthGuard } from '../auth/auth.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import {
  ServiceApiKeyGuard,
  requireServiceKeyOrganizationId,
} from '../auth/guards/service-api-key.guard';
import type { ServiceKeyRequest } from '../auth/guards/service-api-key.guard';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { Auditable } from '../audit/decorators/auditable.decorator';
import {
  CurrentActor,
  familyScopeOf,
  type TenantActor,
} from '../common/tenant/tenant-actor';
import { optionalEmbeddedUserFor } from '../users/user-summary';
import { AuditSearchRecorder } from '../audit/audit-search-recorder';
import { normalizeChileanPlate } from '../common/utils/chilean-format.util';
import { AuditModule, AuditAction } from '../audit/entities/audit-log.entity';

/** Request HTTP de las rutas con sesión humana (AuthGuard puebla `user`). */
interface DetectionsHttpRequest {
  user: { id: string; name: string } & UserWithPermissions;
}

/**
 * Approving a pending pass opens the gate, so it needs the same permission as
 * the manual opening (super-admin counts: it holds every permission).
 */
function canOpenGate(
  req: DetectionsHttpRequest,
  tenantContext: TenantContext,
): boolean {
  return (
    tenantContext.isSuperAdmin ||
    getUserPermissionNames(req.user).includes(MANUAL_OPEN_PERMISSION)
  );
}

/** Ruta que se guarda en la auditoría de una búsqueda (sin query: lleva la patente sin enmascarar). */
const ATTEMPTS_ENDPOINT = '/detections/plates/attempts';

/** Lo que la auditoría de búsquedas lee de la request. */
interface SearchAuditedRequest {
  ip?: string;
  headers: { 'user-agent'?: string };
}

/** Mismo mensaje para ajena, de otra familia, anonimizada, inexistente o sin imagen. */
const IMAGE_NOT_FOUND = 'Imagen no encontrada';

/**
 * Fase 4 · P5.B (D12): las rutas de lectura y respuesta con sesión humana se
 * acotan al condominio del actor (`TenantContextService`; super-admin:
 * todo). El contexto se resuelve acá y se pasa al servicio, que no es
 * request-scoped por sí mismo. La ingesta (API key) ya estaba acotada al
 * condominio de la key.
 *
 * Fase 4 · P5.C: las lecturas de detecciones e intentos pasan además el
 * alcance por familia (`familyScopeOf`): sin `condominium.view-all` (el
 * Residente) solo las patentes de los vehículos de su familia. Reemplaza a
 * `@FilterByUser`/`UserFilterInterceptor`.
 */
@ApiTags('Detecciones y Control de Acceso')
@Controller('detections')
export class DetectionsController {
  constructor(
    private readonly plates: DetectionsService,
    private readonly tenantContext: TenantContextService,
    private readonly searchAudit: AuditSearchRecorder,
  ) {}

  // ============================================
  // ENDPOINTS PARA WORKER LPR (protegidos con API key de servicio)
  // Estos endpoints son llamados por el sistema de IA Python usando la API key
  // de servicio (header x-api-key, ver ServiceApiKeyGuard — tarea #21).
  // ============================================

  @Post('plates')
  @UseGuards(ServiceApiKeyGuard)
  @ApiOperation({
    summary: 'Crear detección de patente',
    description:
      'Registra una detección de placa proveniente del worker LPR. Requiere API key de servicio (header x-api-key).',
  })
  @ApiBody({ type: CreatePlateDetectionDto })
  @ApiResponse({ status: 201, description: 'Detección creada correctamente' })
  @ApiResponse({ status: 400, description: 'Datos inválidos' })
  @ApiUnauthorizedResponse({
    description: 'API key de servicio inválida, expirada o ausente',
  })
  @ApiForbiddenResponse({
    description:
      'La cámara no existe o no pertenece al condominio de la API key (no se registra ni se abre nada)',
  })
  createDetection(
    @Req() req: ServiceKeyRequest,
    @Body() dto: CreatePlateDetectionDto,
  ) {
    return this.plates.createDetection(
      dto,
      requireServiceKeyOrganizationId(req),
    );
  }

  @Post('plates/attempts')
  @UseGuards(ServiceApiKeyGuard)
  @ApiOperation({
    summary: 'Registrar intento de acceso',
    description:
      'Guarda la decisión tomada (allow/deny) asociada a una detección previamente registrada. Requiere API key de servicio (header x-api-key).',
  })
  @ApiBody({ type: CreateAccessAttemptDto })
  @ApiResponse({
    status: 201,
    description: 'Intento de acceso registrado correctamente',
  })
  @ApiResponse({
    status: 400,
    description: 'Datos inválidos o detección no encontrada',
  })
  @ApiUnauthorizedResponse({
    description: 'API key de servicio inválida, expirada o ausente',
  })
  @ApiNotFoundResponse({
    description: 'La detección no existe o es de otro condominio',
  })
  createAttempt(
    @Req() req: ServiceKeyRequest,
    @Body() dto: CreateAccessAttemptDto,
  ) {
    return this.plates.createAttempt(dto, requireServiceKeyOrganizationId(req));
  }

  // ============================================
  // ENDPOINTS PARA FRONTEND (protegidos con permisos)
  // Estos endpoints requieren autenticación y permiso detections.read
  // ============================================

  @Get('plates')
  @UseGuards(AuthGuard, AuthorizationGuard)
  @RequirePermissions('detections.read')
  @ApiBearerAuth('JWT-auth')
  @ApiUnauthorizedResponse({ description: 'Token JWT inválido o expirado' })
  @ApiForbiddenResponse({
    description: 'No tiene permisos suficientes para esta operación',
  })
  @ApiOperation({
    summary: 'Listar detecciones de patentes',
    description:
      'Con "condominium.view-all" (o super-admin): todas las detecciones del condominio. Sin él: solo las de las patentes de los vehículos de su familia (sin familia: ninguna). Requiere permiso "detections.read".',
  })
  @ApiResponse({
    status: 200,
    description: 'Lista de detecciones obtenida exitosamente',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          cameraId: { type: 'string' },
          plate: { type: 'string' },
          det_confidence: { type: 'number' },
          ocr_confidence: { type: 'number' },
          createdAt: { type: 'string', format: 'date-time' },
          attempts: { type: 'array' },
        },
      },
    },
  })
  async listDetections(@CurrentActor() actor: TenantActor) {
    return this.plates.listDetections(
      await this.tenantContext.getContext(),
      familyScopeOf(actor),
    );
  }

  // Imágenes de una detección (contracts/media-storage.json -> read). Son rutas
  // de TRES segmentos: no chocan con `plates` ni con `plates/attempts`.
  // Autorización IDÉNTICA a `GET /detections/plates` (permiso, condominio y
  // alcance por familia del residente).
  @Get('plates/:id/crop')
  @UseGuards(AuthGuard, AuthorizationGuard)
  @RequirePermissions('detections.read')
  @ApiBearerAuth('JWT-auth')
  @Auditable({
    module: AuditModule.DETECTIONS,
    action: AuditAction.READ,
    description: 'Consulta del recorte de una patente',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Recorte de la patente de una detección',
    description:
      'Bytes del JPEG (Cache-Control private, no-store). Mismo alcance que "GET /detections/plates": condominio del usuario y, sin "condominium.view-all", solo las patentes de los vehículos de su familia. Ajena, de otra familia, anonimizada, inexistente o sin imagen: 404.',
  })
  @ApiResponse({ status: 200, description: 'image/jpeg' })
  @ApiUnauthorizedResponse({ description: 'Sesión inválida o ausente' })
  @ApiForbiddenResponse({ description: 'Requiere detections.read' })
  @ApiNotFoundResponse({ description: 'Detección no visible o sin imagen' })
  async getPlateCrop(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    return imageResponse(
      res,
      await this.plates.findDetectionImage(
        id,
        'crop',
        await this.tenantContext.getContext(),
        familyScopeOf(actor),
      ),
      IMAGE_NOT_FOUND,
    );
  }

  @Get('plates/:id/frame')
  @UseGuards(AuthGuard, AuthorizationGuard)
  @RequirePermissions('detections.read')
  @ApiBearerAuth('JWT-auth')
  @Auditable({
    module: AuditModule.DETECTIONS,
    action: AuditAction.READ,
    description: 'Consulta del cuadro completo de una detección',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Cuadro completo de una detección',
    description:
      'Bytes del JPEG (Cache-Control private, no-store). Mismo alcance que "GET /detections/plates". Ajena, de otra familia, anonimizada, inexistente o sin imagen: 404.',
  })
  @ApiResponse({ status: 200, description: 'image/jpeg' })
  @ApiUnauthorizedResponse({ description: 'Sesión inválida o ausente' })
  @ApiForbiddenResponse({ description: 'Requiere detections.read' })
  @ApiNotFoundResponse({ description: 'Detección no visible o sin imagen' })
  async getPlateFrame(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    return imageResponse(
      res,
      await this.plates.findDetectionImage(
        id,
        'frame',
        await this.tenantContext.getContext(),
        familyScopeOf(actor),
      ),
      IMAGE_NOT_FOUND,
    );
  }

  @Get('plates/attempts')
  @UseGuards(AuthGuard, AuthorizationGuard)
  @RequirePermissions('detections.read')
  @ApiBearerAuth('JWT-auth')
  @ApiUnauthorizedResponse({ description: 'Token JWT inválido o expirado' })
  @ApiForbiddenResponse({
    description: 'No tiene permisos suficientes para esta operación',
  })
  @ApiOperation({
    summary: 'Listar intentos de acceso',
    description:
      'Página { items, total } de intentos de acceso registrados por el sistema de IA y las decisiones tomadas, del más nuevo al más antiguo. Filtros opcionales: decision, cameraId, from, to (ISO 8601) y search (patente); paginación limit (50 por defecto, máx. 100) y offset. Cada intento trae el nombre de la cámara (detection.cameraName y passage.sightings[].cameraName). Sin "condominium.view-all": solo los de las patentes de los vehículos de su familia. Requiere permiso "detections.read".',
  })
  @ApiResponse({
    status: 200,
    description: 'Página { items, total } de intentos de acceso',
  })
  async listAttempts(
    @CurrentActor() actor: TenantActor,
    @Query() query: ListAttemptsQueryDto,
    @Req() request: SearchAuditedRequest,
  ) {
    const tenantScope = await this.tenantContext.getContext();
    const page = await this.plates.findAttemptsPage(
      query,
      tenantScope,
      familyScopeOf(actor),
    );
    // Solo la búsqueda dirigida deja rastro (el sondeo sin término no): la
    // patente va enmascarada y el registro no frena ni rompe la respuesta.
    void this.searchAudit
      .recordAccessHistorySearch({
        userId: actor.userId,
        organizationId: tenantScope.organizationId,
        term: normalizeChileanPlate((query.search ?? '').slice(0, 100)),
        ip: request.ip,
        userAgent: request.headers['user-agent'],
        endpoint: ATTEMPTS_ENDPOINT,
      })
      // El recorder ya registra sus propios fallos; esto evita un rechazo sin manejar.
      .catch(() => undefined);
    // Corrección P5 (cyber B3): el residente embebido va como `{ id, name }`
    // para quien no ve el detalle de usuarios (sin `users.update`).
    for (const attempt of page.items) {
      attempt.residente = optionalEmbeddedUserFor(attempt.residente, actor);
    }
    return page;
  }

  // Declarada ANTES de `plates/attempts/:id`: `stats` no es un id.
  @Get('plates/attempts/stats')
  @UseGuards(AuthGuard, AuthorizationGuard)
  @RequirePermissions('detections.read')
  @ApiBearerAuth('JWT-auth')
  @ApiUnauthorizedResponse({ description: 'Token JWT inválido o expirado' })
  @ApiForbiddenResponse({
    description: 'No tiene permisos suficientes para esta operación',
  })
  @ApiOperation({
    summary: 'Totales de intentos de acceso',
    description:
      'Total, denegados y por aprobar de un rango (from, to opcionales), con el mismo alcance que el listado. Requiere permiso "detections.read".',
  })
  @ApiResponse({
    status: 200,
    description: '{ total, denied, pending }',
  })
  async attemptStats(
    @CurrentActor() actor: TenantActor,
    @Query() query: AttemptStatsQueryDto,
  ) {
    return await this.plates.attemptStats(
      query,
      await this.tenantContext.getContext(),
      familyScopeOf(actor),
    );
  }

  @Get('plates/attempts/:id')
  @UseGuards(AuthGuard, AuthorizationGuard)
  @RequirePermissions('detections.read')
  @ApiBearerAuth('JWT-auth')
  @Auditable({
    module: AuditModule.DETECTIONS,
    action: AuditAction.READ,
    description: 'Consulta de un intento de acceso',
    captureResponse: false,
  })
  @ApiUnauthorizedResponse({ description: 'Token JWT inválido o expirado' })
  @ApiForbiddenResponse({
    description: 'No tiene permisos suficientes para esta operación',
  })
  @ApiOperation({
    summary: 'Obtener un intento de acceso',
    description:
      'Un intento con la misma forma que un item del listado y el mismo alcance (condominio y, sin "condominium.view-all", familia). Inexistente o fuera de alcance: 404. Requiere permiso "detections.read".',
  })
  @ApiResponse({ status: 200, description: 'El intento de acceso' })
  @ApiNotFoundResponse({
    description: 'El intento no existe o está fuera del alcance del usuario',
  })
  async getAttempt(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
  ) {
    const attempt = await this.plates.findAttemptById(
      id,
      await this.tenantContext.getContext(),
      familyScopeOf(actor),
    );
    attempt.residente = optionalEmbeddedUserFor(attempt.residente, actor);
    return attempt;
  }

  // ============================================
  // ENDPOINTS PARA APROBACIÓN DEL CONSERJE
  // ============================================

  @Get('pending')
  @UseGuards(AuthGuard, AuthorizationGuard)
  @RequirePermissions('detections.approve')
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Listar detecciones pendientes de aprobación',
    description:
      'Lista las detecciones de vehículos no reconocidos que requieren aprobación manual del conserje. Requiere permiso "detections.approve".',
  })
  @ApiResponse({ status: 200, description: 'Lista de detecciones pendientes' })
  async listPendingDetections() {
    return this.plates.listPendingDetections(
      await this.tenantContext.getContext(),
    );
  }

  // Fase 4 · P5.B: antes solo `AuthGuard` (cualquier usuario consultaba
  // cualquier intento). Ahora permiso y condominio del actor.
  @Get('pending/:id/status')
  @UseGuards(AuthGuard, AuthorizationGuard)
  @RequirePermissions('detections.check-status', 'detections.approve')
  @ApiBearerAuth('JWT-auth')
  @ApiParam({ name: 'id', description: 'ID de la detección pendiente' })
  @ApiOperation({
    summary: 'Verificar estado de detección pendiente',
    description:
      'Verifica si una detección pendiente del condominio del usuario sigue activa o ya fue procesada/expirada. Requiere permiso "detections.check-status" o "detections.approve".',
  })
  @ApiResponse({
    status: 200,
    description: 'Estado de la detección',
    schema: {
      type: 'object',
      properties: {
        active: { type: 'boolean' },
        reason: { type: 'string', nullable: true },
      },
    },
  })
  async checkPendingDetectionStatus(
    @Param('id', ParseUuidLowercasePipe) id: string,
  ) {
    return this.plates.checkPendingDetectionStatus(
      id,
      await this.tenantContext.getContext(),
    );
  }

  @Patch('pending/:id/respond')
  @RateLimit('detection-approve')
  @UseGuards(BrowserSessionGuard, AuthGuard, AuthorizationGuard)
  @RequirePermissions('detections.approve')
  @ApiBearerAuth('JWT-auth')
  @Auditable({
    module: AuditModule.DETECTIONS,
    action: AuditAction.UPDATE,
    description: 'Respuesta a detección pendiente',
    captureResponse: true,
  })
  @ApiParam({ name: 'id', description: 'ID de la detección pendiente' })
  @ApiBody({ type: RespondPendingDetectionDto })
  @ApiOperation({
    summary: 'Responder a detección pendiente',
    description:
      'Permite al conserje aprobar o rechazar una detección de vehículo no reconocido. Aprobar (y solo si esta respuesta ganó) ordena la apertura del portón vehicular de los módulos conectados del condominio, salvo `openGate: false`, que aprueba sin abrir. Requiere permiso "detections.approve"; aprobar ABRIENDO exige además "access.manual-open" (403 si falta; rechazar y aprobar sin abrir no). Exige Content-Type: application/json y el Origin del frontend. Límite: 10 por minuto por usuario.',
  })
  @ApiResponse({
    status: 200,
    description:
      'Respuesta registrada. { attempt, decision, gate }: `gate` es `{ opened, modules }` al aprobar abriendo (`opened = modules > 0`; un fallo al ordenar la apertura no revierte la aprobación y deja `opened: false`) y `null` si no hubo orden (rechazar, o aprobar con `openGate: false`).',
  })
  @ApiResponse({
    status: 404,
    description: 'Detección pendiente no encontrada (o de otro condominio)',
  })
  @ApiResponse({ status: 400, description: 'Detección expirada' })
  @ApiResponse({
    status: 409,
    description: 'Detección ya respondida (otra respuesta ganó el claim)',
  })
  async respondToPendingDetection(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @Req() req: DetectionsHttpRequest,
    @Body() dto: RespondPendingDetectionDto,
  ) {
    const tenantContext = await this.tenantContext.getContext();
    return this.plates.respondToPendingDetection(
      id,
      {
        id: req.user.id,
        name: req.user.name,
        canOpenGate: canOpenGate(req, tenantContext),
      },
      dto,
      tenantContext,
    );
  }
}
