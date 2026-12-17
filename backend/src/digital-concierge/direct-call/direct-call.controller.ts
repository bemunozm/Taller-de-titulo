import {
  Body,
  Controller,
  ForbiddenException,
  HttpCode,
  HttpStatus,
  Logger,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadGatewayResponse,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request } from 'express';
import {
  AuthorizedContextFactory,
  type AuthorizedContextRequest,
} from '../../agent/authorized-context.factory';
import { RateLimit } from '../../common/rate-limit/rate-limit.decorator';
import {
  toDeviceConciergeActor,
  toHumanConciergeActor,
} from '../concierge-actor';
import { ConciergeAuthGuard } from '../guards/concierge-auth.guard';
import { DigitalConciergeService } from '../services/digital-concierge.service';
import { AllowVisitorSessions } from '../virtual-access/allow-visitor-sessions.decorator';
import type { AuthenticatedVisitor } from '../virtual-access/visitor-session.guard';
import {
  DirectCallSignalingDto,
  DirectCallSignalingResponseDto,
} from './direct-call.dto';
import {
  type DirectCallParticipant,
  DirectCallService,
} from './direct-call.service';
import type {
  DirectCallSignalingKind,
  DirectCallStartResponse,
} from './direct-call.types';

type DirectCallRequest = Request &
  AuthorizedContextRequest & { visitor?: AuthenticatedVisitor };

/** Device channels that can hold a direct call (a browser with a microphone). */
const VISITOR_CHANNELS: ReadonlySet<string> = new Set([
  'web-kiosk',
  'virtual-kiosk',
]);

/**
 * Direct audio call between the visitor and a resident
 * (docs/modulos/kiosco-voz-gpt-live.md, "Llamada directa con el residente").
 *
 * Same transport guard as the voice (`ConciergeAuthGuard`): a human session
 * (the resident), a fixed web kiosk (`X-Hub-Secret`) or a visitor's phone
 * (`X-Visitor-Token`, only on the routes marked `@AllowVisitorSessions()`).
 * The side comes from the authenticated identity, never from the body: a
 * human is the resident side, a device the visitor side.
 */
@ApiTags('Conserje digital')
@Controller('concierge/session/:sessionId/direct-call')
@UseGuards(ConciergeAuthGuard)
export class DirectCallController {
  private readonly logger = new Logger(DirectCallController.name);

  constructor(
    private readonly conciergeService: DigitalConciergeService,
    private readonly directCalls: DirectCallService,
    private readonly authorizedContextFactory: AuthorizedContextFactory,
  ) {}

  @Post()
  @RateLimit('concierge-direct-call')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'El residente toma la llamada directa con la visita ("Hablar")',
    description:
      'Solo sesión humana. Mismas reglas que responder: residente notificado y activo del condominio, o quien gestiona la conserjería. Solo mientras la solicitud espera respuesta y la visita sigue en la llamada de voz. El primero que la toma gana; los demás reciben 409.',
  })
  @ApiOkResponse({ description: 'DirectCallStartResponse' })
  @ApiUnauthorizedResponse({ description: 'Sin sesión de usuario' })
  @ApiForbiddenResponse({
    description: 'No puede responder esta solicitud, o no es una persona',
  })
  @ApiConflictResponse({
    description:
      '{ statusCode, message, code }: direct_call_taken (otro residente ya la tomó, o este mismo ya habló: una sola por solicitud), visitor_gone (la visita ya no está en la llamada) o request_not_waiting (la solicitud ya no espera respuesta)',
  })
  async start(
    @Param('sessionId') sessionId: string,
    @Req() req: DirectCallRequest,
  ): Promise<DirectCallStartResponse> {
    if (req.hub) {
      throw new ForbiddenException(
        'Solo un residente puede tomar la llamada directa',
      );
    }
    const resident = toHumanConciergeActor(
      this.authorizedContextFactory.fromRequest(req),
    );
    const authorization = await this.conciergeService.authorizeDirectCall(
      sessionId,
      resident,
    );
    const conciergeService = this.conciergeService;
    const response = await this.directCalls.start({
      ...authorization,
      residentUserId: resident.userId,
      closeSession: async (status) => {
        await conciergeService.endSessionIfActive(
          authorization.conciergeSessionId,
          status,
        );
      },
      isRequestStillWaiting: () =>
        conciergeService.isRequestStillWaiting(
          authorization.conciergeSessionId,
        ),
    });
    this.logger.log(
      `Llamada directa tomada: sesión ${sessionId.slice(0, 8)} por el usuario ${resident.userId}`,
    );
    return response;
  }

  @Post('end')
  @AllowVisitorSessions()
  @RateLimit('concierge-direct-call', { visitorScope: 'session' })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Colgar la llamada directa (residente o visita)',
    description:
      'Idempotente: con la llamada ya terminada responde { ended: false }. La solicitud sigue pendiente si no hubo decisión.',
  })
  @ApiOkResponse({ description: '{ ended: boolean }' })
  @ApiForbiddenResponse({ description: 'No es parte de esta llamada' })
  @ApiNotFoundResponse({ description: 'La sesión no tuvo llamada directa' })
  async end(
    @Param('sessionId') sessionId: string,
    @Req() req: DirectCallRequest,
  ): Promise<{ ended: boolean }> {
    const participant = await this.participantOf(sessionId, req);
    return this.directCalls.hangUp(sessionId, participant);
  }

  @Post('whip')
  @AllowVisitorSessions()
  @RateLimit('concierge-direct-call', { visitorScope: 'session' })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Publicar el micrófono propio en la llamada directa (WHIP)',
  })
  @ApiOkResponse({ type: DirectCallSignalingResponseDto })
  @ApiConflictResponse({ description: 'La llamada ya terminó' })
  @ApiBadGatewayResponse({ description: 'MediaMTX rechazó la oferta' })
  async whip(
    @Param('sessionId') sessionId: string,
    @Body() dto: DirectCallSignalingDto,
    @Req() req: DirectCallRequest,
  ): Promise<DirectCallSignalingResponseDto> {
    return this.signal(sessionId, dto, req, 'whip');
  }

  @Post('whep')
  @AllowVisitorSessions()
  @RateLimit('concierge-direct-call', { visitorScope: 'session' })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Escuchar al otro lado de la llamada directa (WHEP)',
    description:
      '409 con code "peer_not_ready" mientras el otro lado o el propio aún no publican: reintentar cada 1,5 s dentro de la ventana de conexión.',
  })
  @ApiOkResponse({ type: DirectCallSignalingResponseDto })
  @ApiConflictResponse({
    description:
      'El otro lado aún no publica (peer_not_ready) o la llamada terminó',
  })
  @ApiBadGatewayResponse({ description: 'MediaMTX rechazó la oferta' })
  async whep(
    @Param('sessionId') sessionId: string,
    @Body() dto: DirectCallSignalingDto,
    @Req() req: DirectCallRequest,
  ): Promise<DirectCallSignalingResponseDto> {
    return this.signal(sessionId, dto, req, 'whep');
  }

  private async signal(
    sessionId: string,
    dto: DirectCallSignalingDto,
    req: DirectCallRequest,
    kind: DirectCallSignalingKind,
  ): Promise<DirectCallSignalingResponseDto> {
    const participant = await this.participantOf(sessionId, req);
    return this.directCalls.negotiate(
      sessionId,
      dto.callId,
      participant,
      kind,
      dto.offer,
    );
  }

  /**
   * The authenticated side: a device owning the session (fixed web kiosk or
   * the visitor's phone) is the visitor; a human allowed to respond is the
   * resident (whether they took THIS call is checked by the service).
   */
  private async participantOf(
    sessionId: string,
    req: DirectCallRequest,
  ): Promise<DirectCallParticipant> {
    const ctx = this.authorizedContextFactory.fromRequest(req);
    if (req.hub) {
      if (!VISITOR_CHANNELS.has(ctx.channel)) {
        throw new ForbiddenException(
          'Este dispositivo no puede usar la llamada directa',
        );
      }
      await this.conciergeService.authorizeDirectCallParticipant(
        sessionId,
        toDeviceConciergeActor(req.hub, req.visitor),
      );
      return { side: 'visitor' };
    }
    const human = toHumanConciergeActor(ctx);
    await this.conciergeService.authorizeDirectCallParticipant(
      sessionId,
      human,
    );
    return { side: 'resident', userId: human.userId };
  }
}
