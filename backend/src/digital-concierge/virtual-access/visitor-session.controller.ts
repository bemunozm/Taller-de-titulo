import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { Public } from '../../auth/decorators/public.decorator';
import { RateLimit } from '../../common/rate-limit/rate-limit.decorator';
import {
  CreateVisitorSessionDto,
  VisitorSessionResponseDto,
} from './dto/visitor-session.dto';
import {
  VisitorSessionService,
  type VisitorSessionResponse,
} from './visitor-session.service';
import { VISITOR_TOKEN_HEADER } from './visitor-session-tokens';

/**
 * `POST /api/v1/concierge/visitor/sessions`: el celular de un visitante abre
 * su sesión con el token del QR impreso. Pública (sin sesión humana ni hub);
 * el rate limit es por IP (`concierge-visitor-session`) y los fallos con
 * tokens desconocidos tienen su propio límite por IP. La IP es `req.ip`, que
 * Express resuelve con `TRUST_PROXY` (main.ts).
 */
@ApiTags('Conserje digital')
@Controller('concierge/visitor')
export class VisitorSessionController {
  constructor(private readonly visitorSessions: VisitorSessionService) {}

  @Post('sessions')
  @Public()
  @RateLimit('concierge-visitor-session')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Abrir la sesión de un visitante con el token del QR impreso',
    description:
      'Devuelve una sesión firmada de 20 minutos (header X-Visitor-Token) y el nombre público del condominio. Token desconocido, deshabilitado o mal formado: mismo 404. Renovación: si además llega el header X-Visitor-Token con la sesión vigente de este mismo acceso, la nueva sesión conserva su identificador (renewed: true).',
  })
  @ApiOkResponse({ type: VisitorSessionResponseDto })
  @ApiNotFoundResponse({
    description: 'Acceso no disponible (sin distinguir la causa)',
  })
  @ApiTooManyRequestsResponse({
    description: 'Demasiados intentos desde esta IP',
  })
  open(
    @Body() dto: CreateVisitorSessionDto,
    @Req() req: Request,
  ): Promise<VisitorSessionResponse> {
    const current = req.headers[VISITOR_TOKEN_HEADER];
    return this.visitorSessions.open(
      dto.accessToken,
      req.ip ?? req.socket?.remoteAddress,
      typeof current === 'string' ? current : undefined,
    );
  }
}
