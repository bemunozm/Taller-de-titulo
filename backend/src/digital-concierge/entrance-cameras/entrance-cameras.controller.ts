import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Put,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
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
import { VIRTUAL_ACCESS_PERMISSION } from '../virtual-access/virtual-access.controller';
import {
  EntranceCameraKioskDto,
  EntranceCamerasOverviewDto,
  UpdateEntranceCamerasDto,
} from './entrance-cameras.dto';
import {
  type EntranceCameraKiosk,
  type EntranceCamerasOverview,
  EntranceCamerasService,
} from './entrance-cameras.service';

type AuthenticatedRequest = Request & { user?: { id: string } };

/**
 * Entrance cameras of the condominium's kiosks, managed by its administrator
 * (same permission and screen as the virtual access: "Acceso virtual"). The
 * condominium comes from the user's own tenant, never from the request.
 */
@ApiTags('Conserje digital — cámaras de la entrada')
@ApiBearerAuth('JWT-auth')
@Controller('concierge/entrance-cameras')
@UseGuards(AuthGuard, AuthorizationGuard)
@ApiUnauthorizedResponse({ description: 'Sesión inválida o vencida' })
@ApiForbiddenResponse({
  description:
    'Falta el permiso digital-concierge.virtual-access o el condominio',
})
export class EntranceCamerasController {
  constructor(
    private readonly entranceCameras: EntranceCamerasService,
    private readonly tenantContext: TenantContextService,
  ) {}

  @Get()
  @RateLimit('concierge-virtual-access-manage')
  @RequirePermissions(VIRTUAL_ACCESS_PERMISSION)
  @ApiOperation({
    summary: 'Kioscos del condominio y sus cámaras de la entrada',
    description:
      'Kioscos web y acceso virtual, cada uno con sus cámaras de la entrada (en orden), y las cámaras activas para elegir.',
  })
  @ApiOkResponse({ type: EntranceCamerasOverviewDto })
  async overview(): Promise<EntranceCamerasOverview> {
    return this.entranceCameras.overview(
      await this.tenantContext.requireOrganizationId(),
    );
  }

  @Put(':kioskId')
  @RateLimit('concierge-virtual-access-manage')
  @RequirePermissions(VIRTUAL_ACCESS_PERMISSION)
  @ApiOperation({
    summary: 'Elegir las cámaras de la entrada de un kiosco',
    description:
      'Reemplaza la lista (ordenada) de cámaras que el residente que contesta una llamada directa puede ver en vivo.',
  })
  @ApiOkResponse({ type: EntranceCameraKioskDto })
  @ApiBadRequestResponse({
    description:
      'Más de 6, repetidas, o alguna no es una cámara activa del condominio',
  })
  @ApiNotFoundResponse({ description: 'El kiosco no es de tu condominio' })
  async update(
    @Param('kioskId', new ParseUUIDPipe()) kioskId: string,
    @Body() dto: UpdateEntranceCamerasDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<EntranceCameraKiosk> {
    const actorId = req.user?.id;
    if (!actorId) {
      throw new UnauthorizedException();
    }
    return this.entranceCameras.setForKiosk(
      await this.tenantContext.requireOrganizationId(),
      kioskId,
      dto.cameraIds,
      actorId,
    );
  }
}
