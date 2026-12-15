import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ParseUuidLowercasePipe } from '../common/validation/parse-uuid-lowercase.pipe';
import type { Response } from 'express';
import { imageResponse } from '../storage/send-image';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Auditable } from '../audit/decorators/auditable.decorator';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import { AuthGuard } from '../auth/auth.guard';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import {
  ServiceApiKeyGuard,
  requireServiceKeyOrganizationId,
  type ServiceKeyRequest,
} from '../auth/guards/service-api-key.guard';
import { RateLimit } from '../common/rate-limit/rate-limit.decorator';
import { CurrentActor, type TenantActor } from '../common/tenant/tenant-actor';
import { CreatePedestrianPassageDto } from './dto/create-pedestrian-passage.dto';
import {
  ListPedestrianPassagesQueryDto,
  PedestrianPassageStatsQueryDto,
} from './dto/list-pedestrian-passages-query.dto';
import { PedestrianPassagesService } from './pedestrian-passages.service';

/**
 * Bitácora peatonal del Guardián (contrato: `contracts/pedestrian-passage.json`).
 *
 *  - `POST /pedestrian-passages`: lo llama el worker Guardián con la API key
 *    de servicio (header x-api-key), acotado al condominio de la key.
 *  - `GET` (listado, stats y detalle): sesión humana, `detections.read` y
 *    alcance por condominio, igual que `GET /anomalies`.
 *
 * Orden de rutas: `stats` va ANTES de `:id`.
 */
@ApiTags('Bitácora peatonal')
@Controller('pedestrian-passages')
export class PedestrianPassagesController {
  constructor(private readonly passagesService: PedestrianPassagesService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  // `@RateLimit` ARRIBA de `@UseGuards`: el throttler corre DESPUÉS de
  // `ServiceApiKeyGuard` y cuenta por API key (no por IP).
  @RateLimit('pedestrian-passage-ingest')
  @UseGuards(ServiceApiKeyGuard)
  @ApiOperation({
    summary: 'Registrar un paso peatonal',
    description:
      'Lo llama el worker Guardián cuando una persona cruza la línea de paso de una cámara. Guarda dirección (entry|exit), hora y la foto del cuadro (a Cloudflare R2; en la BD solo queda la clave); NO pasa por la IA, no emite por WebSocket ni notifica, y no identifica personas. Requiere API key de servicio (header x-api-key). `cameraId` puede ser el UUID o el mountPath de la cámara. Responde { id }.',
  })
  @ApiResponse({ status: 201, description: 'Paso registrado: { id }' })
  @ApiBadRequestResponse({
    description:
      'Clave desconocida, dirección inválida, crossedAt fuera de ventana (24 h atrás a 5 min adelante), confidence fuera de 0..1 o snapshot que no es un JPEG en base64 / supera el tope',
  })
  @ApiUnauthorizedResponse({
    description: 'API key de servicio inválida, expirada o ausente',
  })
  @ApiForbiddenResponse({
    description:
      'La cámara no existe o no pertenece al condominio de la API key (no se guarda nada)',
  })
  @ApiTooManyRequestsResponse({
    description: 'Demasiados pasos por minuto para esta API key',
  })
  async createPassage(
    @Req() req: ServiceKeyRequest,
    @Body() dto: CreatePedestrianPassageDto,
  ): Promise<{ id: string }> {
    return await this.passagesService.createPassage(
      dto,
      requireServiceKeyOrganizationId(req),
    );
  }

  @Get()
  @UseGuards(AuthGuard, AuthorizationGuard)
  @RequirePermissions('detections.read')
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Listar pasos peatonales',
    description:
      'Página de pasos del condominio del usuario (super-admin: de todos), del más nuevo al más antiguo, SIN foto. Filtros opcionales: cameraId (UUID), direction (entry|exit), from y to (ISO 8601 con hora y zona, inclusive); paginación limit (50 por defecto, máx. 100) y offset. Devuelve { items, total }. Requiere "detections.read"; sin "condominium.view-all" la lista va vacía.',
  })
  @ApiResponse({ status: 200, description: 'Página { items, total } de pasos' })
  @ApiBadRequestResponse({ description: 'Filtro o paginación inválidos' })
  @ApiUnauthorizedResponse({ description: 'Sesión inválida o ausente' })
  @ApiForbiddenResponse({
    description:
      'No tiene permiso para ver detecciones (requiere detections.read)',
  })
  async getPassages(
    @CurrentActor() actor: TenantActor,
    @Query() query: ListPedestrianPassagesQueryDto,
  ) {
    return await this.passagesService.findAllForActor(actor, query);
  }

  // Antes de `:id`: si no, `stats` se leería como un id.
  @Get('stats')
  @UseGuards(AuthGuard, AuthorizationGuard)
  @RequirePermissions('detections.read')
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Conteo de entradas y salidas',
    description:
      'Devuelve { entries, exits } entre from y to (ISO 8601 con hora y zona, ambos obligatorios e inclusive), opcionalmente de una cámara (cameraId, UUID). Mismo alcance que el listado: sin "condominium.view-all", ceros.',
  })
  @ApiResponse({ status: 200, description: '{ entries, exits }' })
  @ApiBadRequestResponse({
    description: 'from/to ausentes o inválidos, o from posterior a to',
  })
  @ApiUnauthorizedResponse({ description: 'Sesión inválida o ausente' })
  @ApiForbiddenResponse({
    description:
      'No tiene permiso para ver detecciones (requiere detections.read)',
  })
  async getStats(
    @CurrentActor() actor: TenantActor,
    @Query() query: PedestrianPassageStatsQueryDto,
  ) {
    return await this.passagesService.statsForActor(actor, query);
  }

  @Get(':id')
  @UseGuards(AuthGuard, AuthorizationGuard)
  @RequirePermissions('detections.read')
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Obtener un paso peatonal (sin la imagen)',
    description:
      'Paso del condominio del usuario (super-admin: de cualquiera) con el flag `hasSnapshot` (la imagen NO viaja acá: se pide a `GET /pedestrian-passages/:id/snapshot`; tampoco salen la clave de R2 ni base64). Requiere "detections.read" y "condominium.view-all"; ajeno, inexistente o sin "condominium.view-all": 404.',
  })
  @ApiResponse({ status: 200, description: 'Paso con `hasSnapshot`' })
  @ApiUnauthorizedResponse({ description: 'Sesión inválida o ausente' })
  @ApiForbiddenResponse({
    description:
      'No tiene permiso para ver detecciones (requiere detections.read)',
  })
  @ApiNotFoundResponse({
    description:
      'El paso no existe, es de otro condominio o el usuario no ve el condominio completo',
  })
  async getPassage(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
  ) {
    return await this.passagesService.findOneForActor(id, actor);
  }

  // Recorte del rostro (nivel bestshot): mismos permisos y alcance que el snapshot.
  // Dato biométrico: cada lectura queda en la bitácora y el ritmo se acota por usuario.
  // `@RateLimit` ARRIBA de `@UseGuards`: el throttler corre después de la autenticación.
  @Get(':id/face')
  @RateLimit('pedestrian-passage-face-read')
  @UseGuards(AuthGuard, AuthorizationGuard)
  @RequirePermissions('detections.read')
  @Auditable({
    module: AuditModule.DETECTIONS,
    action: AuditAction.READ,
    description: 'Consulta del recorte del rostro de un paso peatonal',
    captureResponse: false,
  })
  @ApiBearerAuth('JWT-auth')
  @ApiTooManyRequestsResponse({ description: 'Demasiadas lecturas del rostro' })
  @ApiOperation({
    summary: 'Recorte del rostro de un paso peatonal',
    description:
      'Bytes del recorte del rostro elegido por el Guardián (image/jpeg, Cache-Control: private, no-store). Misma autorización que `GET /pedestrian-passages/:id`. Ajeno, inexistente, sin permiso o sin rostro: 404.',
  })
  @ApiResponse({ status: 200, description: 'La imagen (image/jpeg)' })
  @ApiUnauthorizedResponse({ description: 'Sesión inválida o ausente' })
  @ApiForbiddenResponse({
    description:
      'No tiene permiso para ver detecciones (requiere detections.read)',
  })
  @ApiNotFoundResponse({
    description:
      'El paso no existe, es de otro condominio, el usuario no ve el condominio completo o no tiene rostro',
  })
  async getPassageFace(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const image = await this.passagesService.findFaceForActor(id, actor);
    return imageResponse(res, image, 'Paso peatonal no encontrado');
  }

  // Los bytes de la foto, con la MISMA autorización y alcance que el detalle.
  // `:id/snapshot` es una ruta distinta de `stats` y de `:id`.
  // El cuadro completo puede incluir el rostro: cada lectura queda en la bitácora
  // (sin la respuesta) y el ritmo se acota por usuario, con un cupo más holgado
  // que el del recorte porque la Trazabilidad y la revisión cargan una miniatura
  // por fila.
  @Get(':id/snapshot')
  @RateLimit('pedestrian-passage-snapshot-read')
  @UseGuards(AuthGuard, AuthorizationGuard)
  @RequirePermissions('detections.read')
  @Auditable({
    module: AuditModule.DETECTIONS,
    action: AuditAction.READ,
    description: 'Consulta de la foto de un paso peatonal',
    captureResponse: false,
  })
  @ApiBearerAuth('JWT-auth')
  @ApiTooManyRequestsResponse({ description: 'Demasiadas lecturas de fotos' })
  @ApiOperation({
    summary: 'Foto de un paso peatonal',
    description:
      'Bytes del cuadro completo anotado (image/jpeg, Cache-Control: private, no-store). Misma autorización que `GET /pedestrian-passages/:id`. Ajeno, inexistente, sin permiso o sin imagen: 404.',
  })
  @ApiResponse({ status: 200, description: 'La imagen (image/jpeg)' })
  @ApiUnauthorizedResponse({ description: 'Sesión inválida o ausente' })
  @ApiForbiddenResponse({
    description:
      'No tiene permiso para ver detecciones (requiere detections.read)',
  })
  @ApiNotFoundResponse({
    description:
      'El paso no existe, es de otro condominio, el usuario no ve el condominio completo o no tiene imagen',
  })
  async getPassageSnapshot(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const image = await this.passagesService.findSnapshotForActor(id, actor);
    return imageResponse(res, image, 'Paso peatonal no encontrado');
  }
}
