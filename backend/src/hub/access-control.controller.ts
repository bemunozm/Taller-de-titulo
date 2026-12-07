import { randomUUID } from 'node:crypto';
import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Auditable } from '../audit/decorators/auditable.decorator';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import { AuthGuard } from '../auth/auth.guard';
import { BrowserSessionGuard } from '../common/http/browser-session.guard';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { MANUAL_OPEN_PERMISSION } from '../common/constants/default-permissions.constant';
import { RateLimit } from '../common/rate-limit/rate-limit.decorator';
import { TenantContextService } from '../common/tenant/tenant-context.service';
import { ManualOpenDto } from './dto/manual-open.dto';
import { GateSafetyService } from '../gate-safety/gate-safety.service';
import type { GateSafetyStatus } from '../gate-safety/gate-safety.types';
import { HubGateway } from './hub.gateway';

/** Respuesta de la apertura manual. */
export interface ManualOpenResult {
  /** `true` si al menos un módulo físico recibió la orden. */
  delivered: boolean;
  /** Cantidad de módulos/hubs físicos que recibieron la orden. */
  modules: number;
  /**
   * Estado crudo del interlock del portón al abrir (solo `vehicular`; aditivo,
   * ausente si no se pudo leer). La apertura manual NUNCA espera al interlock.
   */
  gateSafety?: GateSafetyStatus;
}

interface ManualOpenRequest {
  user?: { id: string } | null;
  /** Lo lee `AuditInterceptor`: deja el tipo y el resultado en `audit_logs`. */
  auditNewValue?: unknown;
  /** Lo lee `AuditInterceptor`: condominio efectivo (el del super-admin que lo indicó). */
  auditOrganizationId?: string;
}

/**
 * Apertura manual del portón o la puerta peatonal desde la web. ACCIONA UN
 * RELÉ FÍSICO: solo sesión humana con `access.manual-open` (Super
 * Administrador, Administrador, Conserje y Residente), auditada y acotada por usuario.
 * El condominio sale de la sesión; el super-admin (sin condominio propio) lo
 * indica en `organizationId` (debe existir). Un usuario normal que envíe otro
 * condominio recibe 403: no se ignora en silencio.
 */
@ApiTags('Control de acceso')
@ApiBearerAuth('JWT-auth')
// Anti-CSRF: exige JSON + Origin del frontend (la cookie es SameSite=Lax).
@UseGuards(BrowserSessionGuard, AuthGuard, AuthorizationGuard)
@ApiUnauthorizedResponse({ description: 'Sin sesión' })
@ApiForbiddenResponse({
  description:
    'Sin el permiso "access.manual-open", la cuenta no pertenece a un condominio, o un usuario no super-admin envió otro organizationId',
})
@Controller('access')
export class AccessControlController {
  private readonly logger = new Logger(AccessControlController.name);

  constructor(
    private readonly hubGateway: HubGateway,
    private readonly tenantContext: TenantContextService,
    private readonly gateSafety: GateSafetyService,
  ) {}

  @Post('manual-open')
  @HttpCode(HttpStatus.OK)
  @RateLimit('access-manual-open')
  @RequirePermissions(MANUAL_OPEN_PERMISSION)
  @Auditable({
    module: AuditModule.DIGITAL_CONCIERGE,
    action: AuditAction.CREATE,
    entityType: 'ManualAccessOpen',
    description: 'Apertura manual de acceso desde la web',
  })
  @ApiOperation({
    summary: 'Abrir manualmente el portón vehicular o la puerta peatonal',
    description:
      'Envía la orden de apertura a los módulos físicos conectados del condominio de la sesión (el super-admin indica `organizationId`). `delivered: false` (200) = ningún módulo conectado. Límite: 6 por minuto por usuario.',
  })
  @ApiResponse({ status: 200, description: '{ delivered, modules }' })
  @ApiBadRequestResponse({
    description:
      '`type` inválido o propiedad extra; super-admin sin `organizationId` o con un condominio inexistente',
  })
  async manualOpen(
    @Body() dto: ManualOpenDto,
    @Req() req: ManualOpenRequest,
  ): Promise<ManualOpenResult> {
    const organizationId = await this.resolveOrganizationId(dto);

    // Apertura de un humano: nunca espera al interlock; solo se anota su estado.
    const gateSafety =
      dto.type === 'vehicular'
        ? await this.gateSafety.statusForHuman(organizationId)
        : undefined;

    const commandId = randomUUID();
    const modules = this.hubGateway.sendDoorOpen(
      { hubId: null, organizationId },
      { type: dto.type, commandId },
    );
    const result: ManualOpenResult = {
      delivered: modules > 0,
      modules,
      ...(gateSafety ? { gateSafety } : {}),
    };

    // La fila de auditoría la escribe `AuditInterceptor` (con el usuario):
    // lleva el condominio EFECTIVO (el del super-admin que lo indicó) y el
    // `commandId` que viajó al hub.
    req.auditOrganizationId = organizationId;
    req.auditNewValue = { type: dto.type, ...result, commandId };
    this.logger.log(
      `Apertura manual (${dto.type}) user=${req.user?.id ?? 'n/a'} org=${organizationId} módulos=${modules} commandId=${commandId}`,
    );
    return result;
  }

  /**
   * Condominio donde abrir. Super-admin: el `organizationId` del body (400 si
   * falta o no existe). Resto: el de su sesión; si manda otro distinto -> 403
   * (el mismo valor que el suyo es redundante pero inofensivo).
   */
  private async resolveOrganizationId(dto: ManualOpenDto): Promise<string> {
    const ctx = await this.tenantContext.getContext();
    const requested =
      !ctx.isSuperAdmin && dto.organizationId === ctx.organizationId
        ? undefined
        : dto.organizationId;
    return this.tenantContext.resolveCreationOrganizationId(requested);
  }
}
