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
  ServiceUnavailableException,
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
import { errorMessage } from '../../common/utils/error-message.util';
import { StreamsService } from '../../streams/streams.service';
import {
  toDeviceConciergeActor,
  toHumanConciergeActor,
} from '../concierge-actor';
import { ConciergeAuthGuard } from '../guards/concierge-auth.guard';
import { DigitalConciergeService } from '../services/digital-concierge.service';
import { AllowVisitorSessions } from '../virtual-access/allow-visitor-sessions.decorator';
import type { AuthenticatedVisitor } from '../virtual-access/visitor-session.guard';
import {
  DirectCallCameraAnswerDto,
  DirectCallCameraOfferDto,
  DirectCallSignalingDto,
  DirectCallSignalingResponseDto,
} from './direct-call.dto';
import { EntranceCamerasService } from '../entrance-cameras/entrance-cameras.service';
import {
  DIRECT_CALL_CAMERA_NOT_ALLOWED_MESSAGE,
  type DirectCallParticipant,
  DirectCallService,
} from './direct-call.service';
import type {
  DirectCallEntranceCamera,
  DirectCallEntranceCameraGrant,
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
    private readonly entranceCameras: EntranceCamerasService,
    private readonly streams: StreamsService,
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
    const entranceCameras = await this.entranceCamerasOf(
      authorization.organizationId,
      authorization.hubId,
    );
    const response = await this.directCalls.start({
      ...authorization,
      hubId: authorization.hubId,
      entranceCameras,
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

  @Post('entrance-camera/whep')
  @RateLimit('concierge-direct-call')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Ver en vivo una cámara de la entrada durante la llamada directa (WHEP)',
    description:
      'Solo el residente que tomó la llamada, solo con la llamada CONECTADA (409 peer_not_ready antes: reintentar) y solo una cámara que siga en la lista ACTUAL de la entrada del kiosco de la visita (activa y no borrada; se revisa en cada petición). Mismo reenvío WHEP que el mosaico, siempre el sub-stream (si la cámara no lo tiene, el principal). Una cámara a la vez: abrir otra cierra la anterior, y al terminar la llamada el backend cierra la sesión en MediaMTX; si MediaMTX no devuelve una sesión cerrable, 502 sin respuesta SDP. Sin grabación ni capturas.',
  })
  @ApiOkResponse({ type: DirectCallCameraAnswerDto })
  @ApiForbiddenResponse({
    description:
      'No es el residente que tomó la llamada, o la cámara no es de la entrada',
  })
  @ApiNotFoundResponse({
    description: 'La sesión no tiene esa llamada directa',
  })
  @ApiConflictResponse({
    description:
      'La llamada aún no está conectada (peer_not_ready, reintentar) o ya terminó',
  })
  @ApiBadGatewayResponse({
    description: 'MediaMTX no devolvió una sesión de video cerrable',
  })
  async watchEntranceCamera(
    @Param('sessionId') sessionId: string,
    @Body() dto: DirectCallCameraOfferDto,
    @Req() req: DirectCallRequest,
  ): Promise<DirectCallCameraAnswerDto> {
    if (req.hub) {
      throw new ForbiddenException(
        'Solo el residente que tomó la llamada puede ver las cámaras',
      );
    }
    const participant = await this.participantOf(sessionId, req);
    const grant = this.directCalls.authorizeEntranceCamera(
      sessionId,
      dto.callId,
      participant,
      dto.cameraId,
    );
    const camera = grant.camera;
    await this.assertStillEntranceCamera(grant);
    // Always the light sub-stream (the client cannot ask for the main one);
    // without a sub-stream the streams service falls back to the main one.
    const negotiation = await this.streams.forwardOfferToMediaMtx(
      dto.offer,
      camera.id,
      'sub',
      { requireSessionResource: true },
    );
    this.directCalls.attachEntranceCamera(
      sessionId,
      dto.callId,
      camera,
      negotiation.resource,
    );
    return { answer: negotiation.answer, quality: negotiation.quality };
  }

  /**
   * The list was frozen when the call started: on every request the camera
   * must still be in the CURRENT list of the kiosk, active and not deleted.
   * A lookup failure denies the video (fail-closed).
   */
  private async assertStillEntranceCamera(
    grant: DirectCallEntranceCameraGrant,
  ): Promise<void> {
    let stillListed: boolean;
    try {
      stillListed = await this.entranceCameras.isStillEntranceCamera(
        grant.organizationId,
        grant.hubId,
        grant.camera.id,
      );
    } catch (error: unknown) {
      this.logger.warn(
        `No se pudo revalidar la cámara de la entrada (se niega el video): ${errorMessage(error)}`,
      );
      throw new ServiceUnavailableException(
        'No se pudo verificar la cámara de la entrada',
      );
    }
    if (!stillListed) {
      throw new ForbiddenException(DIRECT_CALL_CAMERA_NOT_ALLOWED_MESSAGE);
    }
  }

  /** The visitor's entrance cameras; a lookup failure only means "no video". */
  private async entranceCamerasOf(
    organizationId: string,
    hubId: string | null,
  ): Promise<DirectCallEntranceCamera[]> {
    try {
      return await this.entranceCameras.forSessionHub(organizationId, hubId);
    } catch (error: unknown) {
      this.logger.warn(
        `No se pudieron leer las cámaras de la entrada (la llamada sigue sin video): ${errorMessage(error)}`,
      );
      return [];
    }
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
