import {
  WebSocketGateway,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  WebSocketServer,
} from '@nestjs/websockets';
import { DefaultEventsMap, Namespace, Socket } from 'socket.io';
import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Hub, HubType } from './entities/hub.entity';
import { HubAuthFailureLimiter } from './hub-auth-failure-limiter';
import { HubCredentialCache } from './hub-credential-cache';
import {
  acceptsDoorAccess,
  type DoorAccessType,
  type HubAccessType,
  isDoorAccessType,
  readHubAccessType,
} from './hub-access-type';
import { isValidHubId, verifyHubCredentials } from './hub-credentials';
import { HubEventAuditor } from './hub-event-auditor';
import {
  type HubLinkRecovery,
  type HubTelemetry,
  parseHubTelemetry,
  parseLinkRecovery,
} from './hub-telemetry';
import {
  LIVE_VOICE_EVENT,
  type LiveVoiceEvent,
} from '../digital-concierge/dto/live-voice.dto';

/** Evento que acciona el relé del portón o la puerta (solo hubs físicos). */
export const DOOR_OPEN_EVENT = 'hub:door_open';

/** Evento que ordena a un hub actualizar su firmware por OTA. */
export const HUB_OTA_EVENT = 'hub:ota';

/** Evento que ajusta la configuración remota de un módulo (hoy, `pulseMs`). */
export const HUB_CONFIG_EVENT = 'hub:config';

/** Evento que ordena un reinicio remoto (el firmware lo acepta con uptime >= 10 min, sin OTA ni rollback pendiente). */
export const HUB_REBOOT_EVENT = 'hub:reboot';

/** Tamaño de slot OTA del firmware actual; uno menor es la tabla de particiones antigua. */
export const OTA_SLOT_SIZE_MIN = 0x1e0000;

/**
 * Orden de actualización OTA que recibe un hub (`hub:ota`). `signature` es la
 * firma ECDSA P-256 (DER, base64) del manifiesto
 * `vigilia-gate-ota-v1\n<version>\n<sha256>`; viaja SOLO por acá, no por la
 * descarga del binario.
 */
export interface HubOtaPayload {
  version: string;
  file: string;
  sha256: string;
  size: number;
  signature: string;
}

/** Ajuste remoto de un módulo (`hub:config`). */
export interface HubConfigPayload {
  /** Duración del pulso del relé, en milisegundos. */
  pulseMs: number;
}

/** Ventana en la que se cuentan los desplazamientos de un mismo `hubId`. */
export const HUB_DISPLACEMENT_WINDOW_MS = 10 * 60_000;

/** Desplazamientos dentro de la ventana a partir de los cuales se avisa. */
export const HUB_DISPLACEMENT_WARN_THRESHOLD = 3;

/**
 * Eventos que un módulo de acceso (ESP32 vehicular|pedestrian) puede emitir.
 * Cualquier otro (p. ej. `hub:keypad`, del citófono) se rechaza: su credencial
 * puede extraerse del equipo sellado.
 */
const ACCESS_MODULE_EVENTS: ReadonlySet<string> = new Set([
  'hub:heartbeat',
  'hub:stateChanged',
  'hub:error',
]);

/** Eventos que un hub puede inundar (se acotan por hub y ventana). */
const RATE_LIMITED_EVENTS: ReadonlySet<string> = new Set([
  'hub:stateChanged',
  'hub:error',
]);

/** Una fila de auditoría `HubLinkRecovered` por hub como máximo cada esta ventana. */
export const HUB_LINK_RECOVERED_AUDIT_INTERVAL_MS = 5 * 60_000;

/** Máximo de `hub:error` +`hub:stateChanged` por hub y ventana; el resto se descarta. */
export const HUB_EVENT_RATE_LIMIT = 30;
export const HUB_EVENT_RATE_WINDOW_MS = 60_000;

/**
 * Motivos con los que el firmware rechaza una orden (`hub:error.reason`):
 * son rechazos esperables de frescura/estado, no fallos del módulo.
 */
const DOOR_OPEN_REJECTION_REASONS: ReadonlySet<string> = new Set([
  'stale_command',
  'duplicate_command',
  'missing_freshness',
  'clock_unsynced',
  'busy_ota',
  'type_mismatch',
  'rollback_pending',
  'config_rate_limited',
  'config_invalid',
  'signature_missing',
  'signature_invalid',
  'ota_rate_limited',
  'crypto_selftest_failed',
  'confirm_failed',
  'floor_write_failed',
  'below_version_floor',
  'reboot_rejected',
]);

/**
 * Razones que implican que el módulo no podrá actualizarse o confirmar una
 * versión: se destacan en el log.
 */
const CRITICAL_REJECTION_REASONS: ReadonlySet<string> = new Set([
  'crypto_selftest_failed',
  'confirm_failed',
]);

/** Razones con las que el firmware NO pulsa por una orden `hub:door_open`. */
const DOOR_OPEN_ORDER_REJECTIONS: ReadonlySet<string> = new Set([
  'stale_command',
  'duplicate_command',
  'missing_freshness',
  'clock_unsynced',
  'busy_ota',
  'type_mismatch',
]);

/** Cuánto se recuerda una orden emitida y cuántas como máximo (memoria acotada). */
const PENDING_COMMAND_TTL_MS = 2 * 60_000;
const PENDING_COMMAND_MAX = 300;

interface PendingDoorCommand {
  hubId: string;
  organizationId: string | null;
  accessType: DoorAccessType;
  emittedAt: number;
}

/** Confirmación del módulo (`relay_pulsed`) de una orden de apertura del backend. */
export interface DoorOpenConfirmation {
  commandId: string;
  hubId: string;
  organizationId: string | null;
  accessType: DoorAccessType;
  /** Instante en que el backend recibió la confirmación (epoch ms). */
  confirmedAt: number;
}

/** Prefijo del evento con la respuesta del residente (`visitor:response:<sessionId>`). */
export const VISITOR_RESPONSE_EVENT_PREFIX = 'visitor:response:';

/**
 * Identidad del dispositivo resuelta en el handshake (Fase 4 · P4, D6/D7).
 * Es la ÚNICA fuente de verdad de los handlers `hub:*`: nunca se usa el
 * `hubId` que venga en el body de un mensaje.
 */
export interface HubSocketIdentity {
  hubId: string;
  type: HubType;
  organizationId: string | null;
  /**
   * Acceso que acciona el hub (ESP32 portón/puerta, o `all` para el modo
   * legacy explícito); `undefined` = NO recibe órdenes de apertura.
   */
  accessType?: HubAccessType;
}

/** `socket.data` de un socket del namespace `/hub`. */
export interface HubSocketData {
  hub?: HubSocketIdentity;
  /** Contador de revocaciones del hub al autenticarse (ver `disconnectHub`). */
  authRevocation?: number;
}

export type HubSocket = Socket<
  DefaultEventsMap,
  DefaultEventsMap,
  DefaultEventsMap,
  HubSocketData
>;

export type HubNamespace = Namespace<
  DefaultEventsMap,
  DefaultEventsMap,
  DefaultEventsMap,
  HubSocketData
>;

/**
 * Error del middleware de `/hub` ante cualquier credencial rechazada
 * (Fase 4 · P4): genérico, no revela si el `hubId` existe.
 */
export const HUB_WS_UNAUTHORIZED_ERROR = 'unauthorized';

interface ConnectedHubInfo {
  socket: HubSocket;
  lastSeen: Date;
  /** Fase 1, Bloque A1.1 (H2): dirige eventos solo al condominio correcto. */
  organizationId: string | null;
  /** Fase 4 · P4 (D7): `hub:door_open` solo va a `physical-hub`. */
  type: HubType;
  /** Filtra `hub:door_open` (fail-closed): sin `accessType` no recibe aperturas. */
  accessType?: HubAccessType;
  /** Última telemetría de heartbeat (solo en memoria). */
  telemetry?: HubTelemetry;
  /** Ya se avisó de un `accessType` reportado distinto del registrado (una vez por conexión). */
  accessMismatchWarned?: boolean;
  /** Ya se avisó de un slot OTA pequeño (una vez por conexión). */
  smallSlotWarned?: boolean;
  /** Ya se avisó de un almacenamiento de credenciales no sano (una vez por conexión). */
  cfgStorageWarned?: boolean;
  /** Ya se avisó de credenciales con una sola copia o cargadas de la zona legacy (una vez por conexión). */
  cfgCopiesWarned?: boolean;
  /** Ya se avisó de reinicios de radio que no volvieron a STA (una vez por conexión). */
  radioResetFailedWarned?: boolean;
  /** Ventana del límite de `hub:error`/`hub:stateChanged`. */
  eventWindow?: { startedAt: number; count: number; warned: boolean };
}

/** Orden de apertura que pide un llamador a `sendDoorOpen`. */
export interface DoorOpenCommand {
  type: DoorAccessType;
  visitId?: string | null;
  plate?: string;
  /**
   * Identificador de la orden. Si el llamador lo genera (para dejarlo en la
   * auditoría), se respeta; si no, `sendDoorOpen` genera uno.
   */
  commandId?: string;
}

/**
 * Lo que recibe el hub físico (`hub:door_open`): la orden más los datos de
 * frescura que el firmware exige (`commandId` único, `issuedAt` en epoch ms)
 * para rechazar órdenes viejas o repetidas.
 */
export interface DoorOpenPayload extends DoorOpenCommand {
  commandId: string;
  /** Instante de emisión, epoch en milisegundos. */
  issuedAt: number;
}

/** Texto de origen externo apto para un log: sin caracteres de control y acotado. */
function logSafe(value: string | undefined, max = 120): string {
  if (value === undefined) {
    return 'n/a';
  }
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max);
}

/** Hub y condominio a los que se dirige un evento (p. ej. una `ConciergeSession`). */
export interface HubRoutingTarget {
  hubId: string | null;
  organizationId: string | null;
}

/** Sesión del citófono dueña de un `visitor:response:<sessionId>`. */
export interface VisitorResponseTarget extends HubRoutingTarget {
  sessionId: string;
}

/**
 * Payload de `visitor:response:<sessionId>` (Fase 4 · P4). Todo emisor manda
 * `approved` y `entryRegistered`: el hub y el kiosko solo dicen "pase" si
 * ambos son `true` (fail-closed).
 */
export interface VisitorResponsePayload {
  sessionId: string;
  approved: boolean;
  entryRegistered: boolean;
  timestamp: Date;
  visitId?: string | null;
  residentResponse?: 'approved' | 'denied' | 'pending' | null;
  /**
   * Solo con una visita aprobada del conserje: qué acceso abre la solicitud
   * (`vehicular` = portón, `pedestrian` = puerta peatonal), para que la
   * pantalla nombre lo correcto. Con `entryRegistered: false` es el acceso que
   * NO se abrió solo.
   */
  access?: DoorAccessType;
  message?: string;
  pendingActionId?: string;
  toolName?: string;
  outcome?: 'approved' | 'rejected';
}

/** Campo de un objeto de origen externo (handshake o body de un mensaje). */
function readField(source: unknown, key: string): unknown {
  if (typeof source !== 'object' || source === null) {
    return undefined;
  }
  return (source as Record<string, unknown>)[key];
}

function readStringField(source: unknown, key: string): string | undefined {
  const value = readField(source, key);
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function readNumberField(source: unknown, key: string): number | undefined {
  const value = readField(source, key);
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

// Fase 4 · P6.R (D13): sin `cors` propio. CORS y el chequeo de `Origin` del
// handshake los fija `VigiliaIoAdapter` (main.ts) para todos los namespaces;
// vigilia-hub (Node) conecta sin `Origin` y el kiosko web desde el frontend.
@WebSocketGateway({
  namespace: '/hub', // Hubs físicos y kioskos web (Fase 4 · P4, D7)
})
export class HubGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  /** Con `namespace`, Nest inyecta el `Namespace` `/hub` (no el `Server`). */
  @WebSocketServer()
  server: HubNamespace;

  private readonly logger = new Logger(HubGateway.name);
  private readonly connectedHubs = new Map<string, ConnectedHubInfo>();
  /**
   * Cuándo se cayó cada hub por última vez desde que arrancó este proceso
   * (solo en memoria, igual que `connectedHubs`: se pierde al reiniciar).
   */
  private readonly lastDroppedAt = new Map<string, Date>();
  /**
   * Contador de revocaciones por hub (`disconnectHub`). Un handshake que
   * empezó antes de rotar el secret o desactivar el hub, y termina después,
   * no se acepta ni se registra (ver `authenticateHandshake` y
   * `handleConnection`).
   */
  private readonly revocations = new Map<string, number>();
  /** Instantes de los últimos desplazamientos (last-wins) por `hubId`. */
  private readonly displacements = new Map<string, number[]>();
  /** Última vez que un desplazamiento repetido se escribió en `audit_logs`, por `hubId`. */
  private readonly displacementAudited = new Map<string, number>();
  /** Última vez que un `link_recovered` se escribió en `audit_logs`, por `hubId`. */
  private readonly linkRecoveredAudited = new Map<string, number>();
  /**
   * Órdenes `hub:door_open` emitidas y aún sin confirmar ni rechazar, por
   * `<hubId>:<commandId>` (solo el MISMO hub puede cerrarlas). Acotado y con
   * expiración: "entregado" significa solo "emitido".
   */
  private readonly pendingCommands = new Map<string, PendingDoorCommand>();
  /** Suscriptores de revocación (p. ej. el sideband de voz Live del kiosko). */
  private readonly revocationListeners = new Set<(hubId: string) => void>();
  /** Suscriptores de la confirmación de aperturas (`relay_pulsed`). */
  private readonly confirmationListeners = new Set<
    (confirmation: DoorOpenConfirmation) => void
  >();

  constructor(
    @InjectRepository(Hub)
    private readonly hubRepository: Repository<Hub>,
    private readonly failureLimiter: HubAuthFailureLimiter,
    private readonly credentialCache: HubCredentialCache,
    private readonly eventAuditor: HubEventAuditor,
  ) {}

  /**
   * Fase 4 · P4: la autenticación corre en un middleware del namespace, ANTES
   * del CONNECT. Antes se hacía en `handleConnection`, cuando socket.io ya
   * había confirmado la conexión: un cliente con la credencial revocada veía
   * `connect` y después `disconnect`, y reintentaba en bucle. Con el
   * middleware recibe `connect_error` (mensaje genérico) y no se conecta.
   */
  afterInit(server: HubNamespace): void {
    server.use((socket, next) => {
      void this.authenticateHandshake(socket).then(
        (accepted) => {
          next(accepted ? undefined : new Error(HUB_WS_UNAUTHORIZED_ERROR));
        },
        (error: unknown) => {
          this.logger.error(
            `Error autenticando el handshake del socket ${socket.id}: ${error instanceof Error ? error.message : String(error)}`,
          );
          next(new Error(HUB_WS_UNAUTHORIZED_ERROR));
        },
      );
    });
  }

  /**
   * Handshake del hub (middleware). Fase 1, Bloque A1.1 (H1): valida
   * `hubSecret` contra el `secretHash` PROPIO del hub activo
   * (`verifyHubCredentials`, mismo costo de bcrypt para cualquier rechazo).
   * Si el hub se revocó (secret rotado o desactivado) mientras se verificaba,
   * se rechaza. Deja la identidad (`hubId`, `type`, `organizationId`) en
   * `socket.data.hub`.
   *
   * @returns `true` si la credencial es válida.
   */
  private async authenticateHandshake(socket: HubSocket): Promise<boolean> {
    const auth: unknown = socket.handshake.auth;
    const hubId = readStringField(auth, 'hubId');
    const hubSecret = readStringField(auth, 'hubSecret');

    if (!hubId || !hubSecret) {
      this.logger.warn(`Hub sin credenciales intentó conectarse: ${socket.id}`);
      return false;
    }

    // Fase 4 · P4.B (cyber B7): formato de `hubId` antes de la BD o bcrypt;
    // el valor no se escribe en el log.
    if (!isValidHubId(hubId)) {
      this.logger.warn(
        `Hub con hubId de formato inválido intentó conectarse: ${socket.id}`,
      );
      return false;
    }

    const revocationAtStart = this.revocationCount(hubId);

    // Fase 4 · P4.B (cyber N1): una credencial ya verificada entra sin bcrypt
    // y sin tocar el limitador (el hub legítimo reconecta aunque su IP esté
    // bloqueada o haya una ráfaga). `disconnectHub` invalida el caché.
    const cached = this.credentialCache.lookup(hubId, hubSecret);
    if (cached) {
      socket.data.hub = cached;
      socket.data.authRevocation = revocationAtStart;
      return true;
    }
    const cacheGeneration = this.credentialCache.generation(hubId);

    // Fase 4 · P4.B (D9, cyber M1/M2): mismo limitador que `HubAuthGuard`; el
    // intento se reserva ANTES del bcrypt. El cliente recibe el mismo
    // `unauthorized` genérico (no se le revela que está limitado).
    const clientIp = this.failureLimiter.clientIpFromHandshake(
      socket.handshake,
    );
    const reservation = this.failureLimiter.tryBegin(clientIp, hubId);
    if (!reservation.ok) {
      return false;
    }
    const { attempt } = reservation;

    let result: Awaited<ReturnType<typeof verifyHubCredentials>>;
    try {
      result = await verifyHubCredentials(this.hubRepository, hubId, hubSecret);
    } catch (error) {
      // Sin veredicto (p. ej. BD caída): no cuenta como fallo del cliente.
      attempt.abort();
      throw error;
    }
    if (!result.ok) {
      attempt.fail();
      this.logger.warn(
        `Hub no autorizado intentó conectarse: ${socket.id} (hubId=${hubId}, motivo=${result.reason})`,
      );
      return false;
    }

    if (this.revocationCount(hubId) !== revocationAtStart) {
      // La credencial era válida al verificarla: no es un fallo, pero
      // tampoco se recuerda el dispositivo.
      attempt.abort();
      this.logger.warn(
        `Hub ${hubId} revocado durante el handshake (socket ${socket.id}): se rechaza la conexión`,
      );
      return false;
    }
    attempt.succeed();

    const { hub } = result;
    const identity: HubSocketIdentity = {
      hubId: hub.hubId,
      type: hub.type,
      organizationId: hub.organizationId,
      accessType: readHubAccessType(hub.config),
    };
    this.credentialCache.store(identity, hubSecret, cacheGeneration);
    socket.data.hub = identity;
    socket.data.authRevocation = revocationAtStart;
    return true;
  }

  /**
   * Registro del socket ya autenticado por el middleware (Fase 4 · P4):
   *  - lee la identidad de `client.data.hub` (los handlers `hub:*` también);
   *  - una reconexión con el mismo `hubId` desconecta el socket anterior
   *    (last-wins), en vez de dejarlo vivo y fuera del mapa;
   *  - si el hub se revocó entre el middleware y este punto, no se registra.
   */
  handleConnection(client: HubSocket): void {
    const identity = client.data.hub;
    if (!identity) {
      // El middleware rechaza antes del CONNECT: llegar acá sería un bug.
      this.logger.warn(`Socket sin identidad de hub en /hub: ${client.id}`);
      client.disconnect(true);
      return;
    }

    // Defensa en profundidad: el kiosco virtual no es un dispositivo y el
    // middleware ya lo rechaza (`verifyHubCredentials`); si aun así llegara
    // acá, no se registra ni puede recibir órdenes.
    if (identity.type === HubType.VIRTUAL_KIOSK) {
      this.logger.warn(
        `Socket ${client.id} con identidad de kiosco virtual en /hub: se desconecta`,
      );
      client.disconnect(true);
      return;
    }

    if (this.revocationCount(identity.hubId) !== client.data.authRevocation) {
      this.logger.warn(
        `Hub ${identity.hubId} revocado antes de registrar el socket ${client.id}: se desconecta`,
      );
      client.disconnect(true);
      return;
    }

    if (client.disconnected) {
      // El cliente se fue entre el middleware y el registro.
      return;
    }

    const previous = this.connectedHubs.get(identity.hubId);
    // Reconectó: ya no está caído (la fecha de caída solo vale mientras lo está).
    this.lastDroppedAt.delete(identity.hubId);
    this.connectedHubs.set(identity.hubId, {
      socket: client,
      lastSeen: new Date(),
      organizationId: identity.organizationId,
      type: identity.type,
      accessType: identity.accessType,
    });

    if (previous && previous.socket.id !== client.id) {
      this.logger.warn(
        `Reconexión del hub ${identity.hubId}: se desconecta el socket anterior ${previous.socket.id} (nuevo: ${client.id})`,
      );
      previous.socket.disconnect(true);
      this.recordDisplacement(identity.hubId);
    }

    // Una vez por conexión (no por orden): un hub físico sin `accessType` no
    // recibe aperturas (fail-closed) y conviene que el instalador lo vea.
    if (identity.type === HubType.PHYSICAL_HUB && !identity.accessType) {
      this.logger.warn(
        `Hub físico ${identity.hubId} sin accessType válido (vehicular|pedestrian|all): NO recibirá órdenes de apertura. Configúralo con PATCH /api/v1/hubs/${identity.hubId} { accessType }`,
      );
    }

    this.logger.log(
      `✅ Hub conectado: ${identity.hubId} (socket: ${client.id}, tipo: ${identity.type}, org: ${identity.organizationId ?? 'sin asignar'})`,
    );

    client.emit('hub:connected', {
      hubId: identity.hubId,
      // Epoch en milisegundos (número): el firmware lo usa para validar la
      // frescura de `hub:door_open.issuedAt`.
      serverTime: Date.now(),
      message: 'Conectado exitosamente al backend',
    });
  }

  /**
   * Desconexión de un socket. Solo borra la entrada si sigue siendo la de
   * ESTE socket: tras una reconexión (last-wins) el socket anterior se
   * desconecta y no debe sacar del mapa al socket nuevo.
   */
  handleDisconnect(client: HubSocket): void {
    const hubId = client.data.hub?.hubId;
    if (!hubId) {
      return;
    }

    const entry = this.connectedHubs.get(hubId);
    if (entry?.socket.id === client.id) {
      this.connectedHubs.delete(hubId);
      this.lastDroppedAt.set(hubId, new Date());
      this.logger.log(`❌ Hub desconectado: ${hubId}`);
    }
  }

  /** Hub envía número de casa marcado en el teclado (informativo). */
  @SubscribeMessage('hub:keypad')
  handleKeypadInput(
    @ConnectedSocket() client: HubSocket,
    @MessageBody() data: unknown,
  ): { success: boolean; timestamp?: Date } {
    const hub = this.touchRegisteredHub(client, 'hub:keypad');
    if (!hub) {
      return { success: false };
    }

    // Fase 4 · P7.L: sin la casa marcada (con la hora, delata a quién se
    // visita); solo si llegó una.
    const hasHouseNumber = readStringField(data, 'houseNumber') !== undefined;
    this.logger.log(
      `🔢 Keypad input de ${hub.hubId} (${hasHouseNumber ? 'con casa' : 'sin casa'})`,
    );

    return { success: true, timestamp: new Date() };
  }

  /** Hub reporta cambio de estado FSM. */
  @SubscribeMessage('hub:stateChanged')
  handleStateChange(
    @ConnectedSocket() client: HubSocket,
    @MessageBody() data: unknown,
  ): { success: boolean } {
    const hub = this.touchRegisteredHub(client, 'hub:stateChanged');
    if (!hub) {
      return { success: false };
    }

    const state = readStringField(data, 'state') ?? 'desconocido';
    const commandId = readStringField(data, 'commandId');
    this.checkReportedAccessType(hub, data);
    if (state === 'pulse_rejected') {
      this.settleCommand(
        hub.hubId,
        commandId,
        false,
        readStringField(data, 'reason') ?? 'pulse_rejected',
      );
    } else if (state === 'relay_pulsed') {
      this.settleCommand(hub.hubId, commandId, true);
    }
    if (state === 'link_recovered') {
      this.recordLinkRecovered(hub, parseLinkRecovery(data));
    } else if (state === 'pulse_rejected') {
      // El firmware no accionó el relé: la orden se perdió (anillo de
      // seguridad, enfriamiento u ocupado), no es un cambio de estado normal.
      this.logger.warn(
        `Hub ${hub.hubId} rechazó el pulso (commandId=${logSafe(commandId)}, motivo=${logSafe(readStringField(data, 'reason'))})`,
      );
    } else {
      this.logger.log(
        `🔄 Hub ${hub.hubId} cambió de estado: ${logSafe(state)}${commandId ? ` (commandId=${logSafe(commandId)})` : ''}`,
      );
    }

    return { success: true };
  }

  /**
   * El módulo recuperó el enlace (radio reiniciada o módulo reiniciado):
   * `warn` legible con la caída y los contadores, y una fila en `audit_logs`
   * como máximo cada `HUB_LINK_RECOVERED_AUDIT_INTERVAL_MS` por hub.
   */
  private recordLinkRecovered(
    identity: HubSocketIdentity,
    recovery: HubLinkRecovery,
  ): void {
    const { hubId } = identity;
    const seconds =
      recovery.downMs === undefined
        ? 'n/a'
        : String(Math.round(recovery.downMs / 1000));
    const value = (n: number | undefined): string =>
      n === undefined ? 'n/a' : String(n);
    this.logger.warn(
      `Hub ${hubId} recuperó el enlace tras ${seconds} s caído (reinicios de radio=${value(recovery.wifiRecoveries)}, reinicios del módulo seguidos=${value(recovery.linkRebootStreak)}, redes vistas=${value(recovery.lastScanCount)}, motivo de desconexión=${value(recovery.lastDisconnectReason)})`,
    );

    const now = Date.now();
    const lastAudited = this.linkRecoveredAudited.get(hubId);
    if (
      lastAudited !== undefined &&
      now - lastAudited < HUB_LINK_RECOVERED_AUDIT_INTERVAL_MS
    ) {
      return;
    }
    this.linkRecoveredAudited.set(hubId, now);
    this.eventAuditor.recordLinkRecovered(
      hubId,
      this.connectedHubs.get(hubId)?.organizationId ?? null,
      recovery,
    );
  }

  /** Hub reporta un error o evento crítico. */
  @SubscribeMessage('hub:error')
  handleError(
    @ConnectedSocket() client: HubSocket,
    @MessageBody() data: unknown,
  ): { success: boolean } {
    const hub = this.touchRegisteredHub(client, 'hub:error');
    if (!hub) {
      return { success: false };
    }

    const error = readStringField(data, 'error') ?? 'sin detalle';
    const reason = readStringField(data, 'reason');
    const commandId = readStringField(data, 'commandId');
    const detail = `error=${logSafe(error)}, motivo=${logSafe(reason)}, commandId=${logSafe(commandId)}`;
    this.checkReportedAccessType(hub, data);
    const orderRejection = [reason, error].find(
      (value): value is string =>
        value !== undefined && DOOR_OPEN_ORDER_REJECTIONS.has(value),
    );
    if (orderRejection) {
      this.settleCommand(hub.hubId, commandId, false, orderRejection);
    }
    // Rechazo de frescura/estado de una orden: esperable, no es un fallo.
    const isRejection =
      DOOR_OPEN_REJECTION_REASONS.has(reason ?? '') ||
      DOOR_OPEN_REJECTION_REASONS.has(error);
    if (isRejection) {
      const critical = [reason, error].some(
        (value) => value !== undefined && CRITICAL_REJECTION_REASONS.has(value),
      );
      this.logger.warn(
        critical
          ? `🚨 [CRÍTICO] Hub ${hub.hubId} no podrá actualizarse o confirmar una versión (${detail})`
          : `⚠️ Hub ${hub.hubId} rechazó una orden (${detail})`,
      );
    } else {
      this.logger.error(`❌ Error en Hub ${hub.hubId}: ${detail}`);
    }

    return { success: true };
  }

  /**
   * Hub reporta heartbeat (cada 60 segundos; el firmware ESP32 manda además su telemetría). Fase 4 · P6.R: además renueva
   * su credencial en el caché (`touch`), así un hub conectado sigue
   * autenticando sus llamadas HTTP sin bcrypt mientras su socket viva (hasta
   * la edad máxima de 24 h). Solo un socket registrado llega acá.
   */
  @SubscribeMessage('hub:heartbeat')
  handleHeartbeat(
    @ConnectedSocket() client: HubSocket,
    @MessageBody() data: unknown,
  ): { success: boolean; serverTime?: number } {
    const hub = this.touchRegisteredHub(client, 'hub:heartbeat');
    if (!hub) {
      return { success: false };
    }

    this.credentialCache.touch(hub.hubId);

    const uptime = readNumberField(data, 'uptime');
    this.logger.debug(
      `💓 Heartbeat de ${hub.hubId}${uptime === undefined ? '' : ` (uptime: ${Math.floor(uptime / 1000)}s)`}`,
    );
    this.recordTelemetry(hub.hubId, parseHubTelemetry(data));

    return { success: true, serverTime: Date.now() };
  }

  /** Hubs conectados. */
  getConnectedHubs(): Array<{ hubId: string; type: HubType; lastSeen: Date }> {
    return Array.from(this.connectedHubs.entries()).map(([hubId, data]) => ({
      hubId,
      type: data.type,
      lastSeen: data.lastSeen,
    }));
  }

  /**
   * Conexión de un hub, sin telemetría ni datos de red: si está conectado y
   * `since` = la última vez que reportó (heartbeat o evento); si no, `since` =
   * cuándo se cayó, o `null` cuando no se puede saber de forma fiable (nunca
   * se vio conectado desde que arrancó este proceso). Todo en memoria.
   */
  getConnectionState(hubId: string): {
    connected: boolean;
    since: Date | null;
  } {
    const entry = this.connectedHubs.get(hubId);
    if (entry) {
      return { connected: true, since: entry.lastSeen };
    }
    return { connected: false, since: this.lastDroppedAt.get(hubId) ?? null };
  }

  /** Última telemetría de heartbeat de un hub conectado (`undefined` si no está conectado o no mandó). */
  getHubTelemetry(hubId: string): HubTelemetry | undefined {
    return this.connectedHubs.get(hubId)?.telemetry;
  }

  /**
   * Guarda la telemetría y loguea lo relevante: `log` al cambiar la versión de
   * firmware o el motivo de reinicio (o en el primer reporte); `warn` al pasar
   * a `cryptoSelfTest` o `timeSynced` en false (no en cada heartbeat).
   */
  private recordTelemetry(hubId: string, next: HubTelemetry): void {
    const entry = this.connectedHubs.get(hubId);
    if (!entry) {
      return;
    }
    const previous = entry.telemetry;
    entry.telemetry = next;

    if (
      next.firmwareVersion !== undefined &&
      next.firmwareVersion !== previous?.firmwareVersion
    ) {
      this.logger.log(
        `Hub ${hubId} firmware ${next.firmwareVersion}${previous?.firmwareVersion ? ` (antes ${previous.firmwareVersion})` : ''}`,
      );
    }
    if (
      next.resetReason !== undefined &&
      next.resetReason !== previous?.resetReason
    ) {
      this.logger.log(`Hub ${hubId} resetReason=${next.resetReason}`);
    }
    if (
      next.otaSlotBytes !== undefined &&
      next.otaSlotBytes < OTA_SLOT_SIZE_MIN &&
      !entry.smallSlotWarned
    ) {
      entry.smallSlotWarned = true;
      this.logger.warn(
        `Hub ${hubId} reporta otaSlotBytes=${next.otaSlotBytes} < ${OTA_SLOT_SIZE_MIN}: tabla de particiones antigua, no podrá recibir imágenes grandes`,
      );
    }
    if (
      next.cfgStorage !== undefined &&
      next.cfgStorage !== 'ok' &&
      !entry.cfgStorageWarned
    ) {
      entry.cfgStorageWarned = true;
      this.logger.warn(
        `Hub ${hubId} reporta cfgStorage=${next.cfgStorage}: sus credenciales están en una zona que el core puede borrar (tabla de particiones antigua o error de almacenamiento)`,
      );
    }
    if (
      !entry.cfgCopiesWarned &&
      (next.cfgSource === 'legacy' ||
        (next.cfgCopies !== undefined && next.cfgCopies < 2))
    ) {
      entry.cfgCopiesWarned = true;
      this.logger.warn(
        `Hub ${hubId} reporta cfgSource=${next.cfgSource ?? 'n/a'} cfgCopies=${next.cfgCopies ?? 'n/a'}: una sola copia de sus credenciales o cargadas de la zona que el core puede borrar`,
      );
    }
    if (
      next.radioResetFailed !== undefined &&
      next.radioResetFailed > 0 &&
      !entry.radioResetFailedWarned
    ) {
      entry.radioResetFailedWarned = true;
      this.logger.warn(
        `Hub ${hubId} reporta radioResetFailed=${next.radioResetFailed}: tras reiniciar la radio WiFi el módulo no volvió al modo STA`,
      );
    }
    if (next.cryptoSelfTest === false && previous?.cryptoSelfTest !== false) {
      this.logger.warn(`Hub ${hubId} reporta cryptoSelfTest=false`);
    }
    if (next.timeSynced === false && previous?.timeSynced !== false) {
      this.logger.warn(
        `Hub ${hubId} reporta timeSynced=false (reloj sin sincronizar: rechazará aperturas)`,
      );
    }
  }

  /** ¿El hub está conectado? */
  isHubConnected(hubId: string): boolean {
    return this.connectedHubs.has(hubId);
  }

  /*
   * Fase 4 · P4: no hay emisores genéricos (`sendToHub`, `sendToOrganization`,
   * `broadcastToAllHubs`). Los únicos eventos que salen del backend hacia los
   * dispositivos tienen su método dedicado con su propio enrutamiento:
   * `sendDoorOpen` y `sendVisitorResponse`.
   */

  /**
   * Fase 4 · P4 (D7): orden de apertura SOLO a hubs `physical-hub`, nunca a
   * un `web-kiosk` (que no tiene relés: si la recibiera, el portón no se
   * abriría y el kiosko quedaría como "abierto").
   *  1. Al hub de la sesión, si es físico, está conectado, es del mismo
   *     condominio y su `accessType` acepta la orden.
   *  2. Si no, a todos los hubs físicos conectados del condominio cuyo
   *     `accessType` acepte la orden.
   * Enrutamiento FAIL-CLOSED por `accessType` (portón = `vehicular`, puerta =
   * `pedestrian`, `all` = modo legacy explícito para ambos): un hub solo recibe
   * órdenes de su acceso, y un hub SIN `accessType` válido no recibe ninguna.
   * Decisión: el hub de la sesión con `accessType` distinto al de la orden NO
   * la recibe y se cae al filtro del condominio (misma semántica que cuando el
   * hub de la sesión no está disponible), en vez de abrir el acceso
   * equivocado o descartar la orden.
   * Todo comando emitido lleva `commandId` e `issuedAt` (frescura): el
   * firmware rechaza órdenes viejas, repetidas o sin ellos.
   * Sin condominio, o sin hubs físicos conectados: no-op con `warn`.
   *
   * @returns cantidad de hubs físicos que recibieron la orden.
   */
  sendDoorOpen(target: HubRoutingTarget, command: DoorOpenCommand): number {
    const { organizationId } = target;
    if (!organizationId) {
      this.logger.warn(
        `${DOOR_OPEN_EVENT} sin condominio: no se envía a ningún hub (hubId=${target.hubId ?? 'n/a'})`,
      );
      return 0;
    }

    // Minimización de datos: la patente NO sale al dispositivo (el firmware no
    // la usa y ese tramo va en claro); sigue en `DoorOpenCommand` para la
    // auditoría. `visitId` es un UUID opaco que el firmware solo reenvía.
    const payload: DoorOpenPayload = {
      type: command.type,
      ...(command.visitId !== undefined ? { visitId: command.visitId } : {}),
      commandId: command.commandId ?? randomUUID(),
      issuedAt: Date.now(),
    };

    const own = target.hubId ? this.connectedHubs.get(target.hubId) : undefined;
    if (
      own &&
      own.type === HubType.PHYSICAL_HUB &&
      own.organizationId === organizationId &&
      this.acceptsDoorOpen(own, command)
    ) {
      own.socket.emit(DOOR_OPEN_EVENT, payload);
      this.trackCommand(target.hubId ?? '', own, payload);
      this.logger.log(
        `📤 ${DOOR_OPEN_EVENT} (${command.type}, commandId=${payload.commandId}) al hub físico de la sesión ${target.hubId}`,
      );
      return 1;
    }

    let sentCount = 0;
    for (const [hubId, info] of this.connectedHubs.entries()) {
      if (
        info.type === HubType.PHYSICAL_HUB &&
        info.organizationId === organizationId &&
        this.acceptsDoorOpen(info, command)
      ) {
        info.socket.emit(DOOR_OPEN_EVENT, payload);
        this.trackCommand(hubId, info, payload);
        sentCount += 1;
        this.logger.log(
          `📤 ${DOOR_OPEN_EVENT} (${command.type}, commandId=${payload.commandId}) al hub físico ${hubId} (org: ${organizationId})`,
        );
      }
    }

    if (sentCount === 0) {
      this.logger.warn(
        `${DOOR_OPEN_EVENT} (${command.type}, commandId=${payload.commandId}) no entregado: no hay hubs físicos conectados del condominio ${organizationId} que acepten ese acceso`,
      );
    }

    return sentCount;
  }

  /** Recuerda una orden emitida (acotado y con expiración) para correlacionar su confirmación o rechazo. */
  private trackCommand(
    hubId: string,
    info: ConnectedHubInfo,
    payload: DoorOpenPayload,
  ): void {
    const now = Date.now();
    for (const [key, pending] of this.pendingCommands) {
      if (now - pending.emittedAt >= PENDING_COMMAND_TTL_MS) {
        this.pendingCommands.delete(key);
      }
    }
    while (this.pendingCommands.size >= PENDING_COMMAND_MAX) {
      const oldest = this.pendingCommands.keys().next();
      if (oldest.done) {
        break;
      }
      this.pendingCommands.delete(oldest.value);
    }
    this.pendingCommands.set(`${hubId}:${payload.commandId}`, {
      hubId,
      organizationId: info.organizationId,
      accessType: payload.type,
      emittedAt: now,
    });
  }

  /**
   * Cierra una orden pendiente con la respuesta del MISMO hub al que se emitió.
   * Rechazada: `warn` + fila en `audit_logs` (NO ejecutada, con la razón).
   * Ejecutada (`relay_pulsed`): solo `log` (la fila de la orden ya está en
   * `audit_logs`; otra duplicaría). Sin pendiente (expiró, otro hub,
   * duplicada): no hace nada.
   */
  private settleCommand(
    hubId: string,
    commandId: string | undefined,
    executed: boolean,
    reason?: string,
  ): void {
    if (!commandId) {
      return;
    }
    const key = `${hubId}:${commandId}`;
    const pending = this.pendingCommands.get(key);
    if (!pending) {
      return;
    }
    this.pendingCommands.delete(key);
    if (executed) {
      this.logger.log(
        `Orden ${logSafe(commandId)} (${pending.accessType}) EJECUTADA por el hub ${hubId}`,
      );
      this.notifyConfirmed({
        commandId,
        hubId,
        organizationId: pending.organizationId,
        accessType: pending.accessType,
        confirmedAt: Date.now(),
      });
      return;
    }
    this.logger.warn(
      `Orden ${logSafe(commandId)} (${pending.accessType}) NO ejecutada por el hub ${hubId}: ${logSafe(reason)}`,
    );
    this.eventAuditor.recordDoorOpenRejected(
      hubId,
      pending.organizationId,
      commandId,
      pending.accessType,
      reason ?? 'desconocida',
    );
  }

  /** Un módulo que reporta un `accessType` distinto del registrado: configuración inconsistente (una vez por conexión). */
  private checkReportedAccessType(
    identity: HubSocketIdentity,
    data: unknown,
  ): void {
    const reported = readStringField(data, 'accessType');
    const entry = this.connectedHubs.get(identity.hubId);
    if (
      reported === undefined ||
      !entry ||
      entry.accessMismatchWarned ||
      reported === identity.accessType
    ) {
      return;
    }
    entry.accessMismatchWarned = true;
    this.logger.warn(
      `Hub ${identity.hubId} reporta accessType=${logSafe(reported, 20)} pero la BD tiene ${identity.accessType ?? 'ninguno'}: configuración inconsistente`,
    );
  }

  /** Fail-closed: sin `accessType` no recibe; `all` recibe ambas; si no, solo la de su acceso. */
  private acceptsDoorOpen(
    info: ConnectedHubInfo,
    command: DoorOpenCommand,
  ): boolean {
    return acceptsDoorAccess(info.accessType, command.type);
  }

  /**
   * Orden de actualización OTA SOLO al socket de `hubId` (nunca broadcast).
   * Si `organizationId` viene, el hub conectado debe pertenecer a ese
   * condominio.
   *
   * @returns `true` si el hub estaba conectado y se le emitió la orden.
   */
  sendOta(
    hubId: string,
    organizationId: string | null | undefined,
    payload: HubOtaPayload,
  ): boolean {
    const entry = this.connectedHubs.get(hubId);
    if (!entry) {
      this.logger.warn(
        `${HUB_OTA_EVENT} no entregado: el hub ${hubId} no está conectado`,
      );
      return false;
    }
    if (
      organizationId !== undefined &&
      entry.organizationId !== organizationId
    ) {
      this.logger.warn(
        `${HUB_OTA_EVENT} no entregado: el hub ${hubId} no pertenece al condominio indicado`,
      );
      return false;
    }
    entry.socket.emit(HUB_OTA_EVENT, payload);
    this.logger.log(
      `📤 ${HUB_OTA_EVENT} (v${payload.version}) al hub ${hubId}`,
    );
    return true;
  }

  /**
   * Ajuste remoto (`hub:config`) SOLO al socket de `hubId` (nunca broadcast),
   * con la misma verificación de condominio que `sendOta`.
   *
   * @returns `true` si el hub estaba conectado y se le emitió el ajuste.
   */
  sendConfig(
    hubId: string,
    organizationId: string | null | undefined,
    payload: HubConfigPayload,
  ): boolean {
    const entry = this.connectedHubs.get(hubId);
    if (!entry) {
      this.logger.warn(
        `${HUB_CONFIG_EVENT} no entregado: el hub ${hubId} no está conectado`,
      );
      return false;
    }
    if (
      organizationId !== undefined &&
      entry.organizationId !== organizationId
    ) {
      this.logger.warn(
        `${HUB_CONFIG_EVENT} no entregado: el hub ${hubId} no pertenece al condominio indicado`,
      );
      return false;
    }
    entry.socket.emit(HUB_CONFIG_EVENT, payload);
    this.logger.log(
      `📤 ${HUB_CONFIG_EVENT} (pulseMs=${payload.pulseMs}) al hub ${hubId}`,
    );
    return true;
  }

  /** Reinicio remoto (`hub:reboot`, payload `{}`) SOLO al socket de `hubId`. */
  sendReboot(
    hubId: string,
    organizationId: string | null | undefined,
  ): boolean {
    const entry = this.connectedHubs.get(hubId);
    if (!entry) {
      this.logger.warn(
        `${HUB_REBOOT_EVENT} no entregado: el hub ${hubId} no está conectado`,
      );
      return false;
    }
    if (
      organizationId !== undefined &&
      entry.organizationId !== organizationId
    ) {
      this.logger.warn(
        `${HUB_REBOOT_EVENT} no entregado: el hub ${hubId} no pertenece al condominio indicado`,
      );
      return false;
    }
    entry.socket.emit(HUB_REBOOT_EVENT, {});
    this.logger.log(`📤 ${HUB_REBOOT_EVENT} al hub ${hubId}`);
    return true;
  }

  /**
   * Fase 4 · P4 (D7): `visitor:response:<sessionId>` SOLO al socket dueño de
   * la sesión (`session.hubId`), sin caer al condominio: esa caída filtraría
   * la respuesta a otros hubs o kioskos. Si el dueño no está conectado:
   * no-op con `warn` (el kiosko se respalda con polling de `/status`).
   *
   * @returns `true` si se entregó.
   */
  sendVisitorResponse(
    session: VisitorResponseTarget,
    payload: Omit<VisitorResponsePayload, 'sessionId'>,
  ): boolean {
    const event = `${VISITOR_RESPONSE_EVENT_PREFIX}${session.sessionId}`;

    if (!session.hubId) {
      this.logger.warn(
        `${event} no entregado: la sesión no tiene un hub dueño`,
      );
      return false;
    }

    const owner = this.connectedHubs.get(session.hubId);
    if (!owner) {
      this.logger.warn(
        `${event} no entregado: el hub dueño ${session.hubId} no está conectado`,
      );
      return false;
    }

    if (owner.organizationId !== session.organizationId) {
      this.logger.warn(
        `${event} no entregado: el hub ${session.hubId} no pertenece al condominio de la sesión`,
      );
      return false;
    }

    const message: VisitorResponsePayload = {
      ...payload,
      sessionId: session.sessionId,
    };
    owner.socket.emit(event, message);
    this.logger.debug(`📤 Enviado ${event} al hub ${session.hubId}`);
    return true;
  }

  /**
   * `concierge:voice_event` (voz Live del kiosko) SOLO al socket dueño de la
   * sesión (`session.hubId`), con el mismo criterio que `sendVisitorResponse`:
   * sin caída al condominio y solo si el hub dueño sigue en el condominio de
   * la sesión. Un kiosko desconectado pierde el evento (la llamada la corta
   * el cierre de su WebRTC).
   *
   * @returns `true` si se entregó.
   */
  sendVoiceEvent(target: HubRoutingTarget, event: LiveVoiceEvent): boolean {
    if (!target.hubId) {
      return false;
    }
    const owner = this.connectedHubs.get(target.hubId);
    if (!owner || owner.organizationId !== target.organizationId) {
      this.logger.warn(
        `${LIVE_VOICE_EVENT} (${event.type}) no entregado: el kiosko dueño no está conectado`,
      );
      return false;
    }
    owner.socket.emit(LIVE_VOICE_EVENT, event);
    return true;
  }

  /**
   * Corta el socket conectado de un hub (Fase 4 · P4): lo usa `HubsService`
   * al rotar el secret, desactivar el hub o cambiar su tipo o condominio,
   * para que un socket autenticado con la identidad vieja no siga recibiendo
   * eventos. También invalida un handshake en curso del mismo hub.
   *
   * @returns `true` si había un socket conectado.
   */
  disconnectHub(hubId: string, reason: string): boolean {
    this.revocations.set(hubId, this.revocationCount(hubId) + 1);
    this.notifyRevoked(hubId);
    // Fase 4 · P4.B (cyber N1): la credencial verificada deja de valer (rotar
    // secret, desactivar, cambiar tipo o condominio pasan por acá).
    this.credentialCache.invalidate(hubId);

    const entry = this.connectedHubs.get(hubId);
    if (!entry) {
      return false;
    }

    this.connectedHubs.delete(hubId);
    this.lastDroppedAt.set(hubId, new Date());
    entry.socket.disconnect(true);
    this.logger.warn(`Hub ${hubId} desconectado por el servidor: ${reason}`);
    return true;
  }

  /**
   * Cuenta los desplazamientos (una reconexión que expulsa al socket anterior)
   * de un `hubId`. Varios en poco tiempo suelen indicar dos dispositivos con
   * el mismo hubId (clonado) o un hub en bucle de reconexión. Solo avisa: una
   * reconexión legítima tras un corte debe seguir funcionando.
   */
  private recordDisplacement(hubId: string): void {
    const now = Date.now();
    const recent = (this.displacements.get(hubId) ?? []).filter(
      (at) => now - at < HUB_DISPLACEMENT_WINDOW_MS,
    );
    recent.push(now);
    this.displacements.set(hubId, recent);
    if (recent.length >= HUB_DISPLACEMENT_WARN_THRESHOLD) {
      this.logger.warn(
        `Hub ${hubId} desplazado ${recent.length} veces en ${HUB_DISPLACEMENT_WINDOW_MS / 60_000} min: ¿dos dispositivos con el mismo hubId o un hub en bucle de reconexión?`,
      );
      // Posible secret robado: queda en `audit_logs`, una vez por ventana.
      const lastAudited = this.displacementAudited.get(hubId);
      if (
        lastAudited === undefined ||
        now - lastAudited >= HUB_DISPLACEMENT_WINDOW_MS
      ) {
        this.displacementAudited.set(hubId, now);
        this.eventAuditor.recordDisplacement(
          hubId,
          this.connectedHubs.get(hubId)?.organizationId ?? null,
          recent.length,
          HUB_DISPLACEMENT_WINDOW_MS / 60_000,
        );
      }
    }
  }

  /**
   * Suscribe a las revocaciones de un hub (`disconnectHub`): rotar secret,
   * desactivar, cambiar tipo o condominio. Evita una dependencia circular con
   * los módulos que reaccionan (voz Live).
   *
   * @returns función para cancelar la suscripción.
   */
  onHubRevoked(listener: (hubId: string) => void): () => void {
    this.revocationListeners.add(listener);
    return () => {
      this.revocationListeners.delete(listener);
    };
  }

  /**
   * Suscribe a la confirmación (`relay_pulsed`) de las órdenes de apertura
   * que este backend emitió. Evita una dependencia circular con quien persiste
   * el instante (detecciones). Un suscriptor que lanza no afecta a los demás
   * ni al hub.
   *
   * @returns función para cancelar la suscripción.
   */
  onDoorOpenConfirmed(
    listener: (confirmation: DoorOpenConfirmation) => void,
  ): () => void {
    this.confirmationListeners.add(listener);
    return () => {
      this.confirmationListeners.delete(listener);
    };
  }

  private notifyConfirmed(confirmation: DoorOpenConfirmation): void {
    for (const listener of this.confirmationListeners) {
      try {
        listener(confirmation);
      } catch (error: unknown) {
        this.logger.error(
          `Listener de confirmación de la orden ${logSafe(confirmation.commandId)} falló: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  private notifyRevoked(hubId: string): void {
    for (const listener of this.revocationListeners) {
      try {
        listener(hubId);
      } catch (error: unknown) {
        this.logger.error(
          `Listener de revocación del hub ${hubId} falló: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  private revocationCount(hubId: string): number {
    return this.revocations.get(hubId) ?? 0;
  }

  /**
   * Identidad del handshake de un socket registrado (y actualiza su
   * `lastSeen`). Un socket sin identidad, o que ya no es el registrado para
   * su `hubId` (p. ej. reemplazado por una reconexión), se ignora con `warn`.
   */
  private touchRegisteredHub(
    client: HubSocket,
    event: string,
  ): HubSocketIdentity | null {
    const identity = client.data.hub;
    if (!identity) {
      this.logger.warn(
        `${event} desde un socket no registrado (${client.id}): se ignora`,
      );
      return null;
    }

    const entry = this.connectedHubs.get(identity.hubId);
    if (entry?.socket.id !== client.id) {
      this.logger.warn(
        `${event} desde un socket que ya no es el registrado para ${identity.hubId} (${client.id}): se ignora`,
      );
      return null;
    }

    // Un módulo de acceso solo emite heartbeat, stateChanged y error.
    if (
      isDoorAccessType(identity.accessType) &&
      !ACCESS_MODULE_EVENTS.has(event)
    ) {
      this.logger.warn(
        `${event} rechazado: el módulo de acceso ${identity.hubId} no puede emitirlo`,
      );
      return null;
    }

    if (
      RATE_LIMITED_EVENTS.has(event) &&
      !this.withinEventRate(entry, identity.hubId)
    ) {
      return null;
    }

    entry.lastSeen = new Date();
    return identity;
  }

  /**
   * Límite por hub de `hub:error` + `hub:stateChanged`: por encima de
   * `HUB_EVENT_RATE_LIMIT` por ventana se descartan, con un único warn por
   * ventana, para que un hub no inunde los logs.
   */
  private withinEventRate(entry: ConnectedHubInfo, hubId: string): boolean {
    const now = Date.now();
    let window = entry.eventWindow;
    if (!window || now - window.startedAt >= HUB_EVENT_RATE_WINDOW_MS) {
      window = { startedAt: now, count: 0, warned: false };
      entry.eventWindow = window;
    }
    window.count += 1;
    if (window.count <= HUB_EVENT_RATE_LIMIT) {
      return true;
    }
    if (!window.warned) {
      window.warned = true;
      this.logger.warn(
        `Hub ${hubId} supera ${HUB_EVENT_RATE_LIMIT} eventos hub:error/hub:stateChanged por minuto: se descartan los excedentes`,
      );
    }
    return false;
  }
}
