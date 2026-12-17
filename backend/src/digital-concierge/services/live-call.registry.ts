import {
  ForbiddenException,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { AuthorizedContext } from '../../agent/types/authorized-context.type';
import { errorMessage } from '../../common/utils/error-message.util';
import { HubGateway } from '../../hub/hub.gateway';
import type { LiveVoiceCallEndReason } from '../dto/live-voice.dto';
import type { SessionStatus } from '../entities/concierge-session.entity';
import type { ResidentOutcome } from '../live-voice-outcome';
import {
  ResidentDecisionBus,
  type ResidentDecision,
} from './resident-decision.bus';
import type { SidebandConnection } from './sideband-connection';
import type { LiveCallClosing, LiveCallEndCause } from './live-call-closing';
import type { ConciergeEventTarget } from '../virtual-access/concierge-event-router';
import { VIRTUAL_CALL_MAX_CONCURRENT_PER_HUB } from '../virtual-access/virtual-call-limits';
import { VisitorGateway } from '../virtual-access/visitor.gateway';

/**
 * Key of the "one active call per device" slot: the `hubId` of a fixed kiosk,
 * or `hubId:visitorId` for a visitor's phone (every phone of a condominium
 * shares the `hubId` of its virtual kiosk). A `hubId` cannot contain ':'
 * (`isValidHubId`), so a visitor key never collides with a device key.
 */
export function liveCallDeviceKey(
  hubId: string,
  visitorId?: string | null,
): string {
  return visitorId ? `${hubId}:${visitorId}` : hubId;
}

/** Result of reserving the call slot of a visitor's phone. */
export type VisitorCallReservation = 'ok' | 'device-busy' | 'line-busy';

/** Estado de una llamada Live con sideband activo. */
export interface LiveCall {
  readonly conciergeSessionId: string;
  readonly liveSessionId: string;
  readonly hubId: string;
  /** Visitor session that owns the call; `null` for a fixed kiosk. */
  readonly visitorId: string | null;
  /** Slot key (`liveCallDeviceKey`). */
  readonly deviceKey: string;
  readonly target: ConciergeEventTarget;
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
  /**
   * Cierre ordenado (fases, despedida, silencio del visitante, topes
   * post-desenlace). Dueño de sus propios temporizadores; `dispose()` al terminar.
   */
  readonly closing: LiveCallClosing;
  /** Causa final del cierre (solo para el log de observabilidad). */
  endCause: LiveCallEndCause | null;
  /**
   * A resident took a direct call (`DirectCallService`): Sofía says one phrase
   * and her session with OpenAI is closed WITHOUT ending the
   * `ConciergeSession` (the request stays open for the resident's decision).
   */
  handedOff: boolean;
  /** El cierre lo completó el cliente (`/end` durante un `closing`). */
  closedByClient: boolean;
  connectTimer: NodeJS.Timeout | null;
  watchdogTimer: NodeJS.Timeout | null;
  closeConfirmationTimer: NodeJS.Timeout | null;
  residentTimer: NodeJS.Timeout | null;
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
  /**
   * Hands the call over to a direct visitor-resident call: pauses the
   * resident's wait, makes Sofía say one phrase and then closes the OpenAI
   * session without closing the `ConciergeSession`. Synchronous; `false` if
   * the call can no longer hand over (ending, already handed over).
   */
  handOffToDirectCall(call: LiveCall): boolean;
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
  /** Device key (`liveCallDeviceKey`) -> `conciergeSessionId` de su llamada (o '' mientras se reserva). */
  private readonly callByDevice = new Map<string, string>();
  /**
   * Kioskos revocados mientras solo tenían la reserva vacía (la llamada aún no
   * se enganchaba): `register` falla para ellos y el controller cancela la
   * sesión y cierra upstream.
   */
  private readonly revokedReservations = new Set<string>();
  /**
   * Devices whose visitor is on a direct call with a resident (device key ->
   * `conciergeSessionId`): Sofía's call is gone, but the device must not start
   * another voice call until the direct call ends.
   */
  private readonly directCallHolds = new Map<string, string>();
  private unsubscribeDecisions: (() => void) | null = null;
  private unsubscribeRevocations: (() => void) | null = null;

  constructor(
    private readonly decisionBus: ResidentDecisionBus,
    private readonly hubGateway: HubGateway,
    private readonly visitorGateway: VisitorGateway,
  ) {}

  onModuleInit(): void {
    this.unsubscribeDecisions = this.decisionBus.subscribe((decision) =>
      this.dispatchDecision(decision),
    );
    // Rotar secret, desactivar o mover de condominio un kiosko corta su llamada.
    const unsubscribeHub = this.hubGateway.onHubRevoked((hubId) =>
      this.endForDevice(hubId),
    );
    // Rotating or disabling the printed poster cuts every visitor call of that hub.
    const unsubscribeVisitor = this.visitorGateway.onHubRevoked((hubId) =>
      this.endForDevice(hubId),
    );
    this.unsubscribeRevocations = () => {
      unsubscribeHub();
      unsubscribeVisitor();
    };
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

  /**
   * Reserva el cupo del kiosko (una llamada activa por dispositivo). Síncrono.
   * `deviceKey` es el `hubId` de un kiosko fijo (ver `liveCallDeviceKey`).
   */
  reserveDevice(deviceKey: string): boolean {
    if (
      this.callByDevice.has(deviceKey) ||
      this.directCallHolds.has(deviceKey)
    ) {
      return false;
    }
    this.callByDevice.set(deviceKey, '');
    return true;
  }

  /**
   * Reserves the slot of a visitor's phone. Synchronous (no races between two
   * requests): one call per phone (`hubId:visitorId`) and at most
   * `VIRTUAL_CALL_MAX_CONCURRENT_PER_HUB` visitor calls per condominium,
   * counting reservations still being created. The slot is released by the
   * same paths of a fixed kiosk (`releaseDevice`, `clearDevice`, `unregister`),
   * so the concurrency count cannot leak on its own.
   */
  reserveVisitor(hubId: string, visitorId: string): VisitorCallReservation {
    const deviceKey = liveCallDeviceKey(hubId, visitorId);
    if (
      this.callByDevice.has(deviceKey) ||
      this.directCallHolds.has(deviceKey)
    ) {
      return 'device-busy';
    }
    if (this.visitorCallCount(hubId) >= VIRTUAL_CALL_MAX_CONCURRENT_PER_HUB) {
      return 'line-busy';
    }
    this.callByDevice.set(deviceKey, '');
    return 'ok';
  }

  /** Visitor calls (active or being created) of a virtual hub. */
  visitorCallCount(hubId: string): number {
    const prefix = `${hubId}:`;
    let count = 0;
    for (const key of this.callByDevice.keys()) {
      if (key.startsWith(prefix)) {
        count += 1;
      }
    }
    return count;
  }

  /** Libera el cupo si la llamada no llegó a engancharse. */
  releaseDevice(deviceKey: string): void {
    if (this.callByDevice.get(deviceKey) === '') {
      this.callByDevice.delete(deviceKey);
      this.revokedReservations.delete(deviceKey);
    }
  }

  /** Quita una reserva o llamada del kiosko sin importar su estado. */
  clearDevice(deviceKey: string): void {
    this.callByDevice.delete(deviceKey);
    this.revokedReservations.delete(deviceKey);
  }

  /**
   * Falla si el kiosko fue revocado mientras solo tenía la reserva. Libera el
   * cupo: el caller (`attach`) no engancha la llamada y el controller cierra
   * upstream y cancela la sesión.
   */
  assertNotRevoked(deviceKey: string): void {
    if (this.revokedReservations.has(deviceKey)) {
      this.clearDevice(deviceKey);
      throw new ForbiddenException(
        'El kiosko fue revocado mientras se creaba la llamada de voz',
      );
    }
  }

  register(call: LiveCall): void {
    this.assertNotRevoked(call.deviceKey);
    this.calls.set(call.conciergeSessionId, call);
    this.callByDevice.set(call.deviceKey, call.conciergeSessionId);
  }

  /** Saca la llamada del registro (y libera el cupo si seguía siendo suyo). */
  unregister(call: LiveCall): void {
    this.calls.delete(call.conciergeSessionId);
    if (this.callByDevice.get(call.deviceKey) === call.conciergeSessionId) {
      this.callByDevice.delete(call.deviceKey);
    }
  }

  /** Keeps the device busy while its visitor talks with a resident. */
  holdForDirectCall(deviceKey: string, conciergeSessionId: string): void {
    this.directCallHolds.set(deviceKey, conciergeSessionId);
  }

  /** Releases the hold of THAT direct call (a newer hold of the device stays). */
  releaseDirectCallHold(deviceKey: string, conciergeSessionId: string): void {
    if (this.directCallHolds.get(deviceKey) === conciergeSessionId) {
      this.directCallHolds.delete(deviceKey);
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

  /** Slots taken, reservations included (diagnostics and leak tests). */
  get reservedSlots(): number {
    return this.callByDevice.size;
  }

  /**
   * Revocación del kiosko: corta la llamada activa. Si solo hay la reserva
   * vacía (la llamada aún se está creando), la marca revocada para que
   * `register`/`attach` falle y no quede una llamada viva de un kiosko revocado.
   */
  endForDevice(hubId: string): void {
    // The slot of the device itself plus every visitor slot of that hub
    // (`hubId:visitorId`): revoking a virtual kiosk ends all its calls.
    const prefix = `${hubId}:`;
    for (const [deviceKey, sessionId] of [...this.callByDevice]) {
      if (deviceKey !== hubId && !deviceKey.startsWith(prefix)) {
        continue;
      }
      if (sessionId === '') {
        this.revokedReservations.add(deviceKey);
        continue;
      }
      const call = this.calls.get(sessionId);
      if (call) {
        this.safely(call, () => call.owner.handleDeviceRevoked(call));
      }
    }
  }

  private dispatchDecision(decision: ResidentDecision): void {
    const call = this.calls.get(decision.sessionId);
    // Handed over to a direct call: Sofía is leaving and the decision belongs
    // to the direct call (`DirectCallService` listens to the same bus).
    if (!call || call.terminated || call.handedOff) {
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
