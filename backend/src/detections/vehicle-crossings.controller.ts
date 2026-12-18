import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
  type StreamableFile,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import { Auditable } from '../audit/decorators/auditable.decorator';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { AuthGuard } from '../auth/auth.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import {
  ServiceApiKeyGuard,
  requireServiceKeyOrganizationId,
} from '../auth/guards/service-api-key.guard';
import type { ServiceKeyRequest } from '../auth/guards/service-api-key.guard';
import { ParseUuidLowercasePipe } from '../common/validation/parse-uuid-lowercase.pipe';
import {
  CurrentActor,
  familyScopeOf,
  type TenantActor,
} from '../common/tenant/tenant-actor';
import { TenantContextService } from '../common/tenant/tenant-context.service';
import { imageResponse } from '../storage/send-image';
import type { AuditCaptureRequest } from '../audit/audit-capture';
import { CreateVehicleCrossingDto } from './dto/create-vehicle-crossing.dto';
import { ListVehicleCrossingsQueryDto } from './dto/list-vehicle-crossings-query.dto';
import { VehicleCrossingsService } from './vehicle-crossings.service';

/** Mismo mensaje para ajena, anonimizada, inexistente, sin imagen o fuera del alcance. */
const IMAGE_NOT_FOUND = 'Imagen no encontrada';

/**
 * Cruces de vehículo (`contracts/vehicle-crossings.json`). Se declara aparte de
 * `DetectionsController` (mismo prefijo `detections`) para no mezclar la
 * trazabilidad de vehículos SIN patente con la de patentes. La ingesta usa la
 * API key de servicio; la lectura exige sesión, `detections.read`, el
 * condominio del actor y que vea TODO el condominio (un residente con alcance
 * de familia recibe una página vacía: estos cruces no son de ninguna de sus
 * patentes).
 */
@ApiTags('Detecciones y Control de Acceso')
@Controller('detections')
export class VehicleCrossingsController {
  constructor(
    private readonly crossings: VehicleCrossingsService,
    private readonly tenantContext: TenantContextService,
  ) {}

  @Post('vehicle-crossings')
  @UseGuards(ServiceApiKeyGuard)
  @ApiOperation({
    summary: 'Registrar el cruce de un vehículo (con o sin patente leída)',
    description:
      'Lo envía el worker LPR una vez por vehículo que cruza la línea de la cámara. Requiere API key de servicio (header x-api-key). Las imágenes son tolerantes: una inválida se ignora y el cruce se guarda sin ella.',
  })
  @ApiBody({ type: CreateVehicleCrossingDto })
  @ApiResponse({
    status: 201,
    description: '{ id, readBy, counted, passageId }',
  })
  @ApiResponse({ status: 400, description: 'Datos inválidos' })
  @ApiUnauthorizedResponse({
    description: 'API key de servicio inválida, expirada o ausente',
  })
  @ApiForbiddenResponse({
    description:
      'La cámara no existe o no pertenece al condominio de la API key',
  })
  ingest(@Req() req: ServiceKeyRequest, @Body() dto: CreateVehicleCrossingDto) {
    return this.crossings.ingest(dto, requireServiceKeyOrganizationId(req));
  }

  @Get('vehicle-crossings')
  @UseGuards(AuthGuard, AuthorizationGuard)
  @RequirePermissions('detections.read')
  @ApiBearerAuth('JWT-auth')
  @ApiUnauthorizedResponse({ description: 'Sesión inválida o ausente' })
  @ApiForbiddenResponse({ description: 'Requiere detections.read' })
  @ApiOperation({
    summary: 'Listar cruces de vehículos',
    description:
      'Página { items, total } del más nuevo al más antiguo. Filtros: from, to (ISO 8601 con zona), cameraId, readBy (self | other_camera | none), counted; paginación limit (50 por defecto, máx. 100) y offset. Acotado al condominio del usuario. Sin "condominium.view-all" la página sale vacía. La patente nunca sale.',
  })
  @ApiResponse({ status: 200, description: 'Página { items, total }' })
  async list(
    @CurrentActor() actor: TenantActor,
    @Query() query: ListVehicleCrossingsQueryDto,
  ) {
    return this.crossings.findPage(
      query,
      await this.tenantContext.getContext(),
      familyScopeOf(actor),
    );
  }

  @Get('vehicle-crossings/export')
  @UseGuards(AuthGuard, AuthorizationGuard)
  @RequirePermissions('detections.read')
  @ApiBearerAuth('JWT-auth')
  @Auditable({
    module: AuditModule.DETECTIONS,
    action: AuditAction.DATA_EXPORT,
    description: 'Exportación de cruces de vehículos',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Exportar cruces de vehículos (CSV del frontend)',
    description:
      'Mismos filtros, alcance (condominio y "condominium.view-all") e ítem que el listado, sin paginar: { items } del más nuevo al más antiguo, con tope de 5.000 filas. Sin patente ni claves de R2. Con alcance de familia: { items: [] }. Queda registrada en la auditoría.',
  })
  @ApiResponse({ status: 200, description: '{ items }' })
  async exportCrossings(
    @CurrentActor() actor: TenantActor,
    @Query() query: ListVehicleCrossingsQueryDto,
    @Req() request: AuditCaptureRequest,
  ) {
    const result = await this.crossings.exportItems(
      query,
      await this.tenantContext.getContext(),
      familyScopeOf(actor),
    );
    request.auditNewValue = {
      filters: {
        from: query.from,
        to: query.to,
        cameraId: query.cameraId,
        readBy: query.readBy,
        counted: query.counted,
      },
      rowCount: result.items.length,
    };
    return result;
  }

  @Get('vehicle-crossings/:id/snapshot')
  @UseGuards(AuthGuard, AuthorizationGuard)
  @RequirePermissions('detections.read')
  @ApiBearerAuth('JWT-auth')
  @Auditable({
    module: AuditModule.DETECTIONS,
    action: AuditAction.READ,
    description: 'Consulta de la foto de un vehículo sin patente',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Foto del vehículo de un cruce',
    description:
      'Bytes del JPEG (Cache-Control private, no-store). Mismo alcance que el listado. Ajeno, anonimizado, inexistente o sin imagen: 404.',
  })
  @ApiResponse({ status: 200, description: 'image/jpeg' })
  @ApiNotFoundResponse({ description: 'Cruce no visible o sin imagen' })
  async getSnapshot(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    return imageResponse(
      res,
      await this.crossings.findImage(
        id,
        'snapshot',
        await this.tenantContext.getContext(),
        familyScopeOf(actor),
      ),
      IMAGE_NOT_FOUND,
    );
  }

  @Get('vehicle-crossings/:id/frame')
  @UseGuards(AuthGuard, AuthorizationGuard)
  @RequirePermissions('detections.read')
  @ApiBearerAuth('JWT-auth')
  @Auditable({
    module: AuditModule.DETECTIONS,
    action: AuditAction.READ,
    description: 'Consulta del cuadro de un cruce de vehículo',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Cuadro completo de un cruce',
    description:
      'Bytes del JPEG (Cache-Control private, no-store). Mismo alcance que el listado. Ajeno, anonimizado, inexistente o sin imagen: 404.',
  })
  @ApiResponse({ status: 200, description: 'image/jpeg' })
  @ApiNotFoundResponse({ description: 'Cruce no visible o sin imagen' })
  async getFrame(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    return imageResponse(
      res,
      await this.crossings.findImage(
        id,
        'frame',
        await this.tenantContext.getContext(),
        familyScopeOf(actor),
      ),
      IMAGE_NOT_FOUND,
    );
  }
}
