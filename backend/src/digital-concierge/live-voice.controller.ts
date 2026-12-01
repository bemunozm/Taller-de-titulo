import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  RequestTimeoutException,
  HttpCode,
  Logger,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  AuthorizedContextFactory,
  type AuthorizedContextRequest,
} from '../agent/authorized-context.factory';
import type { AuthorizedContext } from '../agent/types/authorized-context.type';
import { RateLimit } from '../common/rate-limit/rate-limit.decorator';
import { errorMessage } from '../common/utils/error-message.util';
import type { AuthenticatedHub } from '../hub/guards/hub-auth.guard';
import { toDeviceConciergeActor } from './concierge-actor';
import {
  CreateLiveVoiceSessionDto,
  type CreateLiveVoiceSessionResponseDto,
  EndLiveVoiceSessionDto,
  type LiveVoiceEndReason,
} from './dto/live-voice.dto';
import { SessionStatus } from './entities/concierge-session.entity';
import { ConciergeAuthGuard } from './guards/concierge-auth.guard';
import { LiveVoiceConfig } from './live-voice.config';
import { DigitalConciergeService } from './services/digital-concierge.service';
import { LiveSidebandService } from './services/live-sideband.service';
import { LiveVoiceSessionService } from './services/live-voice-session.service';

type VoiceRequest = Request & AuthorizedContextRequest;

/** Estado final de la sesión según el motivo que manda el kiosko (igual que el `/end` legacy). */
const FINAL_STATUS_BY_REASON: Record<LiveVoiceEndReason, SessionStatus> = {
  completed: SessionStatus.COMPLETED,
  cancelled: SessionStatus.CANCELLED,
  timeout: SessionStatus.TIMEOUT,
};

/**
 * Voz del kiosko con la Live API de OpenAI (docs/modulos/kiosco-voz-gpt-live.md).
 *
 * El navegador manda su SDP offer; el backend crea la sesión (con la API key,
 * que nunca sale), devuelve el SDP answer y mantiene el sideband que ejecuta
 * las tools. Mismo transporte de autenticación que `session/start`
 * (`ConciergeAuthGuard`); solo un kiosko web inicia llamadas.
 */
@Controller('concierge/voice')
@UseGuards(ConciergeAuthGuard)
export class LiveVoiceController {
  private readonly logger = new Logger(LiveVoiceController.name);

  constructor(
    private readonly conciergeService: DigitalConciergeService,
    private readonly liveVoiceSession: LiveVoiceSessionService,
    private readonly sideband: LiveSidebandService,
    private readonly authorizedContextFactory: AuthorizedContextFactory,
    private readonly config: LiveVoiceConfig,
  ) {}

  /**
   * POST /concierge/voice/sessions
   * Crea la sesión de voz: 201 `{ sessionId, sdpAnswer, maxCallSeconds }`.
   * 409 si el kiosko ya tiene una llamada activa; 400 si el offer no sirve;
   * 502 si OpenAI falla (mensaje saneado).
   */
  @Post('sessions')
  @RateLimit('concierge-session-start')
  async createSession(
    @Body() dto: CreateLiveVoiceSessionDto,
    @Req() req: VoiceRequest,
  ): Promise<CreateLiveVoiceSessionResponseDto> {
    const hub: AuthenticatedHub | undefined = req.hub;
    if (!hub) {
      throw new ForbiddenException(
        'Solo un kiosko del condominio puede iniciar una llamada de voz',
      );
    }
    const baseCtx = this.authorizedContextFactory.fromRequest(req);
    if (baseCtx.channel !== 'web-kiosk') {
      throw new ForbiddenException(
        'La voz Live solo está habilitada para el kiosko web',
      );
    }
    const organizationId = req.tenantContext?.organizationId ?? null;

    // Una llamada activa por kiosko; la reserva es síncrona (sin carreras).
    if (!this.sideband.reserveDevice(hub.hubId)) {
      throw new ConflictException(
        'Este kiosko ya tiene una llamada de voz activa',
      );
    }

    // El kiosko aborta a los 25 s: si se fue antes de la respuesta, la
    // llamada recién creada no tiene a quién entregarse.
    const res = req.res;
    let aborted = false;
    const onResponseClose = (): void => {
      if (!res?.writableFinished) {
        aborted = true;
      }
    };
    res?.once('close', onResponseClose);

    let conciergeSessionId: string | null = null;
    let liveSessionId: string | null = null;
    let attached = false;
    try {
      conciergeSessionId = await this.conciergeService.startVoiceSession(
        dto.socketId,
        { hubId: hub.hubId, source: 'hub', organizationId },
      );
      const ctx: AuthorizedContext = {
        ...baseCtx,
        sessionId: conciergeSessionId,
      };

      const started = await this.liveVoiceSession.start({
        houseNumber: dto.houseNumber,
        sdpOffer: dto.sdpOffer,
        ctx,
      });

      liveSessionId = started.liveSessionId;

      if (aborted || req.socket?.destroyed) {
        throw new RequestTimeoutException(
          'El kiosko cerró la conexión antes de completar la llamada',
        );
      }

      this.sideband.attach({
        conciergeSessionId,
        liveSessionId: started.liveSessionId,
        hubId: hub.hubId,
        organizationId,
        ctx,
        outcomeNonce: started.outcomeNonce,
      });
      attached = true;

      return {
        sessionId: conciergeSessionId,
        sdpAnswer: started.sdpAnswer,
        maxCallSeconds: this.config.values.maxCallSeconds,
      };
    } catch (error: unknown) {
      this.sideband.releaseDevice(hub.hubId);
      if (liveSessionId && !attached) {
        // Creada en OpenAI (y facturando) pero sin sideband: se cierra upstream.
        void this.sideband.closeUpstream(liveSessionId);
      }
      if (conciergeSessionId) {
        await this.cancelOrphanSession(conciergeSessionId);
      }
      throw error;
    } finally {
      res?.off('close', onResponseClose);
    }
  }

  /**
   * POST /concierge/voice/sessions/:sessionId/end
   * Cierra la llamada (manda `session.close`): 204, idempotente. Un
   * dispositivo solo cierra SU sesión; un humano, las de su condominio.
   * Body opcional `{ reason?: 'completed' | 'cancelled' | 'timeout' }` (default
   * `completed`): define el estado final, como el `finalStatus` del `/end` legacy.
   */
  @Post('sessions/:sessionId/end')
  @HttpCode(204)
  @RateLimit('concierge-session')
  async endSession(
    @Param('sessionId') sessionId: string,
    @Req() req: VoiceRequest,
    @Body() dto?: EndLiveVoiceSessionDto,
  ): Promise<void> {
    if (req.hub) {
      await this.conciergeService.findSessionForDevice(
        sessionId,
        toDeviceConciergeActor(req.hub),
      );
    } else {
      const ctx = this.authorizedContextFactory.fromRequest(req);
      await this.conciergeService.findSessionForTenant(sessionId, ctx);
    }
    const reason = dto?.reason ?? 'completed';
    // Who hung up and why (kiosk button / cancel / timeout): diagnosable from the log.
    this.logger.log(
      `Cierre pedido por ${req.hub ? 'el dispositivo' : 'un usuario'}: sesión ${sessionId.slice(0, 8)} motivo=${reason}`,
    );
    await this.sideband.end(sessionId, FINAL_STATUS_BY_REASON[reason]);
  }

  /** La sesión de BD quedó creada pero la llamada no arrancó: se cancela. */
  private async cancelOrphanSession(sessionId: string): Promise<void> {
    try {
      await this.conciergeService.endSessionIfActive(
        sessionId,
        SessionStatus.CANCELLED,
      );
    } catch (error: unknown) {
      this.logger.error(
        `No se pudo cancelar la sesión huérfana ${sessionId}: ${errorMessage(error)}`,
      );
    }
  }
}
