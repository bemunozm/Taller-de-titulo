import { Controller, Get, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/auth.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { RateLimit } from '../common/rate-limit/rate-limit.decorator';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { CurrentActor, type TenantActor } from '../common/tenant/tenant-actor';
import { HomeAdminService } from './home-admin.service';
import { HomeResidentService } from './home-resident.service';
import type { AdminHomeResponse, ResidentHomeResponse } from './home.types';

/**
 * Resúmenes de la pantalla de Inicio (uno por rol). Cada sección viaja como
 * `{ ok: true, data }` o `{ ok: false }`: una fuente caída no tumba la página.
 */
@ApiTags('Home')
@ApiBearerAuth()
@Controller('home')
@UseGuards(AuthGuard, AuthorizationGuard)
export class HomeController {
  constructor(
    private readonly admin: HomeAdminService,
    private readonly resident: HomeResidentService,
  ) {}

  @Get('admin')
  @RateLimit('home-summary')
  @RequirePermissions('admin.dashboard')
  @ApiOperation({
    summary: 'Resumen de Inicio para administración',
    description:
      'Atención pendiente, cifras de hoy, semana, estado del sistema, portería, comunidad, últimos cambios (solo con "audit.read") y "Tu casa" (solo si el usuario tiene familia). Acotado al condominio de la sesión. Requiere permiso "admin.dashboard".',
  })
  @ApiResponse({ status: 200, description: 'Resumen por secciones' })
  @ApiResponse({ status: 403, description: 'Sin permisos suficientes' })
  getAdmin(@CurrentActor() actor: TenantActor): Promise<AdminHomeResponse> {
    return this.admin.getSummary(actor);
  }

  @Get('resident')
  @RateLimit('home-summary')
  @ApiOperation({
    summary: 'Resumen de Inicio para el residente',
    description:
      'Solo datos de la familia del usuario autenticado: visitas de hoy, vehículos y últimos movimientos. Sin familia responde { household: null }.',
  })
  @ApiResponse({ status: 200, description: 'Resumen de la casa' })
  getResident(
    @CurrentActor() actor: TenantActor,
  ): Promise<ResidentHomeResponse> {
    return this.resident.getSummary(actor);
  }
}
