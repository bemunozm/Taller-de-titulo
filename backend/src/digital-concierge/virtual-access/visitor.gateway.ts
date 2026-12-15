import { Logger, type OnModuleDestroy } from '@nestjs/common';
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { DefaultEventsMap, Namespace, Socket } from 'socket.io';
import {
  clientIpKey,
  HubAuthFailureLimiter,
  SlidingWindowCounter,
} from '../../hub/hub-auth-failure-limiter';
import {
  VISITOR_RESPONSE_EVENT_PREFIX,
  type VisitorResponsePayload,
} from '../../hub/hub.gateway';
import { LIVE_VOICE_EVENT, type LiveVoiceEvent } from '../dto/live-voice.dto';
import {
  VISITOR_SOCKET_FAILURE_WINDOW_MS,
  VISITOR_SOCKET_MAX_FAILURES_PER_IP,
  VISITOR_SOCKET_MAX_PER_HUB,
  VISITOR_SOCKET_MAX_PER_IP,
  VISITOR_SOCKET_MAX_PER_VISITOR,
  VISITOR_SOCKET_MAX_TRACKED_IPS,
} from './virtual-call-limits';
import {
  type VisitorIdentity,
  VisitorSessionGuard,
} from './visitor-session.guard';

/** Generic handshake error: it never says why the token was rejected. */
export const VISITOR_WS_UNAUTHORIZED_ERROR = 'unauthorized';

/** Hubs whose revocation mark is remembered (one virtual kiosk per condominium). */
const MAX_TRACKED_REVOCATIONS = 1_000;
const CLEANUP_INTERVAL_MS = 60_000;

/** A visitor's phone: the owner of a call placed from the virtual kiosk. */
export interface VisitorEventTarget {
  kind: 'visitor';
  hubId: string;
  visitorId: string;
  organizationId: string | null;
}

/** `socket.data` of a `/visitor` socket. */
export interface VisitorSocketData {
  visitor?: VisitorIdentity;
  /** Limiter key of the client IP (IPv4, or IPv6 /64). */
  ipKey?: string;
  /** Revocation sequence seen when the handshake started (see `revokeHub`). */
  authSequence?: number;
  /** The socket is counted in the maps (set by `handleConnection`). */
  registered?: boolean;
}

export type VisitorSocket = Socket<
  DefaultEventsMap,
  DefaultEventsMap,
  DefaultEventsMap,
  VisitorSocketData
>;

export type VisitorNamespace = Namespace<
  DefaultEventsMap,
  DefaultEventsMap,
  DefaultEventsMap,
  VisitorSocketData
>;

function readVisitorToken(auth: unknown): string | undefined {
  if (typeof auth !== 'object' || auth === null) {
    return undefined;
  }
  const value = (auth as Record<string, unknown>).visitorToken;
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Room key of a visitor session. A `hubId` cannot contain ':' (`isValidHubId`). */
export function visitorRoomKey(hubId: string, visitorId: string): string {
  return `${hubId}:${visitorId}`;
}

/**
 * Socket.io namespace `/visitor`: the ONLY real-time channel of a visitor's
 * phone (virtual kiosk, docs/modulos/kiosco-virtual.md). It is separate from
 * `/hub` on purpose: `/hub` belongs to devices (door orders, last-wins per
 * `hubId`), and every phone of a condominium shares one `hubId`.
 *
 *  - Handshake: `auth: { visitorToken }`, verified in a namespace middleware
 *    (before CONNECT) with `VisitorSessionGuard.authenticate`, the same check
 *    of the HTTP guard: signature, expiry, hub active and current fingerprint.
 *  - Each socket belongs to ONE room, `hubId:visitorId`. Events go only to the
 *    owner of the session: `concierge:voice_event` and
 *    `visitor:response:<sessionId>`. Nothing is ever broadcast to a
 *    condominium, and the client cannot send anything (no handlers).
 *  - Limits per IP, per condominium and per visitor session; rejected
 *    handshakes are counted per IP. In memory of this process.
 *  - The socket is cut when its token expires and when the poster is rotated
 *    or disabled (`revokeHub`).
 *
 * CORS and the `Origin` check of the handshake come from `VigiliaIoAdapter`
 * (main.ts), which applies to every namespace.
 */
@WebSocketGateway({ namespace: '/visitor' })
export class VisitorGateway
  implements
    OnGatewayInit,
    OnGatewayConnection,
    OnGatewayDisconnect,
    OnModuleDestroy
{
  /** With `namespace`, Nest injects the `/visitor` `Namespace`. */
  @WebSocketServer()
  server: VisitorNamespace;

  private readonly logger = new Logger(VisitorGateway.name);
  /** Sockets by room key (`hubId:visitorId`), oldest first. */
  private readonly sockets = new Map<string, Set<VisitorSocket>>();
  private readonly countByHub = new Map<string, number>();
  private readonly countByIp = new Map<string, number>();
  private readonly expiryTimers = new Map<string, NodeJS.Timeout>();
  /** Sequence of the last revocation of each hub (see `revokeHub`). */
  private readonly revokedAt = new Map<string, number>();
  private sequence = 0;
  private readonly revocationListeners = new Set<(hubId: string) => void>();
  private readonly failures = new SlidingWindowCounter(
    VISITOR_SOCKET_FAILURE_WINDOW_MS,
    VISITOR_SOCKET_MAX_FAILURES_PER_IP,
    VISITOR_SOCKET_MAX_TRACKED_IPS,
  );
  private readonly cleanupTimer: NodeJS.Timeout;

  constructor(
    private readonly visitorGuard: VisitorSessionGuard,
    private readonly ipResolver: HubAuthFailureLimiter,
  ) {
    this.cleanupTimer = setInterval(() => {
      this.failures.purge(Date.now());
    }, CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.cleanupTimer);
    for (const timer of this.expiryTimers.values()) {
      clearTimeout(timer);
    }
    this.expiryTimers.clear();
  }

  afterInit(server: VisitorNamespace): void {
    server.use((socket, next) => {
      void this.authenticateHandshake(socket).then(
        (accepted) => {
          next(accepted ? undefined : new Error(VISITOR_WS_UNAUTHORIZED_ERROR));
        },
        (error: unknown) => {
          this.logger.error(
            `Error autenticando el handshake del socket ${socket.id}: ${error instanceof Error ? error.message : String(error)}`,
          );
          next(new Error(VISITOR_WS_UNAUTHORIZED_ERROR));
        },
      );
    });
  }

  /**
   * Handshake (middleware, before CONNECT). The token is never logged.
   *
   * @returns `true` if the visitor session is valid and there is room for it.
   */
  private async authenticateHandshake(socket: VisitorSocket): Promise<boolean> {
    const ipKey = clientIpKey(
      this.ipResolver.clientIpFromHandshake(socket.handshake),
    );
    const now = Date.now();
    if (this.failures.count(ipKey, now) >= VISITOR_SOCKET_MAX_FAILURES_PER_IP) {
      return false;
    }

    const token = readVisitorToken(socket.handshake.auth);
    if (!token) {
      this.failures.add(ipKey, now);
      return false;
    }

    const sequenceAtStart = this.sequence;
    const identity = await this.visitorGuard.authenticate(token);
    if (!identity) {
      this.failures.add(ipKey, Date.now());
      return false;
    }
    if (this.wasRevokedSince(identity.hubId, sequenceAtStart)) {
      this.logger.warn(
        `Acceso virtual ${identity.hubId} revocado durante el handshake (socket ${socket.id}): se rechaza`,
      );
      return false;
    }
    if (!this.hasRoomFor(identity, ipKey)) {
      this.logger.warn(
        `Socket de visitante rechazado por límite de conexiones (hubId=${identity.hubId})`,
      );
      return false;
    }

    socket.data.visitor = identity;
    socket.data.ipKey = ipKey;
    socket.data.authSequence = sequenceAtStart;
    return true;
  }

  /**
   * Registers a socket the middleware already authenticated: joins it to its
   * `hubId:visitorId` room, counts it and schedules the cut at token expiry.
   */
  handleConnection(client: VisitorSocket): void {
    const identity = client.data.visitor;
    const ipKey = client.data.ipKey;
    if (!identity || ipKey === undefined) {
      // The middleware rejects before CONNECT: getting here would be a bug.
      this.logger.warn(
        `Socket sin sesión de visitante en /visitor: ${client.id}`,
      );
      client.disconnect(true);
      return;
    }
    if (
      this.wasRevokedSince(identity.hubId, client.data.authSequence ?? -1) ||
      identity.expiresAt <= Date.now()
    ) {
      client.disconnect(true);
      return;
    }
    if (client.disconnected) {
      return;
    }
    // Checked again: several handshakes may have passed the middleware at once.
    if (!this.hasRoomFor(identity, ipKey)) {
      client.disconnect(true);
      return;
    }

    const key = visitorRoomKey(identity.hubId, identity.visitorId);
    const room = this.sockets.get(key) ?? new Set<VisitorSocket>();
    // A reload overlaps the old and the new socket: beyond the cap, the oldest goes.
    while (room.size >= VISITOR_SOCKET_MAX_PER_VISITOR) {
      const oldest = room.values().next();
      if (oldest.done) {
        break;
      }
      this.unregister(oldest.value);
      oldest.value.disconnect(true);
    }
    const current = this.sockets.get(key) ?? new Set<VisitorSocket>();
    current.add(client);
    this.sockets.set(key, current);
    this.countByHub.set(identity.hubId, this.hubCount(identity.hubId) + 1);
    this.countByIp.set(ipKey, (this.countByIp.get(ipKey) ?? 0) + 1);
    client.data.registered = true;

    const timer = setTimeout(
      () => {
        this.expiryTimers.delete(client.id);
        client.disconnect(true);
      },
      Math.max(0, identity.expiresAt - Date.now()),
    );
    timer.unref();
    this.expiryTimers.set(client.id, timer);
  }

  handleDisconnect(client: VisitorSocket): void {
    this.unregister(client);
  }

  /**
   * `concierge:voice_event` ONLY to the phone that owns the call (its
   * `hubId:visitorId` room), and only while that session still belongs to the
   * condominium of the call. A disconnected phone misses the event (it polls
   * `/status`, and the call is cut when its WebRTC peer goes away).
   *
   * @returns `true` if at least one socket received it.
   */
  sendVoiceEvent(target: VisitorEventTarget, event: LiveVoiceEvent): boolean {
    return this.emitToOwner(target, LIVE_VOICE_EVENT, event) > 0;
  }

  /**
   * `visitor:response:<sessionId>` ONLY to the phone that owns the session.
   *
   * @returns `true` if at least one socket received it.
   */
  sendVisitorResponse(
    target: VisitorEventTarget,
    sessionId: string,
    payload: Omit<VisitorResponsePayload, 'sessionId'>,
  ): boolean {
    const message: VisitorResponsePayload = { ...payload, sessionId };
    return (
      this.emitToOwner(
        target,
        `${VISITOR_RESPONSE_EVENT_PREFIX}${sessionId}`,
        message,
      ) > 0
    );
  }

  /**
   * The poster of a condominium was rotated or disabled: every visitor socket
   * of that virtual hub is cut now, a handshake in flight is not accepted, and
   * the subscribers (the live call registry) end the visitor calls.
   *
   * @returns how many sockets were disconnected.
   */
  revokeHub(hubId: string, reason: string): number {
    this.sequence += 1;
    this.revokedAt.delete(hubId);
    this.revokedAt.set(hubId, this.sequence);
    while (this.revokedAt.size > MAX_TRACKED_REVOCATIONS) {
      const oldest = this.revokedAt.keys().next();
      if (oldest.done) {
        break;
      }
      this.revokedAt.delete(oldest.value);
    }
    this.notifyRevoked(hubId);

    const prefix = `${hubId}:`;
    let disconnected = 0;
    for (const [key, room] of [...this.sockets]) {
      if (!key.startsWith(prefix)) {
        continue;
      }
      for (const socket of [...room]) {
        this.unregister(socket);
        socket.disconnect(true);
        disconnected += 1;
      }
    }
    if (disconnected > 0) {
      this.logger.warn(
        `Acceso virtual ${hubId}: ${disconnected} socket(s) de visitante desconectados (${reason})`,
      );
    }
    return disconnected;
  }

  /**
   * Subscribes to the revocations of a virtual hub (`revokeHub`).
   *
   * @returns a function that cancels the subscription.
   */
  onHubRevoked(listener: (hubId: string) => void): () => void {
    this.revocationListeners.add(listener);
    return () => {
      this.revocationListeners.delete(listener);
    };
  }

  /** Registered sockets (diagnostics and tests). */
  get connectionCount(): number {
    let total = 0;
    for (const room of this.sockets.values()) {
      total += room.size;
    }
    return total;
  }

  private emitToOwner(
    target: VisitorEventTarget,
    event: string,
    payload: unknown,
  ): number {
    const room = this.sockets.get(
      visitorRoomKey(target.hubId, target.visitorId),
    );
    if (!room) {
      return 0;
    }
    let delivered = 0;
    for (const socket of room) {
      const identity = socket.data.visitor;
      if (
        !identity ||
        identity.organizationId !== target.organizationId ||
        identity.expiresAt <= Date.now()
      ) {
        continue;
      }
      socket.emit(event, payload);
      delivered += 1;
    }
    return delivered;
  }

  private hasRoomFor(identity: VisitorIdentity, ipKey: string): boolean {
    return (
      this.hubCount(identity.hubId) < VISITOR_SOCKET_MAX_PER_HUB &&
      (this.countByIp.get(ipKey) ?? 0) < VISITOR_SOCKET_MAX_PER_IP
    );
  }

  private hubCount(hubId: string): number {
    return this.countByHub.get(hubId) ?? 0;
  }

  private wasRevokedSince(hubId: string, sequence: number): boolean {
    return (this.revokedAt.get(hubId) ?? 0) > sequence;
  }

  /** Removes the socket from every map, once. */
  private unregister(client: VisitorSocket): void {
    const timer = this.expiryTimers.get(client.id);
    if (timer) {
      clearTimeout(timer);
      this.expiryTimers.delete(client.id);
    }
    const identity = client.data.visitor;
    const ipKey = client.data.ipKey;
    if (!client.data.registered || !identity || ipKey === undefined) {
      return;
    }
    client.data.registered = false;

    const key = visitorRoomKey(identity.hubId, identity.visitorId);
    const room = this.sockets.get(key);
    if (room) {
      room.delete(client);
      if (room.size === 0) {
        this.sockets.delete(key);
      }
    }
    decrement(this.countByHub, identity.hubId);
    decrement(this.countByIp, ipKey);
  }

  private notifyRevoked(hubId: string): void {
    for (const listener of this.revocationListeners) {
      try {
        listener(hubId);
      } catch (error: unknown) {
        this.logger.error(
          `Listener de revocación del acceso virtual ${hubId} falló: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
}

function decrement(map: Map<string, number>, key: string): void {
  const next = (map.get(key) ?? 0) - 1;
  if (next > 0) {
    map.set(key, next);
  } else {
    map.delete(key);
  }
}
