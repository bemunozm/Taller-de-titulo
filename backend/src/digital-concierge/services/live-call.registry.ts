import {
  ForbiddenException,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { AuthorizedContext } from '../../agent/types/authorized-context.type';
import { errorMessage } from '../../common/utils/error-message.util';
import { HubGateway, type HubRoutingTarget } from '../../hub/hub.gateway';
import type { LiveVoiceCallEndReason } from '../dto/live-voice.dto';
import type { SessionStatus } from '../entities/concierge-session.entity';
import type { ResidentOutcome } from '../live-voice-outcome';
import {
  ResidentDecisionBus,
  type ResidentDecision,
} from './resident-decision.bus';
import type { SidebandConnection } from './sideband-connection';

/** Estado de una llamada Live con sideband activo. */
export interface LiveCall {
  readonly conciergeSessionId: string;
  readonly liveSessionId: string;
  readonly hubId: string;
  readonly target: HubRoutingTarget;
  readonly ctx: AuthorizedContext;
  readonly connection: SidebandConnection;
  /** Instancia de `LiveSidebandService` que creó la llamada y la gobierna. */
  readonly owner: LiveCallOwner;
  readonly pending: string[];
  readonly seenEventIds: Set<string>;
  readonly handledCallIds: Set<string>;
  toolChain: Promise<void>;
  reason: LiveVoiceCallEndReason | null;
  closeRequested: boolean;
  terminated: boolean;
  awaitingResident: boolean;
  outcomeDelivered: boolean;
  /** Último desenlace entregado a la voz (`null` mientras no hay o se re-espera). */
  outcome: ResidentOutcome | null;
  /** Ya se re-notificó al residente tras un "sin respuesta" (una sola vez). */
  resendUsed: boolean;
  /** Ya se entregó una decisión tardía tras un "sin respuesta" (una sola vez). */
  lateDecisionUsed: boolean;
  /** Ya se envió la orden de saludar primero (una sola vez por llamada). */
  greetingNudged: boolean;
  /** Reloj (ms) al recibir `session.started`; base del log de latencia de la primera voz. */
  startedAtWall: number | null;
  /** Ya se registró la primera voz de la llamada (una sola vez). */
  firstVoiceLogged: boolean;
  /** `end_ms` del último fragmento de habla del visitante con texto. */
  lastVisitorEndMs: number | null;
  /** `offset_ms` de la última `session.delegation.created`. */
  lastDelegationOffsetMs: number | null;
  /** Hay una delegación sin `response.completed` visto. */
  delegationInFlight: boolean;
  /** Reloj (ms) de la última actividad de delegación/backend. */
  lastBackendActivityAt: number;
  /** Tools en ejecución o en cola. */
  toolsPending: number;
  /** Empujones por delegación estancada ya enviados en la llamada. */
  stallPushes: number;
  /** Marca secreta que autentica el comentario del sistema (ver prompt de voz). */
  readonly outcomeNonce: string;
  /** Estado final pedido por el kiosko (`/end` con `reason`); pisa el derivado de `reason`. */
  endStatus: SessionStatus | null;
  peerSeen: boolean;
  connectTimer: NodeJS.Timeout | null;
  watchdogTimer: NodeJS.Timeout | null;
  hangupTimer: NodeJS.Timeout | null;
  closeConfirmationTimer: NodeJS.Timeout | null;
  residentTimer: NodeJS.Timeout | null;
  /** Post-desenlace: cierre por silencio de todos. */
  idleTimer: NodeJS.Timeout | null;
  /** Post-desenlace: tope duro desde la entrega del desenlace. */
  outcomeMaxTimer: NodeJS.Timeout | null;
  /** Red de seguridad: el visitante habló y no hubo delegación. */
  stallTimer: NodeJS.Timeout | null;
}

/**
 * Quien gobierna una llamada (la instancia de `LiveSidebandService` que la
 * creó: tiene el contexto de request, la config y las tools de esa llamada).
 * El registro despacha los eventos externos a esta interfaz.
 */
export interface LiveCallOwner {
  handleResidentDecision(call: LiveCall, decision: ResidentDecision): void;
  handleDeviceRevoked(call: LiveCall): void;
  shutdownCall(call: LiveCall): Promise<void>;
}

/**
 * Registro de llamadas Live activas del proceso.
 *
 * DEBE ser un provider SINGLETON y sin dependencias request-scoped. El
 * catálogo de tools (`ToolRegistryService`) depende de servicios
 * request-scoped, así que `LiveSidebandService` y `DigitalConciergeService`
 * se instancian POR REQUEST; Nest no ejecuta `onModuleInit`/`onModuleDestroy`
 * en providers request-scoped y cada instancia tendría sus propios `Map`.
 * Aquí viven el estado compartido (llamadas, cupo por kiosko) y las
 * suscripciones a las decisiones del residente y a las revocaciones de hub.
 *
 * LÍMITE: memoria de ESTE proceso (una sola instancia del backend).
 */
@Injectable()
export class LiveCallRegistry implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LiveCallRegistry.name);
  private readonly calls = new Map<string, LiveCall>();
  /** `hubId` -> `conciergeSessionId` de su llamada (o '' mientras se reserva). */
  private readonly callByDevice = new Map<string, string>();
  /**
   * Kioskos revocados mientras solo tenían la reserva vacía (la llamada aún no
   * se enganchaba): `register` falla para ellos y el controller cancela la
   * sesión y cierra upstream.
   */
  private readonly revokedReservations = new Set<string>();
  private unsubscribeDecisions: (() => void) | null = null;
  private unsubscribeRevocations: (() => void) | null = null;

  constructor(
    private readonly decisionBus: ResidentDecisionBus,
    private readonly hubGateway: HubGateway,
  ) {}

  onModuleInit(): void {
    this.unsubscribeDecisions = this.decisionBus.subscribe((decision) =>
      this.dispatchDecision(decision),
    );
    // Rotar secret, desactivar o mover de condominio un kiosko corta su llamada.
    this.unsubscribeRevocations = this.hubGateway.onHubRevoked((hubId) =>
      this.endForDevice(hubId),
    );
  }

  async onModuleDestroy(): Promise<void> {
    this.unsubscribeDecisions?.();
    this.unsubscribeDecisions = null;
    this.unsubscribeRevocations?.();
    this.unsubscribeRevocations = null;
    await Promise.all(
      [...this.calls.values()].map(async (call) => {
        try {
          await call.owner.shutdownCall(call);
        } catch (error: unknown) {
          this.logger.error(
            `No se pudo apagar la llamada ${call.conciergeSessionId}: ${errorMessage(error)}`,
          );
        }
      }),
    );
  }

  /** Reserva el cupo del kiosko (una llamada activa por dispositivo). Síncrono. */
  reserveDevice(hubId: string): boolean {
    if (this.callByDevice.has(hubId)) {
      return false;
    }
    this.callByDevice.set(hubId, '');
    return true;
  }

  /** Libera el cupo si la llamada no llegó a engancharse. */
  releaseDevice(hubId: string): void {
    if (this.callByDevice.get(hubId) === '') {
      this.callByDevice.delete(hubId);
      this.revokedReservations.delete(hubId);
    }
  }

  /** Quita una reserva o llamada del kiosko sin importar su estado. */
  clearDevice(hubId: string): void {
    this.callByDevice.delete(hubId);
    this.revokedReservations.delete(hubId);
  }

  /**
   * Falla si el kiosko fue revocado mientras solo tenía la reserva. Libera el
   * cupo: el caller (`attach`) no engancha la llamada y el controller cierra
   * upstream y cancela la sesión.
   */
  assertNotRevoked(hubId: string): void {
    if (this.revokedReservations.has(hubId)) {
      this.clearDevice(hubId);
      throw new ForbiddenException(
        'El kiosko fue revocado mientras se creaba la llamada de voz',
      );
    }
  }

  register(call: LiveCall): void {
    this.assertNotRevoked(call.hubId);
    this.calls.set(call.conciergeSessionId, call);
    this.callByDevice.set(call.hubId, call.conciergeSessionId);
  }

  /** Saca la llamada del registro (y libera el cupo si seguía siendo suyo). */
  unregister(call: LiveCall): void {
    this.calls.delete(call.conciergeSessionId);
    if (this.callByDevice.get(call.hubId) === call.conciergeSessionId) {
      this.callByDevice.delete(call.hubId);
    }
  }

  get(conciergeSessionId: string): LiveCall | undefined {
    return this.calls.get(conciergeSessionId);
  }

  has(conciergeSessionId: string): boolean {
    return this.calls.has(conciergeSessionId);
  }

  get size(): number {
    return this.calls.size;
  }

  /**
   * Revocación del kiosko: corta la llamada activa. Si solo hay la reserva
   * vacía (la llamada aún se está creando), la marca revocada para que
   * `register`/`attach` falle y no quede una llamada viva de un kiosko revocado.
   */
  endForDevice(hubId: string): void {
    const sessionId = this.callByDevice.get(hubId);
    if (sessionId === '') {
      this.revokedReservations.add(hubId);
      return;
    }
    const call = sessionId ? this.calls.get(sessionId) : undefined;
    if (!call) {
      return;
    }
    this.safely(call, () => call.owner.handleDeviceRevoked(call));
  }

  private dispatchDecision(decision: ResidentDecision): void {
    const call = this.calls.get(decision.sessionId);
    if (!call || call.terminated) {
      return;
    }
    this.safely(call, () => call.owner.handleResidentDecision(call, decision));
  }

  private safely(call: LiveCall, action: () => void): void {
    try {
      action();
    } catch (error: unknown) {
      this.logger.error(
        `Sesión ${call.conciergeSessionId.slice(0, 8)}: falló el manejo de un evento externo: ${errorMessage(error)}`,
      );
    }
  }
}
