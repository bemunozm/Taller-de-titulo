import { Controller, Get, Param, Req, UseGuards } from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiUnauthorizedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiSecurity,
} from '@nestjs/swagger';
import { WorkerNotifierService } from './worker-notifier.service';
import { AuthGuard } from '../auth/auth.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import {
  ServiceApiKeyGuard,
  requireServiceKeyOrganizationId,
} from '../auth/guards/service-api-key.guard';
import type { ServiceKeyRequest } from '../auth/guards/service-api-key.guard';
import { CamerasService } from '../cameras/cameras.service';
import type { WorkerLprSettingsView } from '../cameras/lpr-settings';
import { CurrentTenant } from '../common/tenant/tenant-actor';
import {
  isManagerHealthDetails,
  scopeManagerHealth,
  type WorkerHealthResponse,
} from './manager-health';
import type { TenantContext } from '../common/tenant/tenant-context.types';

/** Cámara tal como la ve el manager LPR: sin URL cifrada, roles ni zonas. */
export interface WorkerCameraView {
  id: string;
  name: string;
  mountPath: string | null;
  enableLpr: boolean;
  enableGuardian: boolean;
}

/**
 * Respuesta de `GET /workers/cameras/:id/source`. `sourceUrl` conserva su
 * nombre por compatibilidad: con `WORKERS_READ_FROM_MEDIAMTX` apagado es la
 * URL de origen; encendido, la del MediaMTX central. `subSourceUrl` solo
 * viene si hay sub-stream (modo reposo del LPR).
 */
export interface WorkerCameraSource {
  sourceUrl: string | null;
  subSourceUrl?: string;
}

/** Mensaje de salud para quien no es la plataforma (sin detalles de infraestructura). */
export const GENERIC_HEALTH_MESSAGE =
  'El servicio de análisis no está disponible en este momento.';

@ApiTags('Workers')
@Controller('workers')
export class WorkersController {
  constructor(
    private readonly workerNotifier: WorkerNotifierService,
    private readonly camerasService: CamerasService,
  ) {}

  /**
   * Cámaras del condominio de la service API key (manager LPR, arranque).
   * Fail-closed: sin condominio de la key (`requireServiceKeyOrganizationId`) responde 403.
   */
  @Get('cameras')
  @UseGuards(ServiceApiKeyGuard)
  @ApiSecurity('x-api-key')
  @ApiOperation({
    summary: 'Cámaras del condominio de la API key de servicio',
    description:
      'Para el manager LPR. Requiere header x-api-key con una key de servicio emitida para un condominio.',
  })
  @ApiResponse({ status: 200, description: 'Cámaras del condominio de la key' })
  @ApiUnauthorizedResponse({
    description: 'API key ausente, inválida o expirada',
  })
  @ApiForbiddenResponse({
    description:
      'La API key no está vinculada a un condominio o su dueño ya no es miembro',
  })
  async listCameras(
    @Req() req: ServiceKeyRequest,
  ): Promise<WorkerCameraView[]> {
    const organizationId = requireServiceKeyOrganizationId(req);
    const cameras =
      await this.camerasService.findAllByOrganization(organizationId);
    return cameras.map((camera) => ({
      id: camera.id,
      name: camera.name,
      mountPath: camera.mountPath ?? null,
      enableLpr: camera.enableLpr,
      enableGuardian: camera.enableGuardian,
    }));
  }

  /** URL de origen (RTSP descifrada) de una cámara DEL CONDOMINIO de la key. */
  @Get('cameras/:id/source')
  @UseGuards(ServiceApiKeyGuard)
  @ApiSecurity('x-api-key')
  @ApiOperation({
    summary: 'URL de origen de una cámara del condominio de la API key',
    description:
      'Para el manager LPR. Una cámara de otro condominio responde 404.',
  })
  @ApiResponse({
    status: 200,
    description:
      'URL que el worker debe abrir: la de origen o, con WORKERS_READ_FROM_MEDIAMTX, la del MediaMTX central (+ subSourceUrl opcional)',
  })
  @ApiUnauthorizedResponse({
    description: 'API key ausente, inválida o expirada',
  })
  @ApiForbiddenResponse({
    description: 'La API key no tiene organización asociada',
  })
  @ApiNotFoundResponse({
    description: 'Cámara inexistente o de otro condominio',
  })
  async getCameraSource(
    @Req() req: ServiceKeyRequest,
    @Param('id') id: string,
  ): Promise<WorkerCameraSource> {
    const organizationId = requireServiceKeyOrganizationId(req);
    return this.camerasService.getWorkerStreamsForOrganization(
      id,
      organizationId,
    );
  }

  /**
   * Configuración de visión LPR de una cámara DEL CONDOMINIO de la key (el
   * worker la pide al arrancar y la refresca). Contrato exacto:
   * `{ cameraId, enableLpr, lprSettings | null }`. Sin URL cifrada ni roles.
   */
  @Get('cameras/:id/lpr-settings')
  @UseGuards(ServiceApiKeyGuard)
  @ApiSecurity('x-api-key')
  @ApiOperation({
    summary: 'Configuración LPR de una cámara del condominio de la API key',
    description:
      'Para el worker LPR (pull). Una cámara de otro condominio responde 404.',
  })
  @ApiResponse({ status: 200, description: 'Configuración LPR de la cámara' })
  @ApiUnauthorizedResponse({
    description: 'API key ausente, inválida o expirada',
  })
  @ApiForbiddenResponse({
    description: 'La API key no tiene organización asociada',
  })
  @ApiNotFoundResponse({
    description: 'Cámara inexistente o de otro condominio',
  })
  async getCameraLprSettings(
    @Req() req: ServiceKeyRequest,
    @Param('id') id: string,
  ): Promise<WorkerLprSettingsView> {
    const organizationId = requireServiceKeyOrganizationId(req);
    return this.camerasService.getLprSettingsForOrganization(
      id,
      organizationId,
    );
  }

  /**
   * Tarea #21 (docs/modulos/auth-multitenant.md §11+, hardening de ingesta
   * LPR): el audit original agrupó este endpoint junto a los de ingesta
   * (POST plates/attempts, POST/GET anomalies) porque hoy tampoco tiene
   * guard. A DIFERENCIA de esos, este endpoint NO lo llama el worker LPR —
   * lo consume el FRONTEND (CamerasPanel.tsx vía CameraAPI.getIAHealth) con
   * sesión de usuario humano (JWT/cookie), para mostrar el estado del worker
   * IA en el panel de cámaras. Protegerlo con ServiceApiKeyGuard rompería esa
   * pantalla (el frontend no manda x-api-key). Se protege en su lugar con
   * `AuthGuard` (sesión de better-auth, como el resto de la API autenticada) —
   * cierra el acceso anónimo sin requerir un permiso específico (ningún rol
   * salvo "Desarrollador" tiene hoy `workers.read`, y ese permiso no está
   * cableado a este endpoint — ver default-roles.constant.ts).
   */
  @Get('ia-health')
  @UseGuards(AuthGuard, AuthorizationGuard)
  @RequirePermissions('cameras.update')
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Estado del worker IA',
    description:
      'Requiere sesión y el permiso "cameras.update" (el frontend ya no la usa: el estado por cámara sale de GET /cameras/status). Los workers se acotan a las cámaras del condominio del usuario (super-admin: todos; sin condominio: ninguno).',
  })
  @ApiResponse({ status: 200, description: 'Estado del worker IA' })
  @ApiUnauthorizedResponse({
    description: 'Sesión/token inválido, expirado o ausente',
  })
  @ApiForbiddenResponse({ description: 'Sin el permiso "cameras.update"' })
  async getIaHealth(@CurrentTenant() tenant: TenantContext) {
    const res: WorkerHealthResponse = await this.workerNotifier.getHealth();
    // Normalizamos la respuesta para el frontend
    return {
      ok: !!res.ok,
      status: res.status,
      details: await this.scopeHealthDetails(res.details ?? null, tenant),
      message: this.healthMessageFor(res, tenant),
    };
  }

  /**
   * El `message` del manager es el texto crudo del error de red (host y
   * puerto internos): solo la plataforma lo ve. El resto recibe un mensaje
   * genérico cuando el manager no responde bien.
   */
  private healthMessageFor(
    res: WorkerHealthResponse,
    tenant: TenantContext,
  ): string | null {
    if (tenant.isSuperAdmin) return res.message ?? null;
    return res.ok ? null : GENERIC_HEALTH_MESSAGE;
  }

  /**
   * Corrección P5 (cyber B4): el manager LPR reporta los workers de TODOS los
   * condominios. Para quien no es super-admin solo quedan los de las cámaras
   * de su condominio (sin condominio: ninguno), y `running_workers` se
   * recalcula sobre esos. Un `details` con otra forma (el payload de error
   * del manager) se devuelve solo al super-admin.
   */
  private async scopeHealthDetails(
    details: unknown,
    tenant: TenantContext,
  ): Promise<unknown> {
    if (tenant.isSuperAdmin) {
      return details;
    }
    if (!isManagerHealthDetails(details)) {
      return null;
    }
    const ownCameraIds = new Set(
      tenant.organizationId
        ? await this.camerasService.findIdsByOrganization(tenant.organizationId)
        : [],
    );
    return scopeManagerHealth(details, ownCameraIds);
  }
}
