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
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { MANUAL_OPEN_PERMISSION } from '../common/constants/default-permissions.constant';
import { RateLimit } from '../common/rate-limit/rate-limit.decorator';
import { TenantContextService } from '../common/tenant/tenant-context.service';
import { ManualOpenDto } from './dto/manual-open.dto';
import { HubGateway } from './hub.gateway';

/** Respuesta de la apertura manual. */
export interface ManualOpenResult {
  /** `true` si al menos un módulo físico recibió la orden. */
  delivered: boolean;
  /** Cantidad de módulos/hubs físicos que recibieron la orden. */
  modules: number;
}

interface ManualOpenRequest {
  user?: { id: string } | null;
  /** Lo lee `AuditInterceptor`: deja el tipo y el resultado en `audit_logs`. */
  auditNewValue?: unknown;
}

/**
 * Apertura manual del portón o la puerta peatonal desde la web. ACCIONA UN
 * RELÉ FÍSICO: solo sesión humana con `access.manual-open` (Super
 * Administrador, Administrador y Conserje), condominio tomado de la sesión
 * (nunca del body), auditada y acotada por usuario.
 */
@ApiTags('Control de acceso')
@ApiBearerAuth('JWT-auth')
@UseGuards(AuthGuard, AuthorizationGuard)
@ApiUnauthorizedResponse({ description: 'Sin sesión' })
@ApiForbiddenResponse({
  description:
    'Sin el permiso "access.manual-open", o la cuenta no pertenece a un condominio',
})
@Controller('access')
export class AccessControlController {
  private readonly logger = new Logger(AccessControlController.name);

  constructor(
    private readonly hubGateway: HubGateway,
    private readonly tenantContext: TenantContextService,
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
      'Envía la orden de apertura a los módulos físicos conectados del condominio de la sesión. `delivered: false` (200) = ningún módulo conectado. Límite: 6 por minuto por usuario.',
  })
  @ApiResponse({ status: 200, description: '{ delivered, modules }' })
  @ApiBadRequestResponse({ description: '`type` inválido o propiedad extra' })
  async manualOpen(
    @Body() dto: ManualOpenDto,
    @Req() req: ManualOpenRequest,
  ): Promise<ManualOpenResult> {
    // 403 para el super-admin (sin condominio propio) y cuentas sin membresía.
    const organizationId = await this.tenantContext.requireOrganizationId();

    const modules = this.hubGateway.sendDoorOpen(
      { hubId: null, organizationId },
      { type: dto.type },
    );
    const result: ManualOpenResult = { delivered: modules > 0, modules };

    req.auditNewValue = { type: dto.type, ...result };
    this.logger.log(
      `Apertura manual (${dto.type}) user=${req.user?.id ?? 'n/a'} org=${organizationId} módulos=${modules}`,
    );
    return result;
  }
}
