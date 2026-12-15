import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { errorMessage } from '../common/utils/error-message.util';
import {
  buildTargetPath,
  findEventDefinition,
  priorityOfUrgency,
  type NotificationEventDefinition,
  type NotificationEventKey,
  type PushCopy,
} from './catalog/notification-catalog';
import {
  Notification,
  type NotificationData,
  type NotificationPriority,
  type NotificationResolution,
  type NotificationType,
  type ResponseRefType,
} from './entities/notification.entity';
import { NotificationsGateway } from './notifications.gateway';
import { toNotificationItem } from './notification-presenter';
import {
  effectiveInApp,
  effectivePush,
  isPushSilencedByDoNotDisturb,
  DEFAULT_DO_NOT_DISTURB,
  type DoNotDisturbSettings,
} from './preferences/effective-preferences';
import { NotificationPreferencesService } from './preferences/notification-preferences.service';
import {
  PushDispatcher,
  isUrgentPush,
  type PushJob,
} from './push/push-dispatcher.service';
import {
  RecipientResolver,
  type RecipientContext,
} from './recipients/recipient-resolver.service';
import { UserNamesLookup } from './user-names.lookup';

/** Largo máximo del texto y del título guardados (el DTO de salida los muestra tal cual). */
const MAX_MESSAGE_LENGTH = 1000;
const MAX_TITLE_LENGTH = 255;
/** Tope del `data` serializado: es un puñado de identificadores, no un volcado. */
const MAX_DATA_JSON_LENGTH = 4000;
/** Cuántas filas de una operación masiva se informan por id en el evento de socket. */
const MAX_IDS_IN_SOCKET_EVENT = 200;
/** Tope de marcas de dedupe de quienes reciben SOLO con la app cerrada (memoria del proceso). */
const MAX_PUSH_DEDUPE_ENTRIES = 5_000;

/** Eventos de socket de este módulo (contrato con el frontend). */
export const NOTIFICATION_SOCKET_EVENTS = {
  /** Aviso nuevo (payload: `NotificationItem` + alias legados). */
  created: 'notification',
  /** Cambió el estado de avisos que el usuario ya tiene: `NotificationUpdatedPayload`. */
  updated: 'notification:updated',
  /** Contadores reales: `NotificationCountersPayload`. */
  counters: 'notification:counters',
} as const;

export interface NotificationCountersPayload {
  unread: number;
  pendingResponses: number;
}

/**
 * Hora del servidor que acompaña a todo lo que lleva `expiresAt` (lista,
 * resumen, detalle y eventos de socket): el cliente calcula su desfase con ella
 * y no se equivoca al decidir si una espera ya venció.
 */
export interface WithServerNow {
  /** ISO 8601. */
  serverNow: string;
}

/** Cambio sobre avisos existentes. `patch` es el mismo para todos los `ids`. */
export interface NotificationUpdatedPayload {
  ids: string[];
  patch: {
    read?: boolean;
    readAt?: string | null;
    deleted?: boolean;
    status?: 'pending' | 'resolved' | 'expired';
    resolution?: NotificationResolution | null;
    resolvedAt?: string | null;
    resolvedBy?: { id: string; name: string } | null;
  };
}

/** Lo que el emisor indica para crear avisos. Ver `README.md` ("Cómo agregar un emisor"). */
export interface NotifyInput {
  eventKey: NotificationEventKey;
  /** Anclajes de las reglas de destinatarios del evento (condominio, anfitrión, personas...). */
  recipients: RecipientContext;
  /** Texto dentro de Vigilia, en español llano. Puede nombrar personas: NO sale con la app cerrada. */
  message: string;
  /** Título; por defecto el del catálogo. */
  title?: string;
  /** Identificadores y datos mínimos. Sin RUT ni teléfono; patente solo enmascarada. */
  data?: NotificationData;
  /** Valores de los `:param` de la ruta del evento (ids). */
  routeParams?: Readonly<Record<string, string | undefined>>;
  /**
   * Aviso que pide respuesta: hasta cuándo vale la espera y qué se responde.
   * Obligatorio en los eventos `needs-response`.
   */
  response?: {
    expiresAt: Date;
    ref?: { type: ResponseRefType; id: string };
  };
  /** Vencimiento de un aviso que NO pide respuesta (rara vez hace falta). */
  expiresAt?: Date;
  /**
   * Evita repetir el mismo hecho: si el destinatario ya tiene un aviso con la
   * misma clave dentro de la ventana, no se le crea otro. La clave NO debe
   * llevar datos personales (usa ids).
   */
  dedupe?: { key: string; windowSeconds: number };
  /** Tipo legado a guardar en lugar del que declara el evento. */
  legacyType?: NotificationType;
  /** Prioridad a guardar en lugar de la que sale de la urgencia (solo avisos de prueba). */
  priority?: NotificationPriority;
  /**
   * Texto con la app cerrada, solo para eventos con `senderPushCopy` (si no,
   * se ignora y sale el del catálogo). Se ve en la pantalla bloqueada: nunca
   * RUT, patente, teléfono ni la unidad.
   */
  pushCopy?: PushCopy;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  /**
   * Dedupe de quienes reciben SOLO con la app cerrada (no tienen fila que lo
   * recuerde): `usuario|clave` -> hasta cuándo no se repite. Vive en la memoria
   * del proceso: con varias instancias del backend cada una recuerda lo suyo (un
   * repetido ocasional, nunca un aviso perdido).
   */
  private readonly pushDedupeUntil = new Map<string, number>();

  constructor(
    @InjectRepository(Notification)
    private readonly notifications: Repository<Notification>,
    private readonly gateway: NotificationsGateway,
    private readonly resolver: RecipientResolver,
    private readonly preferences: NotificationPreferencesService,
    private readonly dispatcher: PushDispatcher,
    private readonly names: UserNamesLookup,
  ) {}

  /**
   * TUBERÍA ÚNICA de entrega de avisos:
   *
   *  1. resuelve los destinatarios del evento (por permiso, dentro de UN
   *     condominio);
   *  2. aplica las preferencias de cada uno y su "No molestar";
   *  3. guarda una fila por destinatario (si su canal "dentro de Vigilia"
   *     aplica);
   *  4. emite el evento de socket `notification` (y los contadores);
   *  5. encola el envío con la app cerrada (Web Push), que NUNCA bloquea ni
   *     rompe esta llamada.
   *
   * NO lanza: un aviso que falla se registra y devuelve `[]`; la operación que
   * lo originó (un check-in, una detección...) ya está hecha y no debe
   * revertirse por una notificación. Devuelve las filas creadas.
   */
  async notify(input: NotifyInput): Promise<Notification[]> {
    try {
      return await this.deliver(input);
    } catch (error) {
      this.logger.error(
        `No se pudo crear el aviso "${input.eventKey}": ${errorMessage(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
      return [];
    }
  }

  /**
   * Resuelve, para TODOS los destinatarios, los avisos que esperan la
   * respuesta de lo indicado (`ref`). Lo llama quien procesa la respuesta (el
   * primero que responde gana; los demás ven el aviso resuelto). Idempotente:
   * solo toca los que siguen pendientes. Marca los avisos como leídos. No
   * lanza. Devuelve cuántos resolvió.
   */
  async resolveByRef(
    ref: { type: ResponseRefType; id: string },
    outcome: {
      resolution: NotificationResolution;
      resolvedById?: string | null;
    },
  ): Promise<number> {
    try {
      const now = new Date();
      const result = await this.notifications
        .createQueryBuilder()
        .update(Notification)
        .set({
          resolvedAt: now,
          resolution: outcome.resolution,
          resolvedById: outcome.resolvedById ?? null,
          read: true,
          readAt: () => `COALESCE("readAt", now())`,
        })
        .where('"responseRefType" = :type', { type: ref.type })
        .andWhere('"responseRefId" = :id', { id: ref.id })
        .andWhere('"needsResponse" = true')
        .andWhere('"resolvedAt" IS NULL')
        .returning(['id', 'recipientId'])
        .execute();

      const rows = rawRows(result.raw);
      await this.announceResolution(rows, outcome, now, true);
      return rows.length;
    } catch (error) {
      this.logger.error(
        `No se pudo resolver el aviso de ${ref.type}: ${errorMessage(error)}`,
      );
      return 0;
    }
  }

  /**
   * Cuántas veces se avisó (`eventKey`) por lo indicado (`ref`): cada envío
   * comparte `groupId` entre sus destinatarios, así que cuenta envíos, no
   * filas. Incluye los avisos que el residente ya borró.
   */
  async countSendsByRef(
    ref: { type: ResponseRefType; id: string },
    eventKey: string,
  ): Promise<number> {
    const row = await this.notifications
      .createQueryBuilder('n')
      .withDeleted()
      .select('COUNT(DISTINCT n."groupId")', 'count')
      .where('n."responseRefType" = :type', { type: ref.type })
      .andWhere('n."responseRefId" = :id', { id: ref.id })
      .andWhere('n."eventKey" = :eventKey', { eventKey })
      .getRawOne<{ count: string }>();
    return Number(row?.count ?? 0);
  }

  /**
   * Barrido de vencimiento: deja como vencidos (`resolution = 'expired'`) los
   * avisos que piden respuesta y cuya espera ya pasó. El estado "vencido"
   * igual se DERIVA al leer (`statusOf`), así que este barrido solo lo
   * persiste y avisa por socket a quienes tienen la pantalla abierta.
   * Lo ejecuta `ExpirationService` (singleton con `@Cron`).
   */
  async expirePendingResponses(now: Date = new Date()): Promise<number> {
    try {
      const result = await this.notifications
        .createQueryBuilder()
        .update(Notification)
        .set({
          resolvedAt: () => '"expiresAt"',
          resolution: 'expired',
          resolvedById: null,
        })
        .where('"needsResponse" = true')
        .andWhere('"resolvedAt" IS NULL')
        // Con `deletedAt IS NULL` el planificador usa el índice parcial de pendientes.
        .andWhere('"deletedAt" IS NULL')
        .andWhere('"expiresAt" IS NOT NULL AND "expiresAt" <= :now', { now })
        .returning(['id', 'recipientId'])
        .execute();
      const rows = rawRows(result.raw);
      await this.announceResolution(
        rows,
        { resolution: 'expired' },
        now,
        false,
      );
      return rows.length;
    } catch (error) {
      this.logger.error(
        `No se pudo dejar como vencidos los avisos sin respuesta: ${errorMessage(error)}`,
      );
      return 0;
    }
  }

  // ------------------------------------------------------------------ interno

  private async deliver(input: NotifyInput): Promise<Notification[]> {
    const definition = findEventDefinition(input.eventKey);
    if (!definition) {
      throw new Error(`Aviso desconocido: ${input.eventKey}`);
    }
    if (definition.urgency === 'needs-response' && !input.response) {
      throw new Error(
        `El aviso ${definition.key} pide respuesta: falta "response" (vencimiento y qué se responde)`,
      );
    }

    const { organizationId, userIds } = await this.resolver.resolve(
      definition.recipients,
      input.recipients,
    );
    if (userIds.length === 0) {
      this.logger.debug(
        `Aviso ${definition.key}: sin destinatarios (organización ${organizationId ?? 'sin condominio'})`,
      );
      return [];
    }

    const now = new Date();
    const recipients = await this.decideDelivery(definition, userIds, now);

    const groupId = randomUUID();
    const expiresAt = input.response?.expiresAt ?? input.expiresAt ?? null;
    const sharedTargetPath = buildTargetPath(
      definition.route,
      input.routeParams,
    );
    const buildRows = (skip: ReadonlySet<string>): Notification[] =>
      [...recipients]
        .filter(([userId, decision]) => decision.inApp && !skip.has(userId))
        .map(([userId]) => {
          // El id se fija antes de guardar: la ruta de algunos avisos lo lleva
          // (`/notifications?item=<id>`).
          const id = randomUUID();
          return this.notifications.create({
            id,
            recipientId: userId,
            organizationId,
            type: input.legacyType ?? definition.legacyType,
            eventKey: definition.key,
            title: (input.title ?? definition.title).slice(0, MAX_TITLE_LENGTH),
            message: input.message.slice(0, MAX_MESSAGE_LENGTH),
            priority: input.priority ?? priorityOfUrgency(definition.urgency),
            data: sanitizeData(input.data),
            read: false,
            expiresAt,
            needsResponse: input.response !== undefined,
            responseRefType: input.response?.ref?.type ?? null,
            responseRefId: input.response?.ref?.id ?? null,
            targetPath: buildTargetPath(definition.route, {
              ...input.routeParams,
              notificationId: id,
            }),
            dedupeKey: input.dedupe?.key ?? null,
            groupId,
          });
        });

    const { saved, skipped } = await this.persist(
      input.dedupe,
      [...recipients.keys()],
      buildRows,
      now,
    );

    const pushRecipients = new Set<string>();
    for (const [userId, decision] of recipients) {
      if (skipped.has(userId) || !decision.push) {
        continue;
      }
      const savedForUser = saved.some((row) => row.recipientId === userId);
      // Quien recibe SOLO con la app cerrada no tiene fila: su dedupe va en memoria.
      if (
        !savedForUser &&
        input.dedupe &&
        this.isPushDuplicate(userId, input.dedupe, now)
      ) {
        continue;
      }
      pushRecipients.add(userId);
    }

    this.emitCreated(saved, now);
    await this.emitCounters(saved.map((row) => row.recipientId));
    this.enqueuePush(definition, input, {
      saved,
      pushRecipients,
      organizationId,
      expiresAt,
      sharedTargetPath,
    });
    return saved;
  }

  /**
   * Guarda las filas. Sin `dedupe` es un `save` simple. Con `dedupe`, la
   * consulta de repetidos y el guardado van en UNA transacción bajo un candado
   * consultivo de la clave (`pg_advisory_xact_lock`), así dos avisos
   * simultáneos del mismo hecho (el cron y una lectura, o dos instancias) no
   * se duplican: el segundo espera, ve la fila del primero y la omite.
   */
  private async persist(
    dedupe: NotifyInput['dedupe'],
    userIds: readonly string[],
    buildRows: (skip: ReadonlySet<string>) => Notification[],
    now: Date,
  ): Promise<{ saved: Notification[]; skipped: ReadonlySet<string> }> {
    if (!dedupe) {
      const rows = buildRows(new Set());
      const saved = rows.length > 0 ? await this.notifications.save(rows) : [];
      return { saved, skipped: new Set() };
    }
    return this.notifications.manager.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        dedupe.key,
      ]);
      const skipped = await this.findDuplicatedRecipients(
        manager,
        userIds,
        dedupe,
        now,
      );
      const rows = buildRows(skipped);
      const saved = rows.length > 0 ? await manager.save(rows) : [];
      return { saved, skipped };
    });
  }

  /**
   * Dedupe en memoria de quien recibe solo con la app cerrada: `true` si ya se
   * le envió esta clave dentro de la ventana; si no, deja la marca.
   */
  private isPushDuplicate(
    userId: string,
    dedupe: { key: string; windowSeconds: number },
    now: Date,
  ): boolean {
    const nowMs = now.getTime();
    const mapKey = `${userId}|${dedupe.key}`;
    const until = this.pushDedupeUntil.get(mapKey);
    if (until !== undefined && until > nowMs) {
      return true;
    }
    if (this.pushDedupeUntil.size >= MAX_PUSH_DEDUPE_ENTRIES) {
      for (const [key, expires] of this.pushDedupeUntil) {
        if (expires <= nowMs) {
          this.pushDedupeUntil.delete(key);
        }
      }
      if (this.pushDedupeUntil.size >= MAX_PUSH_DEDUPE_ENTRIES) {
        // Sigue lleno de marcas vigentes: se suelta la más antigua.
        const oldest = this.pushDedupeUntil.keys().next();
        if (!oldest.done) {
          this.pushDedupeUntil.delete(oldest.value);
        }
      }
    }
    this.pushDedupeUntil.set(mapKey, nowMs + dedupe.windowSeconds * 1000);
    return false;
  }

  /** Por destinatario: ¿se guarda dentro de Vigilia? ¿se envía con la app cerrada? */
  private async decideDelivery(
    definition: NotificationEventDefinition,
    userIds: readonly string[],
    now: Date,
  ): Promise<Map<string, { inApp: boolean; push: boolean }>> {
    const [overrides, dnd] = await Promise.all([
      this.preferences.loadOverrides(userIds, definition.key),
      definition.push === 'none'
        ? Promise.resolve(new Map<string, DoNotDisturbSettings>())
        : this.preferences.loadDoNotDisturb(userIds),
    ]);
    const decisions = new Map<string, { inApp: boolean; push: boolean }>();
    for (const userId of userIds) {
      const override = overrides.get(userId);
      const inApp = effectiveInApp(definition, override);
      const wantsPush = effectivePush(definition, override);
      const silenced =
        wantsPush &&
        isPushSilencedByDoNotDisturb(
          definition,
          dnd.get(userId) ?? DEFAULT_DO_NOT_DISTURB,
          now,
        );
      const push = wantsPush && !silenced;
      if (inApp || push) {
        decisions.set(userId, { inApp, push });
      }
    }
    return decisions;
  }

  /** Destinatarios que ya tienen un aviso con la misma clave dentro de la ventana (incluye borrados). */
  private async findDuplicatedRecipients(
    manager: EntityManager,
    userIds: readonly string[],
    dedupe: { key: string; windowSeconds: number },
    now: Date,
  ): Promise<Set<string>> {
    if (userIds.length === 0) {
      return new Set();
    }
    const since = new Date(now.getTime() - dedupe.windowSeconds * 1000);
    const rows = await manager
      .createQueryBuilder(Notification, 'n')
      .withDeleted()
      .select('DISTINCT n."recipientId"', 'recipientId')
      .where('n."recipientId" IN (:...userIds)', { userIds })
      .andWhere('n."dedupeKey" = :key', { key: dedupe.key })
      .andWhere('n."createdAt" > :since', { since })
      .getRawMany<{ recipientId: string }>();
    return new Set(rows.map((row) => row.recipientId));
  }

  private emitCreated(saved: readonly Notification[], now: Date): void {
    for (const row of saved) {
      try {
        const item = toNotificationItem(row, {
          viewerId: row.recipientId,
          names: new Map(),
          now,
        });
        this.gateway.sendToUser(
          row.recipientId,
          NOTIFICATION_SOCKET_EVENTS.created,
          {
            ...item,
            // Alias del contrato anterior (el frontend actual lee estos campos).
            timestamp: item.createdAt,
            data: { ...(item.data ?? {}), notificationId: row.id },
            serverNow: now.toISOString(),
          },
        );
      } catch (error) {
        this.logger.warn(
          `No se pudo emitir el aviso ${row.id} por socket: ${errorMessage(error)}`,
        );
      }
    }
  }

  private enqueuePush(
    definition: NotificationEventDefinition,
    input: NotifyInput,
    context: {
      saved: readonly Notification[];
      pushRecipients: ReadonlySet<string>;
      organizationId: string | null;
      expiresAt: Date | null;
      sharedTargetPath: string | null;
    },
  ): void {
    if (context.pushRecipients.size === 0) {
      return;
    }
    try {
      // Quien tiene la app VISIBLE en alguna conexión ya ve el pop-up dentro de
      // la app: no se le manda el aviso externo (sería un doble aviso). Lo
      // urgente se envía siempre (decisión de producto): el celular debe sonar
      // aunque haya una pestaña visible en otro equipo; el doble aviso se acepta.
      const urgent = isUrgentPush(definition);
      const external = [...context.pushRecipients].filter(
        (userId) => urgent || !this.gateway.hasVisibleConnection(userId),
      );
      if (external.length === 0) {
        return;
      }
      const rowByUser = new Map(
        context.saved.map((row) => [row.recipientId, row]),
      );
      const collapseKey =
        input.response?.ref?.id ?? input.dedupe?.key ?? randomUUID();
      const jobs: PushJob[] = external.map((userId) => {
        const row = rowByUser.get(userId);
        return {
          recipientId: userId,
          definition,
          notificationId: row?.id ?? null,
          organizationId: context.organizationId,
          // La ruta de la fila lleva su propio id cuando el evento lo pide.
          targetPath: row?.targetPath ?? context.sharedTargetPath,
          expiresAt: context.expiresAt,
          collapseKey,
          pushCopy: definition.senderPushCopy ? (input.pushCopy ?? null) : null,
        };
      });
      this.dispatcher.enqueue(jobs);
    } catch (error) {
      // El envío externo es mejor esfuerzo: jamás rompe el aviso ya guardado.
      this.logger.error(
        `No se pudo encolar el envío con la app cerrada de "${definition.key}": ${errorMessage(error)}`,
      );
    }
  }

  private async announceResolution(
    rows: ReadonlyArray<{ id: string; recipientId: string }>,
    outcome: {
      resolution: NotificationResolution;
      resolvedById?: string | null;
    },
    now: Date,
    markedRead: boolean,
  ): Promise<void> {
    if (rows.length === 0) {
      return;
    }
    const resolvedByName = outcome.resolvedById
      ? (await this.names.namesOf([outcome.resolvedById])).get(
          outcome.resolvedById,
        )
      : undefined;
    const patch: NotificationUpdatedPayload['patch'] = {
      status: outcome.resolution === 'expired' ? 'expired' : 'resolved',
      resolution: outcome.resolution,
      resolvedAt: now.toISOString(),
      resolvedBy:
        outcome.resolvedById && resolvedByName !== undefined
          ? { id: outcome.resolvedById, name: resolvedByName }
          : null,
      // Refleja lo escrito: `resolveByRef` marca leído (también al vencer);
      // el barrido de vencimiento no toca `read`.
      ...(markedRead ? { read: true, readAt: now.toISOString() } : {}),
    };
    const idsByUser = new Map<string, string[]>();
    for (const row of rows) {
      const list = idsByUser.get(row.recipientId) ?? [];
      list.push(row.id);
      idsByUser.set(row.recipientId, list);
    }
    for (const [userId, ids] of idsByUser) {
      this.emitUpdated(userId, {
        ids: ids.slice(0, MAX_IDS_IN_SOCKET_EVENT),
        patch,
      });
    }
    await this.emitCounters([...idsByUser.keys()]);
  }

  /** Evento `notification:updated` a todos los equipos del usuario. */
  emitUpdated(userId: string, payload: NotificationUpdatedPayload): void {
    try {
      this.gateway.sendToUser(userId, NOTIFICATION_SOCKET_EVENTS.updated, {
        ...payload,
        serverNow: new Date().toISOString(),
      } satisfies NotificationUpdatedPayload & WithServerNow);
    } catch (error) {
      this.logger.warn(
        `No se pudo emitir la actualización de avisos por socket: ${errorMessage(error)}`,
      );
    }
  }

  /** Contadores REALES (no los de las filas cargadas) a los usuarios indicados. */
  async emitCounters(userIds: readonly string[]): Promise<void> {
    const unique = [...new Set(userIds)];
    if (unique.length === 0) {
      return;
    }
    try {
      const counters = await this.countersOf(unique);
      const serverNow = new Date().toISOString();
      for (const userId of unique) {
        this.gateway.sendToUser(userId, NOTIFICATION_SOCKET_EVENTS.counters, {
          ...(counters.get(userId) ?? { unread: 0, pendingResponses: 0 }),
          serverNow,
        } satisfies NotificationCountersPayload & WithServerNow);
      }
    } catch (error) {
      this.logger.warn(
        `No se pudieron emitir los contadores de avisos: ${errorMessage(error)}`,
      );
    }
  }

  /** No leídos y pendientes de respuesta (vigentes) por usuario, en UNA consulta. */
  async countersOf(
    userIds: readonly string[],
  ): Promise<Map<string, NotificationCountersPayload>> {
    const rows = await this.notifications
      .createQueryBuilder('n')
      .select('n."recipientId"', 'recipientId')
      .addSelect(`COUNT(*) FILTER (WHERE n."read" = false)`, 'unread')
      .addSelect(
        `COUNT(*) FILTER (WHERE n."needsResponse" = true AND n."resolvedAt" IS NULL AND (n."expiresAt" IS NULL OR n."expiresAt" > now()))`,
        'pending',
      )
      .where('n."recipientId" IN (:...userIds)', { userIds })
      .groupBy('n."recipientId"')
      .getRawMany<{ recipientId: string; unread: string; pending: string }>();
    return new Map(
      rows.map((row) => [
        row.recipientId,
        {
          unread: Number(row.unread),
          pendingResponses: Number(row.pending),
        },
      ]),
    );
  }
}

/** Filas `{ id, recipientId }` del `RETURNING` de un UPDATE. */
function rawRows(raw: unknown): Array<{ id: string; recipientId: string }> {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter(
    (row): row is { id: string; recipientId: string } =>
      typeof row === 'object' &&
      row !== null &&
      typeof (row as { id?: unknown }).id === 'string' &&
      typeof (row as { recipientId?: unknown }).recipientId === 'string',
  );
}

/**
 * `data` listo para guardar: sin claves con valor indefinido y acotado en
 * tamaño. Lo que no cabe se descarta entero (con un log del llamador no hace
 * falta: es un error de programación, no de usuario).
 */
export function sanitizeData(
  data: NotificationData | undefined,
): NotificationData | null {
  if (!data) {
    return null;
  }
  const clean = JSON.parse(JSON.stringify(data)) as NotificationData;
  if (JSON.stringify(clean).length > MAX_DATA_JSON_LENGTH) {
    throw new Error('El "data" del aviso es demasiado grande');
  }
  return Object.keys(clean).length > 0 ? clean : null;
}
