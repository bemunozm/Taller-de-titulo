import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthGuard } from '../../auth/auth.guard';
import { RequirePermissions } from '../../auth/decorators/permissions.decorator';
import { AuthorizationGuard } from '../../auth/guards/authorization.guard';
import { RateLimit } from '../../common/rate-limit/rate-limit.decorator';
import { TenantContextService } from '../../common/tenant/tenant-context.service';
import { VirtualAccessStatusDto } from './dto/virtual-access.dto';
import {
  VirtualAccessService,
  type VirtualAccessStatus,
} from './virtual-access.service';

/** Permiso exclusivo del Administrador del condominio (no lo tiene el Conserje). */
export const VIRTUAL_ACCESS_PERMISSION = 'digital-concierge.virtual-access';

/** `Request` con el `user` que `AuthGuard` ya adjunta. */
type AuthenticatedRequest = Request & { user?: { id: string } };

/**
 * Gestión del acceso virtual (QR impreso) por el administrador del condominio:
 * sesión humana (`AuthGuard`) + permiso `digital-concierge.virtual-access` (solo Administrador; el Conserje recibe 403) + condominio
 * del propio usuario (`TenantContextService`; un super administrador sin
 * condominio recibe 403). Rate limit por usuario.
 */
@ApiTags('Conserje digital — acceso virtual')
@ApiBearerAuth('JWT-auth')
@Controller('concierge/virtual-access')
@UseGuards(AuthGuard, AuthorizationGuard)
@ApiUnauthorizedResponse({ description: 'Sesión inválida o vencida' })
@ApiForbiddenResponse({
  description:
    'Falta el permiso digital-concierge.virtual-access o el condominio',
})
export class VirtualAccessController {
  constructor(
    private readonly virtualAccess: VirtualAccessService,
    private readonly tenantContext: TenantContextService,
  ) {}

  @Get()
  @RateLimit('concierge-virtual-access-manage')
  @RequirePermissions(VIRTUAL_ACCESS_PERMISSION)
  @ApiOperation({ summary: 'Estado del acceso virtual del condominio' })
  @ApiOkResponse({ type: VirtualAccessStatusDto })
  async getStatus(): Promise<VirtualAccessStatus> {
    return this.virtualAccess.getStatus(
      await this.tenantContext.requireOrganizationId(),
    );
  }

  @Post('enable')
  @RateLimit('concierge-virtual-access-manage')
  @RequirePermissions(VIRTUAL_ACCESS_PERMISSION)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Activar el acceso virtual (idempotente)',
    description:
      'Crea el kiosco virtual del condominio o lo reactiva con un token nuevo. Si ya está activo no cambia nada.',
  })
  @ApiOkResponse({ type: VirtualAccessStatusDto })
  async enable(@Req() req: AuthenticatedRequest): Promise<VirtualAccessStatus> {
    return this.virtualAccess.enable(
      await this.tenantContext.requireOrganizationId(),
      this.actorId(req),
    );
  }

  @Post('rotate')
  @RateLimit('concierge-virtual-access-manage')
  @RequirePermissions(VIRTUAL_ACCESS_PERMISSION)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Rotar el token del afiche',
    description:
      'Genera un token nuevo: el QR impreso anterior y todas las sesiones de visitante vigentes dejan de servir de inmediato.',
  })
  @ApiOkResponse({ type: VirtualAccessStatusDto })
  async rotate(@Req() req: AuthenticatedRequest): Promise<VirtualAccessStatus> {
    return this.virtualAccess.rotate(
      await this.tenantContext.requireOrganizationId(),
      this.actorId(req),
    );
  }

  @Post('disable')
  @RateLimit('concierge-virtual-access-manage')
  @RequirePermissions(VIRTUAL_ACCESS_PERMISSION)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Desactivar el acceso virtual',
    description:
      'Desactivación lógica: borra el token y corta de inmediato las sesiones de visitante vigentes.',
  })
  @ApiOkResponse({ type: VirtualAccessStatusDto })
  async disable(
    @Req() req: AuthenticatedRequest,
  ): Promise<VirtualAccessStatus> {
    return this.virtualAccess.disable(
      await this.tenantContext.requireOrganizationId(),
      this.actorId(req),
    );
  }

  private actorId(req: AuthenticatedRequest): string {
    const id = req.user?.id;
    if (!id) {
      // AuthGuard siempre puebla `req.user`; llegar acá sería un bug.
      throw new UnauthorizedException();
    }
    return id;
  }
}
