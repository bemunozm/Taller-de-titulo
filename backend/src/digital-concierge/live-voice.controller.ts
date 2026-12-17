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
  LIVE_VOICE_ERROR_CODES,
  type LiveVoiceEndReason,
} from './dto/live-voice.dto';
import {
  SessionStatus,
  VIRTUAL_KIOSK_SESSION_SOURCE,
} from './entities/concierge-session.entity';
import { ConciergeAuthGuard } from './guards/concierge-auth.guard';
import { LiveVoiceConfig } from './live-voice.config';
import {
  type ConciergeSessionOrigin,
  DigitalConciergeService,
} from './services/digital-concierge.service';
import { DirectCallService } from './direct-call/direct-call.service';
import { liveCallDeviceKey } from './services/live-call.registry';
import { LiveSidebandService } from './services/live-sideband.service';
import { LiveVoiceSessionService } from './services/live-voice-session.service';
import {
  VirtualCallAdmissionService,
  type VirtualCallRequest,
} from './services/virtual-call-admission.service';
import { AllowVisitorSessions } from './virtual-access/allow-visitor-sessions.decorator';
import { VIRTUAL_CALL_TOO_MANY_MESSAGE } from './virtual-access/virtual-call-limits';
import type { AuthenticatedVisitor } from './virtual-access/visitor-session.guard';

type VoiceRequest = Request &
  AuthorizedContextRequest & { visitor?: AuthenticatedVisitor };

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
 *
 * Virtual kiosk (docs/modulos/kiosco-virtual.md): a visitor's phone with a
 * visitor session can also place a call (`@AllowVisitorSessions()`), with its
 * own channel (`virtual-kiosk`, same tools as the web kiosk), its own slot
 * (`hubId:visitorId`) and its own limits (`VirtualCallAdmissionService`). A
 * visitor only ever operates the session it owns.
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
    private readonly admission: VirtualCallAdmissionService,
    private readonly directCalls: DirectCallService,
  ) {}

  /**
   * POST /concierge/voice/sessions
   * Crea la sesión de voz: 201 `{ sessionId, sdpAnswer, maxCallSeconds }`.
   * 409 si el kiosko ya tiene una llamada activa; 400 si el offer no sirve;
   * 502 si OpenAI falla (mensaje saneado).
   */
  @Post('sessions')
  @AllowVisitorSessions()
  @RateLimit('concierge-session-start', {
    // One single 429 for a visitor, whichever limit of this route it hits.
    visitorError: {
      message: VIRTUAL_CALL_TOO_MANY_MESSAGE,
      code: LIVE_VOICE_ERROR_CODES.TOO_MANY_CALLS,
    },
  })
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
    const organizationId = req.tenantContext?.organizationId ?? null;
    // The channel comes from the authenticated credential, never from the body.
    const caller = this.visitorCaller(req, hub, baseCtx, dto.houseNumber);
    if (!caller && baseCtx.channel !== 'web-kiosk') {
      throw new ForbiddenException(
        'La voz Live solo está habilitada para el kiosko web',
      );
    }
    const deviceKey = liveCallDeviceKey(hub.hubId, caller?.visitorId);

    if (caller) {
      // Per-IP limits first (started calls and rejected attempts, counted
      // apart): a blocked IP gets its answer before any slot or house lookup.
      await this.admission.assertIpAllowed(caller);
      // One call per phone and a cap of simultaneous visitor calls per
      // condominium; synchronous reservation (no races).
      const reservation = this.sideband.reserveVisitor(
        caller.hubId,
        caller.visitorId,
      );
      if (reservation !== 'ok') {
        throw await this.admission.reject(
          caller,
          reservation === 'device-busy' ? 'device_busy' : 'line_busy',
        );
      }
    } else if (!this.sideband.reserveDevice(hub.hubId)) {
      // Una llamada activa por kiosko; la reserva es síncrona (sin carreras).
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
      let socketId = dto.socketId;
      let origin: ConciergeSessionOrigin = {
        hubId: hub.hubId,
        source: 'hub',
        organizationId,
      };
      if (caller) {
        // Database caps and the house the call is pinned to. A rejection
        // throws here: the slot is released below, nothing else was created.
        const admitted = await this.admission.admit(caller);
        socketId = undefined;
        origin = {
          hubId: caller.hubId,
          source: VIRTUAL_KIOSK_SESSION_SOURCE,
          organizationId: caller.organizationId,
          visitorId: caller.visitorId,
          targetFamilyId: admitted.targetFamilyId,
          targetFamilyCandidates: admitted.targetFamilyCandidates,
          destinationHouse: admitted.destinationHouse,
        };
      }
      conciergeSessionId = await this.conciergeService.startVoiceSession(
        socketId,
        origin,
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
        ...(caller ? { visitorId: caller.visitorId } : {}),
        organizationId,
        ctx,
        outcomeNonce: started.outcomeNonce,
      });
      attached = true;
      if (caller) {
        await this.admission.recordStarted(caller, conciergeSessionId);
      }

      return {
        sessionId: conciergeSessionId,
        sdpAnswer: started.sdpAnswer,
        maxCallSeconds: this.config.values.maxCallSeconds,
      };
    } catch (error: unknown) {
      this.sideband.releaseDevice(deviceKey);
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
  @AllowVisitorSessions()
  @HttpCode(204)
  @RateLimit('concierge-session')
  async endSession(
    @Param('sessionId') sessionId: string,
    @Req() req: VoiceRequest,
    @Body() dto?: EndLiveVoiceSessionDto,
  ): Promise<void> {
    if (req.hub) {
      // A visitor (virtual kiosk) only ends THEIR call: same hub AND same
      // `visitorId`; a fixed kiosk never ends a visitor's call.
      await this.conciergeService.findSessionForDevice(
        sessionId,
        toDeviceConciergeActor(req.hub, req.visitor),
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
    const finalStatus = FINAL_STATUS_BY_REASON[reason];
    if (this.directCalls.hasDirectCall(sessionId)) {
      // Handed over to a direct call: Sofía's voice may still be saying the
      // handover phrase (closed by `sideband.end`), and the session no longer
      // closes with it. Leaving the whole session ends the direct call too.
      await this.sideband.end(sessionId, finalStatus);
      await this.directCalls.abandon(sessionId, finalStatus);
      return;
    }
    await this.sideband.end(sessionId, finalStatus);
  }

  /**
   * The request of a visitor's phone, or `null` for a device. A `virtual-kiosk`
   * identity is only produced by `VisitorSessionGuard`, always with
   * `req.visitor` and a condominium; anything else is rejected.
   */
  private visitorCaller(
    req: VoiceRequest,
    hub: AuthenticatedHub,
    ctx: AuthorizedContext,
    houseNumber: string,
  ): VirtualCallRequest | null {
    if (ctx.channel !== 'virtual-kiosk') {
      return null;
    }
    const visitor = req.visitor;
    if (!visitor || !hub.organizationId) {
      throw new ForbiddenException(
        'El acceso virtual requiere una sesión de visitante con condominio',
      );
    }
    return {
      hubId: hub.hubId,
      organizationId: hub.organizationId,
      visitorId: visitor.visitorId,
      houseNumber,
      clientIp: req.ip ?? req.socket?.remoteAddress,
    };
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
