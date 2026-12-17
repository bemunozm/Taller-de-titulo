import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { buildSofiaStartInstruction } from '../../agent/prompts/sofia.prompt';
import { ToolDispatcherService } from '../../agent/tool-dispatcher.service';
import { ToolRegistryService } from '../../agent/tool-registry.service';
import type { AuthorizedContext } from '../../agent/types/authorized-context.type';
import { scrubPiiInText } from '../../common/privacy/pii-mask';
import { errorMessage } from '../../common/utils/error-message.util';
import type {
  LiveVoiceCallEndReason,
  LiveVoiceEvent,
  LiveVoiceToolResult,
} from '../dto/live-voice.dto';
import {
  type ClosingCause,
  closingThresholdsFrom,
  LiveCallClosing,
} from './live-call-closing';
import { SessionStatus } from '../entities/concierge-session.entity';
import { LiveVoiceConfig } from '../live-voice.config';
import {
  buildDelegateOutcomeNote,
  buildDirectCallHandoffContext,
  buildResidentOutcomeContext,
  DIRECT_CALL_HANDOFF_INSTRUCTION,
  type ResidentOutcome,
} from '../live-voice-outcome';
import {
  ConciergeEventRouter,
  conciergeEventTargetOf,
} from '../virtual-access/concierge-event-router';
import { DigitalConciergeService } from './digital-concierge.service';
import {
  type LiveCall,
  liveCallDeviceKey,
  type LiveCallOwner,
  LiveCallRegistry,
  type VisitorCallReservation,
} from './live-call.registry';
import { LiveSessionCloser } from './live-session-closer';
import type { ResidentDecision } from './resident-decision.bus';
import type { DoorAccessType } from '../../hub/hub-access-type';
import {
  SIDEBAND_CONNECTION_FACTORY,
  type SidebandConnection,
  type SidebandConnectionFactory,
} from './sideband-connection';

/** Eventos de audio reflejados por el sideband: pesan y no se procesan ni se loguean. */
const HEAVY_EVENT_TYPES: ReadonlySet<string> = new Set([
  'session.input_audio.append',
  'session.output_audio.delta',
]);

/** Eventos anidados de `response.event` que cierran una respuesta de la delegación. */
const DELEGATION_END_EVENT_TYPES: ReadonlySet<string> = new Set([
  'response.completed',
  'response.done',
  'response.failed',
  'response.incomplete',
  'response.cancelled',
]);
/** Máximo de empujones por delegación estancada en una llamada. */
const MAX_STALL_PUSHES = 3;
/** Tope de espera a una delegación "en curso" cuyo fin no se vio. */
const DELEGATION_INFLIGHT_MAX_MS = 15_000;
/** Reintento mientras hay una delegación o tool en curso. */
const STALL_RECHECK_MS = 2_000;
/** Guía de comportamiento (no documentada por OpenAI como forzado; red de seguridad). */
/**
 * Cierre ordenado: pedido de UNA frase corta de despedida (guía de
 * comportamiento, `session.instructions.append`). Solo se envía cuando la
 * estimación dice que Sofía no está hablando (puede interrumpir el habla en curso).
 */
const FAREWELL_INSTRUCTION_TEXT =
  'La conversación terminó. Despídete ahora del visitante con UNA sola frase corta y cálida, sin preguntar nada ni agregar información.';
/** Revoca un pedido de despedida anterior (las instrucciones se acumulan). */
const FAREWELL_REVOKE_TEXT =
  'Ignora la indicación anterior de despedirte: la conversación sigue. Responde al visitante con normalidad.';
const STALL_NUDGE_TEXT =
  'El visitante acaba de responder. Genera <|SpawnThinking|> ahora con lo que dijo; no digas que estás esperando ni inventes resultados.';

const FINALIZAR_LLAMADA = 'finalizar_llamada';
const NOTIFICAR_RESIDENTE = 'notificar_residente';
const REENVIAR_NOTIFICACION = 'reenviar_notificacion';
const PEDIR_HABLAR_CON_RESIDENTE = 'pedir_hablar_con_residente';

/** Cuántos `event_id` recientes se recuerdan para el replay de 3 s del sideband. */
const MAX_SEEN_EVENT_IDS = 2000;
/** Mensajes en cola mientras el socket abre. */
const MAX_PENDING_MESSAGES = 50;
/** Espera por `session.closed` tras pedir el cierre, antes de darlo por terminado. */
const CLOSE_CONFIRMATION_TIMEOUT_MS = 15_000;
/** Largo máximo del error de una tool que se devuelve al modelo y al kiosko. */
const MAX_TOOL_ERROR_LENGTH = 300;
/** Respuesta fija a una tool de re-notificación vetada tras el desenlace. */
const POST_OUTCOME_TOOL_BLOCKED_MESSAGE =
  'Acción no permitida después de la decisión del residente';

/** Respuesta fija a una tool que llega con el cierre de la llamada ya pedido. */
const CALL_CLOSING_MESSAGE = 'La llamada se está cerrando';

const TOOL_FAILED_MESSAGE = 'La herramienta no pudo completarse';
/** Respuesta fija para una tool que no está en el catálogo ofrecido al canal. */
const TOOL_UNAVAILABLE_MESSAGE = 'Herramienta no disponible';
/** Largo máximo del nombre de una tool y del call_id que se aceptan del modelo. */
const MAX_TOOL_NAME_LENGTH = 64;
const MAX_CALL_ID_LENGTH = 128;
/** Tope de espera de la BD al apagar el backend con llamadas activas. */
const SHUTDOWN_DB_TIMEOUT_MS = 3_000;

/**
 * Eventos que prueban que el par WebRTC del navegador está vivo: arranque de
 * la sesión, audio del micrófono reflejado, audio de salida y transcripciones
 * (la línea de tiempo de la sesión solo avanza con audio real).
 */
function isPeerLiveSignal(type: string): boolean {
  return (
    type === 'session.started' ||
    type === 'session.input_audio.append' ||
    type === 'session.output_audio.delta' ||
    type.startsWith('session.input_transcript.') ||
    type.startsWith('session.output_transcript.')
  );
}

export interface AttachLiveCallInput {
  conciergeSessionId: string;
  liveSessionId: string;
  hubId: string;
  /** Visitor session that owns the call (virtual kiosk); omitted for a fixed kiosk. */
  visitorId?: string | null;
  organizationId: string | null;
  /** Contexto autorizado del kiosko, ya con `sessionId`. */
  ctx: AuthorizedContext;
  /** Marca secreta de la llamada, la misma que va en las instrucciones de voz. */
  outcomeNonce: string;
}

/**
 * Sideband (servidor) de las llamadas Live del kiosko: una conexión
 * WebSocket por llamada activa, que ejecuta las tools de la delegación en el
 * backend (`ToolDispatcherService`) y le avisa al kiosko por el socket.
 * Protocolo verificado en docs/modulos/kiosco-voz-gpt-live.md §4-§8.
 *
 * IMPORTANTE (scope): este servicio es REQUEST-SCOPED de forma implícita
 * (depende de `ToolRegistryService`, que depende de servicios request-scoped),
 * por lo que Nest NO ejecuta sus `onModuleInit`/`onModuleDestroy` y cada
 * request crea una instancia. Todo estado compartido (llamadas, cupo por
 * kiosko) y toda suscripción global (decisiones del residente, revocaciones de
 * hub, apagado) viven en el singleton `LiveCallRegistry`, que despacha los
 * eventos a la instancia dueña de cada llamada (`LiveCallOwner`). La
 * instancia que crea la llamada captura el request del hub, que es el tenant
 * con el que se ejecutan sus tools.
 *
 * LÍMITE: el registro vive en memoria de ESTE proceso. Sirve con una sola
 * instancia del backend (el caso de la tesis); con varias habría que mover el
 * sideband a un proceso dedicado o enrutar por sticky session.
 *
 * Seguridad: el sideband nunca loguea eventos de audio, transcripciones,
 * argumentos ni resultados de tools (llevan datos personales), solo ids de
 * sesión, nombres de tool y códigos de error.
 */
@Injectable()
export class LiveSidebandService implements LiveCallOwner {
  private readonly logger = new Logger(LiveSidebandService.name);

  constructor(
    private readonly config: LiveVoiceConfig,
    private readonly toolDispatcher: ToolDispatcherService,
    private readonly toolRegistry: ToolRegistryService,
    private readonly conciergeService: DigitalConciergeService,
    private readonly eventRouter: ConciergeEventRouter,
    @Inject(SIDEBAND_CONNECTION_FACTORY)
    private readonly connectionFactory: SidebandConnectionFactory,
    private readonly closer: LiveSessionCloser,
    /** Singleton: el estado compartido entre requests vive acá. */
    private readonly registry: LiveCallRegistry,
  ) {}

  /**
   * Reserva el cupo de llamada del dispositivo (una llamada activa por
   * kiosko). Síncrono: dos requests concurrentes no pasan las dos.
   */
  reserveDevice(hubId: string): boolean {
    return this.registry.reserveDevice(hubId);
  }

  /**
   * Reserves the call slot of a visitor's phone: one call per phone and a cap
   * of simultaneous visitor calls per condominium (`LiveCallRegistry`).
   */
  reserveVisitor(hubId: string, visitorId: string): VisitorCallReservation {
    return this.registry.reserveVisitor(hubId, visitorId);
  }

  /**
   * Libera el cupo si la llamada no llegó a engancharse (error al crear).
   * `deviceKey`: el `hubId` del kiosko o `liveCallDeviceKey(hubId, visitorId)`.
   */
  releaseDevice(deviceKey: string): void {
    this.registry.releaseDevice(deviceKey);
  }

  /** ¿Hay una llamada activa para esa sesión? */
  hasCall(conciergeSessionId: string): boolean {
    return this.registry.has(conciergeSessionId);
  }

  /**
   * Abre el sideband de una llamada recién creada. No espera a que el socket
   * abra: el servidor reproduce los últimos 3 s de eventos al conectar, y lo
   * enviado antes de abrir queda en cola.
   */
  attach(input: AttachLiveCallInput): void {
    // Revocado mientras solo tenía la reserva: no se engancha (el controller
    // cierra upstream y cancela la sesión al ver este error).
    const visitorId = input.visitorId ?? null;
    const deviceKey = liveCallDeviceKey(input.hubId, visitorId);
    this.registry.assertNotRevoked(deviceKey);
    const apiKey = this.config.apiKey;
    // El cierre ordenado se crea con la llamada y la conoce recién al registrarla.
    let liveRef: LiveCall | null = null;
    const call: Omit<LiveCall, 'connection'> = {
      conciergeSessionId: input.conciergeSessionId,
      liveSessionId: input.liveSessionId,
      hubId: input.hubId,
      visitorId,
      deviceKey,
      owner: this,
      target: conciergeEventTargetOf({
        hubId: input.hubId,
        organizationId: input.organizationId,
        visitorId,
      }),
      ctx: input.ctx,
      pending: [],
      seenEventIds: new Set(),
      handledCallIds: new Set(),
      toolChain: Promise.resolve(),
      reason: null,
      closeRequested: false,
      terminated: false,
      awaitingResident: false,
      outcomeDelivered: false,
      outcome: null,
      resendUsed: false,
      lateDecisionUsed: false,
      greetingNudged: false,
      startedAtWall: null,
      firstVoiceLogged: false,
      lastVisitorEndMs: null,
      lastDelegationOffsetMs: null,
      delegationInFlight: false,
      lastBackendActivityAt: 0,
      toolsPending: 0,
      stallPushes: 0,
      outcomeNonce: input.outcomeNonce,
      endStatus: null,
      peerSeen: false,
      closing: this.createClosing(() => liveRef),
      endCause: null,
      handedOff: false,
      closedByClient: false,
      connectTimer: null,
      watchdogTimer: null,
      closeConfirmationTimer: null,
      residentTimer: null,
      stallTimer: null,
    };

    let connection: SidebandConnection;
    try {
      if (!apiKey) {
        throw new Error('OPENAI_API_KEY no está configurada');
      }
      connection = this.connectionFactory(this.sidebandUrl(input), apiKey);
    } catch (error: unknown) {
      this.logger.error(
        `No se pudo abrir el sideband de la sesión ${input.conciergeSessionId}: ${errorMessage(error)}`,
      );
      call.closing.dispose();
      this.registry.clearDevice(deviceKey);
      throw error;
    }

    const live: LiveCall = { ...call, connection };
    liveRef = live;
    try {
      this.registry.register(live);
    } catch (error: unknown) {
      live.closing.dispose();
      throw error;
    }

    connection.onOpen(() => this.flushPending(live));
    connection.onMessage((raw) => this.handleRaw(live, raw));
    connection.onError((message) => {
      this.logger.warn(
        `Error del sideband de la sesión ${live.conciergeSessionId}: ${scrubPiiInText(message)}`,
      );
    });
    connection.onClose(() => {
      // Sin `session.closed`: el sideband se perdió y la llamada ya no tiene
      // tools -> terminal con error (el kiosko corta el audio). La sesión
      // sigue viva en OpenAI (y facturando): UN re-attach efímero solo para
      // mandar `session.close` (no ejecuta tools, ignora el replay). Si ya se
      // pidió el cierre (`session.close` enviado) no hace falta.
      if (!live.terminated && !live.closeRequested) {
        live.endCause ??= 'error';
        void this.closer.close(live.liveSessionId);
      }
      this.terminate(live, live.closeRequested ? null : 'error');
    });

    // Plazo de conexión: si nunca llega señal de un par WebRTC vivo (el
    // navegador murió, abortó o no negoció), se cierra la sesión.
    live.connectTimer = this.startTimer(() => {
      live.reason ??= 'error';
      live.endCause ??= 'error';
      this.logger.warn(
        `Sesión ${live.conciergeSessionId}: sin señal del par WebRTC a tiempo, se cierra`,
      );
      this.requestClose(live);
    }, this.config.values.connectDeadlineSeconds * 1000);

    live.watchdogTimer = this.startTimer(() => {
      live.reason = live.reason === 'finalized' ? 'finalized' : 'timeout';
      live.endCause ??= 'call_max';
      this.requestClose(live);
    }, this.config.values.maxCallSeconds * 1000);

    this.logger.log(
      `Sideband abierto: sesión ${live.conciergeSessionId} (llamadas activas: ${this.registry.size})`,
    );
  }

  /**
   * Cierre pedido por el kiosko (`POST .../end`), idempotente. Con sideband
   * activo manda `session.close` y la limpieza ocurre con `session.closed`; sin
   * él, solo se asegura que la `ConciergeSession` quede cerrada.
   */
  async end(
    conciergeSessionId: string,
    finalStatus: SessionStatus = SessionStatus.COMPLETED,
  ): Promise<void> {
    const call = this.registry.get(conciergeSessionId);
    if (call) {
      // Corte asistido por el cliente: `/end` durante un `closing` completa
      // el cierre ordenado (Sofía ya terminó de sonar según el navegador).
      const closingCause = call.closing.isWrapping()
        ? call.closing.closingCause()
        : null;
      if (closingCause !== null) {
        call.reason ??= 'finalized';
        call.endCause ??= closingCause;
        call.closedByClient = true;
      } else {
        call.endCause ??= 'device';
      }
      if (call.reason === null) {
        call.reason = 'closed';
        call.endStatus = finalStatus;
      }
      this.requestClose(call);
      return;
    }
    await this.conciergeService.endSessionIfActive(
      conciergeSessionId,
      finalStatus,
    );
  }

  /**
   * Revocación del kiosko (secret rotado, hub desactivado, cambio de
   * condominio): corta su llamada activa. La sesión queda CANCELLED.
   */
  endForDevice(hubId: string): void {
    this.registry.endForDevice(hubId);
  }

  /** `LiveCallOwner`: el registro avisa que el kiosko de esta llamada fue revocado. */
  handleDeviceRevoked(call: LiveCall): void {
    this.logger.warn(
      `Kiosko ${call.hubId} revocado: se cierra la llamada de la sesión ${call.conciergeSessionId}`,
    );
    call.reason ??= 'error';
    call.endCause ??= 'error';
    this.requestClose(call);
  }

  /**
   * `LiveCallOwner`: a resident took a direct call (`DirectCallService`). The
   * resident's wait is paused (no "no response" while they talk), Sofía gets
   * ONE handover phrase through the authenticated system update
   * (`outcomeNonce`) and the call hangs up when she finishes saying it
   * (`LiveCallClosing.onDirectCallHandoff`, hard cap 8 s). Closing the OpenAI
   * session ends the voice cost; the `ConciergeSession` and its request stay
   * open (see `finishSession`).
   */
  handOffToDirectCall(call: LiveCall): boolean {
    if (
      call.terminated ||
      call.closeRequested ||
      call.handedOff ||
      call.closing.isWrapping()
    ) {
      return false;
    }
    call.handedOff = true;
    for (const key of ['residentTimer', 'stallTimer'] as const) {
      const timer = call[key];
      if (timer) {
        clearTimeout(timer);
        call[key] = null;
      }
    }
    call.awaitingResident = false;
    this.send(call, {
      type: 'session.commentary.append',
      event_id: randomUUID(),
      delegation_id: null,
      content: buildDirectCallHandoffContext(call.outcomeNonce),
    });
    this.send(call, {
      type: 'session.instructions.append',
      event_id: randomUUID(),
      delegation_id: null,
      content: DIRECT_CALL_HANDOFF_INSTRUCTION,
    });
    call.closing.onDirectCallHandoff();
    this.logger.log(
      `Sesión ${call.conciergeSessionId.slice(0, 8)}: traspaso a llamada directa con el residente (Sofía se despide y se cierra la voz)`,
    );
    return true;
  }

  /** Cierra en OpenAI una sesión creada que nunca se enganchó (best-effort, no lanza). */
  async closeUpstream(liveSessionId: string): Promise<void> {
    await this.closer.close(liveSessionId);
  }

  // ---------------------------------------------------------------------
  // Eventos del sideband
  // ---------------------------------------------------------------------

  private handleRaw(call: LiveCall, raw: string): void {
    if (call.terminated) {
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.logger.debug(
        `Sideband ${call.conciergeSessionId}: mensaje que no es JSON, descartado`,
      );
      return;
    }
    const event = asRecord(parsed);
    const type = event?.type;
    if (!event || typeof type !== 'string') {
      return;
    }
    if (!call.peerSeen && isPeerLiveSignal(type)) {
      call.peerSeen = true;
      if (call.connectTimer) {
        clearTimeout(call.connectTimer);
        call.connectTimer = null;
      }
    }
    if (HEAVY_EVENT_TYPES.has(type)) {
      // Audio de Sofía reflejado: solo su tiempo (estimación del fin del audio).
      if (type === 'session.output_audio.delta') {
        call.closing.onSofiaOutput(event.start_ms, event.end_ms);
      }
      return;
    }
    // Solo timing (nunca el contenido): primera voz y red de seguridad de
    // delegación estancada.
    if (
      type === 'session.input_transcript.delta' ||
      type === 'session.output_transcript.delta'
    ) {
      const transcriptId = event.event_id;
      if (
        typeof transcriptId === 'string' &&
        this.isReplay(call, transcriptId)
      ) {
        return;
      }
      this.feedClosing(call, type, event);
      this.handleTranscriptTiming(call, type, event);
      return;
    }

    // El sideband reproduce los últimos 3 s al conectar: un mismo evento no
    // se procesa dos veces.
    const eventId = event.event_id;
    if (typeof eventId === 'string' && this.isReplay(call, eventId)) {
      return;
    }

    switch (type) {
      case 'session.started':
        call.startedAtWall ??= Date.now();
        call.closing.onSessionStarted();
        this.nudgeGreeting(call);
        return;
      case 'session.delegation.created':
        this.handleDelegationCreated(call, event);
        return;
      case 'response.event':
        this.handleResponseEvent(call, event);
        return;
      case 'session.closed':
        this.handleSessionClosed(call, event);
        return;
      case 'error':
        this.handleUpstreamError(call, event);
        return;
      default:
        return;
    }
  }

  /**
   * Respaldo del mensaje `developer` de arranque (Live API, "Greet before the
   * caller speaks"): repite la orden de saludar una vez tras `session.started`
   * para que Sofía hable primero sin esperar audio del visitante.
   */
  private nudgeGreeting(call: LiveCall): void {
    if (call.greetingNudged) {
      return;
    }
    call.greetingNudged = true;
    // `instructions.append` es la guía de comportamiento (el commentary es
    // contexto y la voz no siempre lo obedece).
    this.send(call, {
      type: 'session.instructions.append',
      event_id: randomUUID(),
      delegation_id: null,
      content: buildSofiaStartInstruction(),
    });
  }

  /**
   * Timing de las transcripciones, sin loguear contenido: latencia de la
   * primera voz y armado de la red de seguridad de delegación estancada.
   */
  private handleTranscriptTiming(
    call: LiveCall,
    type: string,
    event: Record<string, unknown>,
  ): void {
    if (type === 'session.output_transcript.delta') {
      if (call.firstVoiceLogged) {
        return;
      }
      call.firstVoiceLogged = true;
      const startMs =
        typeof event.start_ms === 'number' && Number.isFinite(event.start_ms)
          ? String(Math.round(event.start_ms))
          : 'n/d';
      const wallMs =
        call.startedAtWall === null
          ? 'n/d'
          : String(Date.now() - call.startedAtWall);
      this.logger.log(
        `Primera voz: sesión ${call.conciergeSessionId.slice(0, 8)} a ${startMs} ms del inicio (${wallMs} ms reloj desde session.started)`,
      );
      return;
    }
    const delta = event.delta;
    if (typeof delta !== 'string' || delta.trim() === '') {
      return;
    }
    const endMs = event.end_ms;
    call.lastVisitorEndMs =
      typeof endMs === 'number' && Number.isFinite(endMs)
        ? Math.max(call.lastVisitorEndMs ?? 0, endMs)
        : (call.lastVisitorEndMs ?? 0) + 1;
    this.armStallTimer(call, this.config.values.delegationStallSeconds * 1000);
  }

  private handleDelegationCreated(
    call: LiveCall,
    event: Record<string, unknown>,
  ): void {
    const offset = event.offset_ms;
    call.lastDelegationOffsetMs =
      typeof offset === 'number' && Number.isFinite(offset) ? offset : null;
    call.delegationInFlight = true;
    call.lastBackendActivityAt = Date.now();
    // Una delegación llegó: el empujón pendiente ya no hace falta.
    this.clearTimer(call, 'stallTimer');
  }

  private armStallTimer(call: LiveCall, delayMs: number): void {
    if (!this.canNudgeStall(call)) {
      return;
    }
    this.clearTimer(call, 'stallTimer');
    call.stallTimer = this.startTimer(() => this.onStallTimer(call), delayMs);
  }

  private canNudgeStall(call: LiveCall): boolean {
    return (
      !call.terminated &&
      !call.closeRequested &&
      !call.handedOff &&
      !call.closing.isWrapping() &&
      !call.awaitingResident &&
      call.outcome === null &&
      call.stallPushes < MAX_STALL_PUSHES
    );
  }

  private onStallTimer(call: LiveCall): void {
    call.stallTimer = null;
    if (!this.canNudgeStall(call)) {
      return;
    }
    // ¿El visitante habló después de la última delegación?
    if (
      call.lastDelegationOffsetMs !== null &&
      (call.lastVisitorEndMs ?? 0) <= call.lastDelegationOffsetMs
    ) {
      return;
    }
    // Delegación o tool en curso: no empujar (con tope por si no llega el fin).
    const busy =
      call.toolsPending > 0 ||
      (call.delegationInFlight &&
        Date.now() - call.lastBackendActivityAt < DELEGATION_INFLIGHT_MAX_MS);
    if (busy) {
      this.armStallTimer(call, STALL_RECHECK_MS);
      return;
    }
    call.stallPushes += 1;
    this.logger.log(
      `Delegación estancada: sesión ${call.conciergeSessionId.slice(0, 8)} empujón=${call.stallPushes}`,
    );
    this.send(call, {
      type: 'session.instructions.append',
      event_id: randomUUID(),
      delegation_id: null,
      content: STALL_NUDGE_TEXT,
    });
  }

  private isReplay(call: LiveCall, eventId: string): boolean {
    if (call.seenEventIds.has(eventId)) {
      return true;
    }
    call.seenEventIds.add(eventId);
    if (call.seenEventIds.size > MAX_SEEN_EVENT_IDS) {
      const oldest = call.seenEventIds.values().next();
      if (!oldest.done) {
        call.seenEventIds.delete(oldest.value);
      }
    }
    return false;
  }

  /** `response.event` -> solo `output_item.done` de un `function_call` (ahí están name y call_id). */
  private handleResponseEvent(
    call: LiveCall,
    envelope: Record<string, unknown>,
  ): void {
    const nested = asRecord(envelope.event);
    if (
      typeof nested?.type === 'string' &&
      DELEGATION_END_EVENT_TYPES.has(nested.type)
    ) {
      call.delegationInFlight = false;
      call.lastBackendActivityAt = Date.now();
      return;
    }
    if (nested?.type !== 'response.output_item.done') {
      return;
    }
    const item = asRecord(nested.item);
    if (item?.type !== 'function_call') {
      return;
    }
    const name = item.name;
    const callId = item.call_id;
    if (
      typeof name !== 'string' ||
      typeof callId !== 'string' ||
      callId.length > MAX_CALL_ID_LENGTH
    ) {
      return;
    }
    const args = typeof item.arguments === 'string' ? item.arguments : '';

    // Una tool a la vez y en orden (`parallel_tool_calls: false`).
    call.toolsPending += 1;
    call.toolChain = call.toolChain
      .then(() => this.runTool(call, name, callId, args))
      .catch((error: unknown) => {
        this.logger.error(
          `Sideband ${call.conciergeSessionId}: falló el manejo de una tool: ${scrubPiiInText(errorMessage(error))}`,
        );
      })
      .finally(() => {
        call.toolsPending -= 1;
        call.lastBackendActivityAt = Date.now();
      });
  }

  private async runTool(
    call: LiveCall,
    name: string,
    callId: string,
    rawArguments: string,
  ): Promise<void> {
    if (call.terminated || call.handledCallIds.has(callId)) {
      return;
    }
    call.handledCallIds.add(callId);

    // Cierre ya pedido (revocación, tope, kiosko colgó): no se ejecuta nada
    // nuevo. Se responde el `function_call_output` de error, sin
    // `response.create` (no debe provocar más habla).
    if (call.closeRequested || call.handedOff) {
      this.logger.warn(
        `Sideband ${call.conciergeSessionId}: function_call ignorado, la llamada se está cerrando`,
      );
      this.send(call, {
        type: 'response.item.create',
        event_id: randomUUID(),
        item: {
          type: 'function_call_output',
          call_id: callId,
          output: JSON.stringify({ error: CALL_CLOSING_MESSAGE }),
        },
      });
      return;
    }

    // Solo las tools ofrecidas a este canal: el nombre viene del modelo y no
    // se repite en logs, kiosko ni errores.
    if (!this.isToolOffered(call, name)) {
      this.logger.warn(
        `Sideband ${call.conciergeSessionId}: function_call con herramienta no ofrecida (len=${name.length})`,
      );
      this.send(call, {
        type: 'response.item.create',
        event_id: randomUUID(),
        item: {
          type: 'function_call_output',
          call_id: callId,
          output: JSON.stringify({ error: TOOL_UNAVAILABLE_MESSAGE }),
        },
      });
      this.send(call, { type: 'response.create', event_id: randomUUID() });
      return;
    }

    // Fail-closed tras el desenlace: nada de re-notificar al residente.
    if (this.isBlockedAfterOutcome(call, name)) {
      this.logger.warn(
        `Sideband ${call.conciergeSessionId}: ${name} vetada tras el desenlace (${call.outcome ?? 'sin desenlace'})`,
      );
      this.send(call, {
        type: 'response.item.create',
        event_id: randomUUID(),
        item: {
          type: 'function_call_output',
          call_id: callId,
          output: JSON.stringify({ error: POST_OUTCOME_TOOL_BLOCKED_MESSAGE }),
        },
      });
      this.send(call, { type: 'response.create', event_id: randomUUID() });
      return;
    }

    let result: LiveVoiceToolResult;
    let output: string;
    let toolOk = false;
    try {
      const args: unknown =
        rawArguments.trim() === '' ? {} : JSON.parse(rawArguments);
      const tool = this.toolDispatcher.resolve(name);
      const data = await this.toolDispatcher.execute(tool, call.ctx, args);
      output = JSON.stringify(data ?? null);
      result = { success: true, data };
      toolOk = true;
    } catch (error: unknown) {
      const safe = safeToolError(error);
      // Solo el nombre de la tool y el mensaje recortado y enmascarado.
      this.logger.warn(
        `Sideband ${call.conciergeSessionId}: la tool ${name} falló: ${safe}`,
      );
      output = JSON.stringify({ error: safe });
      result = { success: false, error: safe };
    }

    // Diagnóstico: solo el nombre (ya validado contra el catálogo) y un
    // booleano; nunca argumentos ni datos (llevan PII).
    this.logger.log(
      `Tool ejecutada: sesión ${call.conciergeSessionId.slice(0, 8)} tool=${name} ok=${String(toolOk)}`,
    );

    if (call.terminated) {
      return;
    }

    this.send(call, {
      type: 'response.item.create',
      event_id: randomUUID(),
      item: { type: 'function_call_output', call_id: callId, output },
    });
    this.send(call, { type: 'response.create', event_id: randomUUID() });

    this.emit(call, {
      type: 'tool_result',
      sessionId: call.conciergeSessionId,
      tool: name,
      result,
    });
    this.applyToolEffects(call, name, result);
  }

  /**
   * Espejo en memoria del cupo de solicitudes al residente (el servidor lo
   * verifica igual en `resendNotification`/`notifyResident` con la columna
   * `residentRequestCount`): tras un desenlace `notificar_residente` queda
   * vetada; `reenviar_notificacion` es la ÚNICA solicitud extra de la llamada
   * (reenvío durante la espera, tras SIN RESPUESTA o insistencia tras un
   * RECHAZO) y nunca tras una aprobación (abriría dos veces).
   */
  private isBlockedAfterOutcome(call: LiveCall, name: string): boolean {
    if (name === NOTIFICAR_RESIDENTE) {
      return call.outcome !== null;
    }
    if (name === PEDIR_HABLAR_CON_RESIDENTE) {
      // Only while the request can still be decided (never after an approval).
      return (
        call.outcome === 'admitted' || call.outcome === 'approved-not-opened'
      );
    }
    if (name !== REENVIAR_NOTIFICACION) {
      return false;
    }
    if (call.resendUsed) {
      return true;
    }
    return (
      call.outcome === 'admitted' || call.outcome === 'approved-not-opened'
    );
  }

  private isToolOffered(call: LiveCall, name: string): boolean {
    if (name.length === 0 || name.length > MAX_TOOL_NAME_LENGTH) {
      return false;
    }
    return this.toolRegistry
      .getAvailableFor(call.ctx)
      .some((tool) => tool.name === name);
  }

  private applyToolEffects(
    call: LiveCall,
    name: string,
    result: LiveVoiceToolResult,
  ): void {
    if (!result.success) {
      return;
    }
    const data = asRecord(result.data);
    if (name === FINALIZAR_LLAMADA && data?.finalizada === true) {
      call.reason ??= 'finalized';
      // Mismo cierre ordenado: espera a que Sofía termine (respaldo
      // OPENAI_LIVE_HANGUP_DELAY_MS), nunca la corta a mitad de frase.
      call.closing.onToolFinalize();
      return;
    }
    if (name === REENVIAR_NOTIFICACION && data?.reenviado === true) {
      // La solicitud extra se usó (sea cual sea el motivo).
      call.resendUsed = true;
      if (call.outcome === 'no-response' || call.outcome === 'denied') {
        // Reenvío tras "sin respuesta" o insistencia tras un rechazo: sale de
        // la fase de cierre y vuelve a la espera (rigen los plazos del residente).
        this.rearmAfterResend(call);
      }
      this.startAwaitingResident(call);
      return;
    }
    if (name === NOTIFICAR_RESIDENTE && data?.notificado === true) {
      this.startAwaitingResident(call);
      return;
    }
    if (name === PEDIR_HABLAR_CON_RESIDENTE && data?.avisado === true) {
      // The "wants to talk" notice used the single extra request of the call
      // (same quota as `reenviar_notificacion`); the resident's wait restarts.
      call.resendUsed = true;
      if (call.outcome === 'no-response') {
        this.rearmAfterResend(call);
      }
      this.startAwaitingResident(call);
    }
  }

  /**
   * Re-notificación válida tras "sin respuesta" o insistencia tras un
   * rechazo: vuelve a la espera. Se cancela la fase de cierre y se permite
   * entregar UN desenlace más (el de la segunda solicitud).
   */
  private rearmAfterResend(call: LiveCall): void {
    call.outcome = null;
    call.outcomeDelivered = false;
    // Vuelve a la espera: fuera de la fase de cierre (rigen los plazos del residente).
    call.closing.onAwaitingAgain();
  }

  private handleSessionClosed(
    call: LiveCall,
    event: Record<string, unknown>,
  ): void {
    // `expired` también llega como cierre terminal, incluso tras pedir el cierre.
    const reason = event.reason;
    if (reason === 'expired') {
      call.endCause ??= 'call_max';
    } else if (reason === 'remote_hangup' || reason === 'connection_lost') {
      call.endCause ??= 'device';
    } else if (reason === 'content') {
      call.endCause ??= 'error';
    }
    this.terminate(call, reason === 'expired' ? 'timeout' : null);
  }

  private handleUpstreamError(
    call: LiveCall,
    event: Record<string, unknown>,
  ): void {
    const code = asRecord(event.error)?.code ?? event.code;
    const safeCode =
      typeof code === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(code)
        ? code
        : 'unknown';
    // `context_injection_incomplete`: la sesión cerró antes de que sonara un
    // append (esperado si el visitante se fue antes).
    this.logger.warn(
      `Sideband ${call.conciergeSessionId}: error de OpenAI (code=${safeCode})`,
    );
  }

  // ---------------------------------------------------------------------
  // Decisión del residente
  // ---------------------------------------------------------------------

  private startAwaitingResident(call: LiveCall): void {
    if (call.outcomeDelivered || call.terminated) {
      return;
    }
    if (call.residentTimer) {
      clearTimeout(call.residentTimer);
    }
    call.residentTimer = this.startTimer(
      () => this.deliverOutcome(call, 'no-response'),
      this.config.values.residentWaitSeconds * 1000,
    );
    if (!call.awaitingResident) {
      call.awaitingResident = true;
      this.emit(call, {
        type: 'awaiting_resident',
        sessionId: call.conciergeSessionId,
        waiting: true,
      });
    }
  }

  /** `LiveCallOwner`: el registro entrega la decisión del residente de esta llamada. */
  handleResidentDecision(call: LiveCall, decision: ResidentDecision): void {
    if (call.terminated || call.handedOff) {
      return;
    }
    if (call.outcomeDelivered) {
      this.deliverLateDecision(call, decision.outcome, decision.access);
      return;
    }
    this.deliverOutcome(call, decision.outcome, false, decision.access);
  }

  /**
   * Decisión del residente que llega DESPUÉS de haberle dicho al visitante
   * "sin respuesta": se entrega UNA sola vez más para que Sofía corrija lo
   * dicho (p. ej. "el residente acaba de aprobar tu ingreso"). Cualquier otra
   * decisión posterior a un desenlace (aprobada/rechazada) se ignora.
   */
  private deliverLateDecision(
    call: LiveCall,
    outcome: ResidentOutcome,
    access?: DoorAccessType,
  ): void {
    if (
      call.outcome !== 'no-response' ||
      call.lateDecisionUsed ||
      call.closeRequested
    ) {
      return;
    }
    call.lateDecisionUsed = true;
    this.deliverOutcome(call, outcome, true, access);
  }

  /**
   * Le dice a la voz el resultado de la espera (decisión del residente o
   * "sin respuesta") con `session.commentary.append`. NO corta la llamada:
   * Sofía queda disponible y es ella quien finaliza (`finalizar_llamada`).
   * Redes de seguridad: cierre por silencio y tope duro post-desenlace. Una
   * sola vez por espera: una decisión tardía no se repite (salvo tras un
   * reenvío válido por "sin respuesta", ver `rearmAfterResend`).
   */
  private deliverOutcome(
    call: LiveCall,
    outcome: ResidentOutcome,
    late = false,
    access?: DoorAccessType,
  ): void {
    if ((call.outcomeDelivered && !late) || call.terminated) {
      return;
    }
    call.outcomeDelivered = true;
    call.outcome = outcome;
    if (call.residentTimer) {
      clearTimeout(call.residentTimer);
      call.residentTimer = null;
    }
    if (call.awaitingResident) {
      call.awaitingResident = false;
      this.emit(call, {
        type: 'awaiting_resident',
        sessionId: call.conciergeSessionId,
        waiting: false,
      });
    }

    // 1) A la voz: `delegation_id: null` = contexto de sesión (un id de
    // delegación Responses da 400 `Unknown client or Decision delegation`).
    this.send(call, {
      type: 'session.commentary.append',
      event_id: randomUUID(),
      delegation_id: null,
      content: buildResidentOutcomeContext(outcome, call.outcomeNonce, {
        late,
        access,
        final: call.resendUsed,
      }),
    });
    // 2) Al modelo de la delegación: los append solo guían a la voz y no
    // cambian el prompt del backend (live-delegation). Se encola un item de
    // conversación SIN `response.create` (no provoca habla); la tool
    // `consultar_estado_solicitud` sigue siendo la fuente de la verdad.
    this.send(call, {
      type: 'response.item.create',
      event_id: randomUUID(),
      item: {
        type: 'message',
        role: 'user',
        content: [
          {
            type: 'input_text',
            text: buildDelegateOutcomeNote(outcome, {
              late,
              access,
              final: call.resendUsed,
            }),
          },
        ],
      },
    });
    this.logger.log(
      `Resultado de la espera inyectado: sesión ${call.conciergeSessionId.slice(0, 8)} resultado=${outcome}${late ? ' (tardío)' : ''} mecanismos=session.commentary.append,response.item.create`,
    );

    // Fase de cierre: despedida, silencio del visitante y tope post-desenlace
    // (LiveCallClosing). Antes de que Sofía termine de decirlo no corre nada.
    call.closing.onOutcomeDelivered(outcome);
  }

  // ---------------------------------------------------------------------
  // Cierre
  // ---------------------------------------------------------------------

  /** Cierre ordenado de la llamada (ver `LiveCallClosing`), cableado a este sideband. */
  private createClosing(getCall: () => LiveCall | null): LiveCallClosing {
    return new LiveCallClosing(closingThresholdsFrom(this.config.values), {
      now: () => Date.now(),
      startTimer: (callback, delayMs) => this.startTimer(callback, delayMs),
      sendFarewellInstruction: () => {
        const call = getCall();
        if (call && !call.terminated && !call.closeRequested) {
          this.send(call, {
            type: 'session.instructions.append',
            event_id: randomUUID(),
            delegation_id: null,
            content: FAREWELL_INSTRUCTION_TEXT,
          });
        }
      },
      revokeFarewellInstruction: () => {
        const call = getCall();
        if (call && !call.terminated && !call.closeRequested) {
          this.send(call, {
            type: 'session.instructions.append',
            event_id: randomUUID(),
            delegation_id: null,
            content: FAREWELL_REVOKE_TEXT,
          });
        }
      },
      emitClosing: (reason, deadlineMs, expectFarewell) => {
        const call = getCall();
        if (call && !call.terminated) {
          this.emit(call, {
            type: 'closing',
            sessionId: call.conciergeSessionId,
            reason,
            deadlineMs,
            expectFarewell,
          });
        }
      },
      emitClosingCancelled: () => {
        const call = getCall();
        if (call && !call.terminated) {
          this.emit(call, {
            type: 'closing_cancelled',
            sessionId: call.conciergeSessionId,
          });
        }
      },
      hangUp: (cause: ClosingCause) => {
        const call = getCall();
        if (!call || call.terminated || call.closeRequested) {
          return;
        }
        call.reason ??= 'finalized';
        call.endCause ??= cause;
        this.requestClose(call);
      },
    });
  }

  /** Señales de habla para el cierre ordenado: solo tiempos; el texto del visitante no sale de `LiveCallClosing`. */
  private feedClosing(
    call: LiveCall,
    type: string,
    event: Record<string, unknown>,
  ): void {
    if (type === 'session.output_transcript.delta') {
      call.closing.onSofiaOutput(event.start_ms, event.end_ms);
      return;
    }
    const delta = event.delta;
    if (typeof delta === 'string') {
      call.closing.onVisitorTranscript(delta, event.start_ms, event.end_ms);
    }
  }

  private requestClose(call: LiveCall): void {
    if (call.closeRequested || call.terminated) {
      return;
    }
    call.closeRequested = true;
    call.closing.dispose();
    this.send(call, { type: 'session.close', event_id: randomUUID() });
    // Si `session.closed` no llega, igual se da por terminada.
    call.closeConfirmationTimer = this.startTimer(
      () => this.terminate(call, null),
      CLOSE_CONFIRMATION_TIMEOUT_MS,
    );
  }

  /**
   * Fin de la llamada (cualquier `session.closed`, caída del socket o
   * vencimiento): limpia el registro, cierra la `ConciergeSession` (idempotente)
   * y avisa al kiosko. Una sola vez.
   */
  private terminate(
    call: LiveCall,
    forcedReason: LiveVoiceCallEndReason | null,
  ): void {
    if (call.terminated) {
      return;
    }
    call.terminated = true;
    const reason = call.reason ?? forcedReason ?? 'closed';
    this.clearTimers(call);
    this.registry.unregister(call);
    this.logCloseSummary(call, reason);
    try {
      call.connection.close();
    } catch (error: unknown) {
      this.logger.debug(
        `Sideband ${call.conciergeSessionId}: error al cerrar el socket: ${errorMessage(error)}`,
      );
    }

    void this.finishSession(call, reason);
  }

  /**
   * Observabilidad del cierre (sin contenido): causa final, si lo completó el
   * cliente, tiempo desde el desenlace y despedidas canceladas. Para ajustar
   * los umbrales con datos reales.
   */
  private logCloseSummary(
    call: LiveCall,
    reason: LiveVoiceCallEndReason,
  ): void {
    const cause =
      call.endCause ??
      (reason === 'timeout'
        ? 'call_max'
        : reason === 'error'
          ? 'error'
          : 'device');
    const outcomeAt = call.closing.outcomeDeliveredAt();
    const sinceOutcome =
      outcomeAt === null
        ? 'n/d'
        : `${((Date.now() - outcomeAt) / 1000).toFixed(1)}s`;
    this.logger.log(
      `Cierre de llamada: sesión ${call.conciergeSessionId.slice(0, 8)} causa=${cause} via=${call.closedByClient ? 'cliente' : 'servidor'} desdeDesenlace=${sinceOutcome} despedidasCanceladas=${call.closing.cancelledCount()}`,
    );
  }

  private async finishSession(
    call: LiveCall,
    reason: LiveVoiceCallEndReason,
  ): Promise<void> {
    if (call.handedOff) {
      // Handed over to a direct call: the session and its request stay open
      // (the direct call owns the end of the session). The client closes its
      // OpenAI peer and keeps the microphone for the direct call.
      this.emit(call, {
        type: 'call_ended',
        sessionId: call.conciergeSessionId,
        reason: 'handoff',
      });
      this.logger.log(
        `Voz Live terminada por traspaso a llamada directa: sesión ${call.conciergeSessionId}`,
      );
      return;
    }
    try {
      await this.conciergeService.endSessionIfActive(
        call.conciergeSessionId,
        call.endStatus ?? finalStatusFor(reason),
      );
    } catch (error: unknown) {
      this.logger.error(
        `No se pudo cerrar la sesión ${call.conciergeSessionId}: ${errorMessage(error)}`,
      );
    } finally {
      this.emit(call, {
        type: 'call_ended',
        sessionId: call.conciergeSessionId,
        reason,
      });
      this.logger.log(
        `Llamada Live terminada: sesión ${call.conciergeSessionId} (${reason})`,
      );
    }
  }

  /**
   * Cierre del módulo: cierra upstream y deja la `ConciergeSession` CANCELLED
   * (idempotente), con tope de espera a la BD.
   */
  async shutdownCall(call: LiveCall): Promise<void> {
    call.terminated = true;
    this.clearTimers(call);
    this.registry.unregister(call);
    let closeSent = false;
    try {
      if (call.connection.isOpen) {
        call.connection.send(
          JSON.stringify({ type: 'session.close', event_id: randomUUID() }),
        );
        closeSent = true;
      }
      call.connection.close();
    } catch (error: unknown) {
      this.logger.debug(
        `Sideband ${call.conciergeSessionId}: error al apagar: ${errorMessage(error)}`,
      );
    }
    // Sin socket abierto no se pudo mandar `session.close`: el fallback abre un
    // sideband efímero para no dejar la sesión upstream viva y facturando
    // (best-effort, nunca lanza).
    const upstreamClose = closeSent
      ? Promise.resolve()
      : this.closer.close(call.liveSessionId);
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        Promise.all([
          this.conciergeService.endSessionIfActive(
            call.conciergeSessionId,
            SessionStatus.CANCELLED,
          ),
          upstreamClose,
        ]),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, SHUTDOWN_DB_TIMEOUT_MS);
        }),
      ]);
    } catch (error: unknown) {
      this.logger.error(
        `No se pudo cerrar la sesión ${call.conciergeSessionId} al apagar: ${errorMessage(error)}`,
      );
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  // ---------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------

  private send(call: LiveCall, message: Record<string, unknown>): void {
    const data = JSON.stringify(message);
    try {
      if (call.connection.isOpen) {
        call.connection.send(data);
        return;
      }
    } catch (error: unknown) {
      this.logger.warn(
        `Sideband ${call.conciergeSessionId}: no se pudo enviar ${String(message.type)}: ${errorMessage(error)}`,
      );
      return;
    }
    if (call.pending.length < MAX_PENDING_MESSAGES) {
      call.pending.push(data);
    }
  }

  private flushPending(call: LiveCall): void {
    for (const data of call.pending.splice(0)) {
      try {
        call.connection.send(data);
      } catch (error: unknown) {
        this.logger.warn(
          `Sideband ${call.conciergeSessionId}: no se pudo vaciar la cola: ${errorMessage(error)}`,
        );
      }
    }
  }

  private emit(call: LiveCall, event: LiveVoiceEvent): void {
    try {
      this.eventRouter.sendVoiceEvent(call.target, event);
    } catch (error: unknown) {
      this.logger.error(
        `No se pudo emitir ${event.type} de la sesión ${call.conciergeSessionId}: ${errorMessage(error)}`,
      );
    }
  }

  private startTimer(callback: () => void, delayMs: number): NodeJS.Timeout {
    const timer = setTimeout(callback, delayMs);
    timer.unref();
    return timer;
  }

  private clearTimers(call: LiveCall): void {
    for (const timer of [
      call.connectTimer,
      call.watchdogTimer,
      call.closeConfirmationTimer,
      call.residentTimer,
      call.stallTimer,
    ]) {
      if (timer) {
        clearTimeout(timer);
      }
    }
    call.connectTimer = null;
    call.watchdogTimer = null;
    call.closeConfirmationTimer = null;
    call.residentTimer = null;
    call.stallTimer = null;
    call.closing.dispose();
  }

  private clearTimer(call: LiveCall, key: 'stallTimer'): void {
    const timer = call[key];
    if (timer) {
      clearTimeout(timer);
      call[key] = null;
    }
  }

  private sidebandUrl(input: AttachLiveCallInput): string {
    const base = this.config.apiBaseUrl.replace(/^http/, 'ws');
    return `${base}/v1/live/sessions/${encodeURIComponent(input.liveSessionId)}/attach`;
  }
}

function finalStatusFor(reason: LiveVoiceCallEndReason): SessionStatus {
  switch (reason) {
    case 'timeout':
      return SessionStatus.TIMEOUT;
    case 'error':
      return SessionStatus.CANCELLED;
    case 'finalized':
    case 'closed':
    case 'handoff':
      return SessionStatus.COMPLETED;
  }
}

/** Error de una tool apto para el modelo y el kiosko: enmascarado y acotado. */
function safeToolError(error: unknown): string {
  const raw = errorMessage(error);
  const message = scrubPiiInText(raw).slice(0, MAX_TOOL_ERROR_LENGTH);
  return message.length > 0 ? message : TOOL_FAILED_MESSAGE;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}
