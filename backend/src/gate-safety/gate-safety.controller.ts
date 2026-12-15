import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  ServiceApiKeyGuard,
  requireServiceKeyOrganizationId,
  type ServiceKeyRequest,
} from '../auth/guards/service-api-key.guard';
import { AuthGuard } from '../auth/auth.guard';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { MANUAL_OPEN_PERMISSION } from '../common/constants/default-permissions.constant';
import { RateLimit } from '../common/rate-limit/rate-limit.decorator';
import { TenantContextService } from '../common/tenant/tenant-context.service';
import { ReportPresenceDto } from './dto/report-presence.dto';
import { GateSafetyService } from './gate-safety.service';
import type { GateSafetyStatus, PresenceAck } from './gate-safety.types';

/**
 * Señal de presencia en la puerta peatonal junto al portón (contrato:
 * `contracts/gate-safety.json`). La llama el worker Guardián con la API key de
 * servicio (header x-api-key), acotada al condominio de la key.
 */
@ApiTags('Seguridad del portón')
@Controller('gate-safety')
export class GateSafetyController {
  constructor(
    private readonly gateSafetyService: GateSafetyService,
    private readonly tenantContext: TenantContextService,
  ) {}

  /**
   * Estado CRUDO del interlock para la interfaz del personal (aviso antes de
   * abrir el portón a mano o aprobar un paso). El condominio sale de la
   * sesión, nunca de la entrada. `no-signal` NO se pliega a `occupied`: la
   * política GATE_SAFETY_ON_NO_SIGNAL solo gobierna la apertura automática.
   */
  @Get('status')
  @RateLimit('gate-safety-status')
  @UseGuards(AuthGuard, AuthorizationGuard)
  @RequirePermissions('detections.approve', MANUAL_OPEN_PERMISSION)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Estado del interlock del portón',
    description:
      'Devuelve { status }: not-configured | clear | occupied | no-signal, del condominio de la sesión (sin condominio propio, p. ej. super-admin: not-configured). Solo lectura, en memoria. Requiere "detections.approve" o "access.manual-open". Límite: 300 por minuto por usuario.',
  })
  @ApiResponse({ status: 200, description: '{ status }' })
  @ApiUnauthorizedResponse({ description: 'Sin sesión' })
  @ApiForbiddenResponse({ description: 'Sin el permiso requerido' })
  @ApiTooManyRequestsResponse({
    description: 'Demasiadas consultas por minuto',
  })
  async getStatus(): Promise<{ status: GateSafetyStatus }> {
    const { organizationId } = await this.tenantContext.getContext();
    if (!organizationId) return { status: 'not-configured' };
    return { status: await this.gateSafetyService.status(organizationId) };
  }

  @Post('presence')
  @HttpCode(HttpStatus.OK)
  // `@RateLimit` ARRIBA de `@UseGuards`: el throttler corre DESPUÉS de
  // `ServiceApiKeyGuard` y cuenta por API key (no por IP).
  @RateLimit('gate-safety-presence')
  @UseGuards(ServiceApiKeyGuard)
  @ApiOperation({
    summary: 'Reportar presencia en la puerta peatonal',
    description:
      'Lo llama el worker Guardián de la cámara que tiene una zona `gate-safety`: inmediatamente en cada cambio y como latido de ~1 s. Mientras hay una persona en la zona, la apertura automática del portón por patente espera. Sin reportes frescos (GATE_SAFETY_STALE_MS) la señal se considera caída. Requiere API key de servicio (header x-api-key). Responde { accepted }: false si la cámara no tiene zona gate-safety.',
  })
  @ApiResponse({ status: 200, description: 'Reporte procesado: { accepted }' })
  @ApiBadRequestResponse({ description: 'Cuerpo inválido o con claves extra' })
  @ApiUnauthorizedResponse({
    description: 'API key de servicio inválida, expirada o ausente',
  })
  @ApiForbiddenResponse({
    description:
      'La cámara no existe o no pertenece al condominio de la API key (no se guarda nada)',
  })
  @ApiTooManyRequestsResponse({
    description: 'Demasiados reportes por minuto para esta API key',
  })
  async reportPresence(
    @Req() req: ServiceKeyRequest,
    @Body() dto: ReportPresenceDto,
  ): Promise<PresenceAck> {
    return await this.gateSafetyService.recordPresence(
      requireServiceKeyOrganizationId(req),
      dto,
    );
  }
}
