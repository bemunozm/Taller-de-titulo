import {
  Body,
  Controller,
  ForbiddenException,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { RateLimit } from '../common/rate-limit/rate-limit.decorator';
import { HubType } from '../hub/entities/hub.entity';
import type { AuthenticatedHub } from '../hub/guards/hub-auth.guard';
import { RedeemQrDto, RedeemQrResponseDto } from './dto/redeem-qr.dto';
import type { RedeemQrResponse } from './dto/redeem-qr.dto';
import { ConciergeAuthGuard } from './guards/concierge-auth.guard';
import { KioskQrService } from './services/kiosk-qr.service';
import { AllowVisitorSessions } from './virtual-access/allow-visitor-sessions.decorator';
import type { AuthenticatedVisitor } from './virtual-access/visitor-session.guard';

type KioskRequest = Request & {
  hub?: AuthenticatedHub;
  visitor?: AuthenticatedVisitor;
};

/**
 * Canje del QR de una visita desde el kiosko web o desde el celular de un
 * visitante (kiosco virtual).
 *
 * `POST /api/v1/concierge/qr/redeem`, con `ConciergeAuthGuard`:
 *  - kiosko web: credencial de dispositivo (`X-Hub-Id` + `X-Hub-Secret`,
 *    `HubAuthGuard`), solo un hub `web-kiosk` con condominio;
 *  - visitante: sesión de visitante (`X-Visitor-Token`, `VisitorSessionGuard`),
 *    hub `virtual-kiosk`. Esta es la ÚNICA ruta marcada con
 *    `@AllowVisitorSessions()` en esta fase.
 * Un hub físico o una sesión humana no pueden canjear (401/403). Abre el
 * acceso de forma determinista, sin el agente.
 */
@ApiTags('Conserje digital')
@Controller('concierge')
@UseGuards(ConciergeAuthGuard)
export class KioskQrController {
  constructor(private readonly kioskQrService: KioskQrService) {}

  @Post('qr/redeem')
  @AllowVisitorSessions()
  @RateLimit('concierge-qr-redeem')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Canjear el QR o el código de una visita (kiosko o visitante)',
    description:
      'Valida el QR o el código corto escrito, verifica al anfitrión, registra la entrada y ordena la apertura a los hubs físicos del condominio. Responde 200 tanto al conceder como al denegar (sin PII). Con sesión de visitante el límite cuenta por IP.',
  })
  @ApiOkResponse({ type: RedeemQrResponseDto })
  @ApiUnauthorizedResponse({
    description: 'Credencial de dispositivo o sesión de visitante inválida',
  })
  @ApiForbiddenResponse({
    description: 'El dispositivo no es un kiosko web con condominio',
  })
  redeem(
    @Req() req: KioskRequest,
    @Body() dto: RedeemQrDto,
  ): Promise<RedeemQrResponse> {
    const hub = req.hub;
    if (!hub) {
      // Sin credencial de dispositivo ni sesión de visitante (p. ej. una sesión humana).
      throw new UnauthorizedException(
        'Se requiere una credencial de dispositivo',
      );
    }
    if (hub.type === HubType.VIRTUAL_KIOSK) {
      // Solo `VisitorSessionGuard` produce este tipo, y siempre con `req.visitor`.
      const visitor = req.visitor;
      if (!visitor || !hub.organizationId) {
        throw new ForbiddenException(
          'El acceso virtual requiere una sesión de visitante con condominio',
        );
      }
      return this.kioskQrService.redeem(
        {
          hubId: hub.hubId,
          organizationId: hub.organizationId,
          virtual: {
            visitorId: visitor.visitorId,
            clientIp: req.ip ?? req.socket?.remoteAddress,
          },
        },
        dto.qrCode,
        dto.source ?? 'typed',
      );
    }
    if (hub.type !== HubType.WEB_KIOSK || !hub.organizationId) {
      throw new ForbiddenException(
        'Solo un kiosko web con condominio puede canjear un QR',
      );
    }
    return this.kioskQrService.redeem(
      { hubId: hub.hubId, organizationId: hub.organizationId },
      dto.qrCode,
      dto.source ?? 'camera',
    );
  }
}
