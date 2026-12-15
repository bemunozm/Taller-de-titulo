import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Auditable } from '../audit/decorators/auditable.decorator';
import {
  captureOldValue,
  type AuditCaptureRequest,
} from '../audit/audit-capture';
import { hubChangesAuditSnapshot } from '../audit/audit-snapshots';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import { AuthGuard } from '../auth/auth.guard';
import { BrowserSessionGuard } from '../common/http/browser-session.guard';
import { PlatformSuperAdminGuard } from '../common/tenant/platform-super-admin.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { CreateHubDto } from './dto/create-hub.dto';
import { UpdateHubDto } from './dto/update-hub.dto';
import { HubOtaDto } from './dto/hub-ota.dto';
import { HubConfigDto } from './dto/hub-config.dto';
import { RotateHubSecretDto } from './dto/rotate-hub-secret.dto';
import { HubsService } from './hub.service';

/**
 * Provisioning/gestión de hubs físicos (Fase 1, Bloque A1.1 —
 * docs/modulos/agente-cerebro.md §7/§11, hallazgo H1). Sesión humana
 * (AuthGuard) + RBAC — exclusivo de plataforma, igual que
 * `OnboardingController` para condominios. NO confundir con `HubAuthGuard`
 * (credenciales de MÁQUINA del hub físico contra `/concierge/*` y
 * `/units/ai-enabled`) ni con el handshake WS de `HubGateway`.
 */
/** Lo que `HubController.pushConfig` deja para `AuditInterceptor`. */
interface HubAuditRequest extends AuditCaptureRequest {
  auditNewValue?: unknown;
}

@ApiTags('Hubs (Fase 1)')
@ApiBearerAuth('JWT-auth')
// Anti-CSRF (JSON + Origin) en los métodos que cambian estado, sesión, permiso
// y, además, super-admin de plataforma (defensa en profundidad).
@UseGuards(
  BrowserSessionGuard,
  AuthGuard,
  AuthorizationGuard,
  PlatformSuperAdminGuard,
)
@ApiUnauthorizedResponse({
  description: 'Token JWT/sesión inválida o expirada',
})
@ApiForbiddenResponse({
  description: 'No tiene permisos suficientes para esta operación',
})
@Controller('hubs')
export class HubController {
  constructor(private readonly hubsService: HubsService) {}

  @Post()
  @RequirePermissions('platform.manage-hubs')
  @Auditable({
    module: AuditModule.DIGITAL_CONCIERGE,
    action: AuditAction.CREATE,
    entityType: 'Hub',
    description: 'Alta de un hub',
  })
  @ApiOperation({
    summary: 'Provisionar un hub físico (super-admin)',
    description:
      'Crea el hub y genera su secret propio — se devuelve en TEXTO PLANO una única vez en la respuesta; el backend solo guarda su hash.',
  })
  @ApiResponse({
    status: 201,
    description: 'Hub provisionado exitosamente (incluye el secret en claro)',
  })
  @ApiResponse({ status: 409, description: 'Ya existe un hub con ese hubId' })
  async provision(@Body() dto: CreateHubDto, @Req() req: HubAuditRequest) {
    const result = await this.hubsService.provision(dto);
    // Auditoría SIN el secret (ni el provisto ni el generado): solo si se dio uno.
    req.auditNewValue = {
      hubId: dto.hubId,
      type: result.hub.type,
      accessType: result.hub.accessType,
      secretProvided: dto.hubSecret !== undefined,
    };
    return result;
  }

  @Get()
  @RequirePermissions('platform.manage-hubs')
  @ApiOperation({ summary: 'Listar hubs físicos (super-admin)' })
  @ApiResponse({
    status: 200,
    description: 'Lista de hubs (sin el hash del secret)',
  })
  findAll() {
    return this.hubsService.findAll();
  }

  @Get(':hubId')
  @RequirePermissions('platform.manage-hubs')
  @ApiOperation({ summary: 'Obtener un hub por hubId (super-admin)' })
  @ApiResponse({ status: 200, description: 'Hub encontrado' })
  @ApiResponse({ status: 404, description: 'Hub no encontrado' })
  findOne(@Param('hubId') hubId: string) {
    return this.hubsService.findByHubId(hubId);
  }

  @Patch(':hubId')
  @RequirePermissions('platform.manage-hubs')
  @Auditable({
    module: AuditModule.DIGITAL_CONCIERGE,
    action: AuditAction.UPDATE,
    entityType: 'Hub',
    description: 'Actualización de un hub',
    captureOldValue: true,
  })
  @ApiOperation({ summary: 'Actualizar un hub (super-admin)' })
  @ApiResponse({ status: 200, description: 'Hub actualizado' })
  @ApiResponse({ status: 404, description: 'Hub no encontrado' })
  async update(
    @Param('hubId') hubId: string,
    @Body() dto: UpdateHubDto,
    @Req() req: HubAuditRequest,
  ) {
    // Valor actual de SOLO los campos que este cambio envía: es el `oldValue`
    // con la misma forma que `{ hubId, changes }` del `newValue`.
    const sentKeys = Object.entries(dto)
      .filter(([, value]) => value !== undefined)
      .map(([key]) => key);
    await captureOldValue(
      req,
      () => this.hubsService.findByHubId(hubId),
      hubChangesAuditSnapshot(sentKeys),
    );
    const updated = await this.hubsService.update(hubId, dto);
    // Reversible (no se bloquea), pero queda auditado: desactivar o cambiar
    // el tipo/accessType deja a un módulo sin servicio. Solo los campos
    // enviados; el body de `UpdateHubDto` no lleva secretos.
    req.auditNewValue = { hubId, changes: dto };
    return updated;
  }

  @Post(':hubId/ota')
  @RequirePermissions('platform.manage-hubs')
  @HttpCode(HttpStatus.OK)
  @Auditable({
    module: AuditModule.DIGITAL_CONCIERGE,
    action: AuditAction.UPDATE,
    entityType: 'HubOta',
    description: 'Orden de actualización OTA a un módulo',
  })
  @ApiOperation({
    summary: 'Ordenar una actualización OTA a un hub conectado (super-admin)',
    description:
      'Emite hub:ota SOLO a ese hub, con { version, file, sha256, size, signature } del binario gate-module-<version>.bin de HUB_FIRMWARE_DIR; la firma sale de gate-module-<version>.bin.sig.',
  })
  @ApiResponse({ status: 200, description: 'Orden entregada al hub' })
  @ApiResponse({
    status: 404,
    description: 'Hub no existe, no está conectado o el firmware no existe',
  })
  @ApiResponse({
    status: 409,
    description:
      'El hub no es un módulo ESP32 (accessType vehicular|pedestrian), o falta la firma .sig, tiene formato inválido o no verifica contra HUB_FIRMWARE_PUBLIC_KEYS',
  })
  async pushOta(
    @Param('hubId') hubId: string,
    @Body() dto: HubOtaDto,
    @Req() req: HubAuditRequest,
  ) {
    const { payload, signatureVerified } = await this.hubsService.pushOta(
      hubId,
      dto.version,
    );
    req.auditNewValue = {
      hubId,
      version: payload.version,
      sha256: payload.sha256,
      signatureVerified,
    };
    return payload;
  }

  @Post(':hubId/config')
  @RequirePermissions('platform.manage-hubs')
  @HttpCode(HttpStatus.OK)
  @Auditable({
    module: AuditModule.DIGITAL_CONCIERGE,
    action: AuditAction.UPDATE,
    entityType: 'HubConfig',
    description: 'Ajuste remoto de la configuración de un módulo de acceso',
  })
  @ApiOperation({
    summary: 'Ajustar el pulso del relé de un módulo conectado (super-admin)',
    description:
      'Emite hub:config { pulseMs } SOLO a ese hub (entero entre 100 y 1000 ms).',
  })
  @ApiResponse({ status: 200, description: 'Ajuste entregado al hub' })
  @ApiResponse({
    status: 404,
    description: 'Hub no existe o no está conectado',
  })
  @ApiResponse({
    status: 409,
    description:
      'El hub no es un módulo ESP32 (accessType vehicular|pedestrian)',
  })
  async pushConfig(
    @Param('hubId') hubId: string,
    @Body() dto: HubConfigDto,
    @Req() req: HubAuditRequest,
  ) {
    const payload = await this.hubsService.pushConfig(hubId, dto.pulseMs);
    req.auditNewValue = { hubId, ...payload };
    return payload;
  }

  @Post(':hubId/reboot')
  @RequirePermissions('platform.manage-hubs')
  @HttpCode(HttpStatus.OK)
  @Auditable({
    module: AuditModule.DIGITAL_CONCIERGE,
    action: AuditAction.UPDATE,
    entityType: 'HubReboot',
    description: 'Reinicio remoto de un módulo de acceso',
  })
  @ApiOperation({
    summary: 'Reiniciar un módulo conectado (super-admin)',
    description:
      'Emite hub:reboot SOLO a ese hub. El firmware lo acepta con uptime >= 10 min, sin OTA ni rollback pendiente (si no, hub:error reboot_rejected). Máximo 3 por 10 min por hub. Body JSON `{}`.',
  })
  @ApiResponse({ status: 200, description: 'Orden entregada al hub' })
  @ApiResponse({
    status: 404,
    description: 'Hub no existe o no está conectado',
  })
  @ApiResponse({ status: 409, description: 'El hub no es un módulo ESP32' })
  @ApiResponse({ status: 429, description: 'Demasiados reinicios' })
  async pushReboot(@Param('hubId') hubId: string, @Req() req: HubAuditRequest) {
    const result = await this.hubsService.pushReboot(hubId);
    req.auditNewValue = { hubId };
    return result;
  }

  @Post(':hubId/rotate-secret')
  @RequirePermissions('platform.manage-hubs')
  @Auditable({
    module: AuditModule.DIGITAL_CONCIERGE,
    action: AuditAction.UPDATE,
    entityType: 'HubSecretRotation',
    description: 'Rotación del secret de un hub',
  })
  @ApiOperation({
    summary: 'Rotar el secret de un hub (super-admin)',
    description:
      'Invalida el secret anterior y genera uno nuevo — se devuelve en texto plano una única vez. Un módulo ESP32 (accessType vehicular|pedestrian) exige confirmSealedModule: true (409 si no): su secret solo se cambia por consola serial y rotarlo lo deja huérfano.',
  })
  @ApiResponse({
    status: 409,
    description: 'Módulo ESP32 sellado sin confirmSealedModule: true',
  })
  @ApiResponse({
    status: 200,
    description:
      'Secret rotado exitosamente (incluye el nuevo secret en claro)',
  })
  @ApiResponse({ status: 404, description: 'Hub no encontrado' })
  async rotateSecret(
    @Param('hubId') hubId: string,
    @Body() dto: RotateHubSecretDto,
    @Req() req: HubAuditRequest,
  ) {
    const { forcedSealedModule, ...result } =
      await this.hubsService.rotateSecret(
        hubId,
        dto?.confirmSealedModule === true,
      );
    // Auditoría SIN el secret: solo el hub y si se forzó un módulo sellado.
    req.auditNewValue = { hubId, forcedSealedModule };
    return result;
  }
}
