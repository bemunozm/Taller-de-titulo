import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Brackets,
  IsNull,
  Not,
  type SelectQueryBuilder,
  Repository,
} from 'typeorm';
import { containsPattern } from '../common/utils/like-pattern.util';
import { eventKeysOfTopic } from './catalog/notification-catalog';
import {
  DEFAULT_NOTIFICATIONS_PAGE_SIZE,
  type GetNotificationsDto,
} from './dto/get-notifications.dto';
import { Notification } from './entities/notification.entity';
import {
  NotificationsService,
  type NotificationCountersPayload,
  type WithServerNow,
} from './notifications.service';
import {
  toNotificationItem,
  type NotificationItem,
} from './notification-presenter';
import { UserNamesLookup } from './user-names.lookup';

/** Cuánto tiempo después de borrar un aviso se puede deshacer. */
export const RESTORE_WINDOW_MINUTES = 15;

/** Tope de nombres que se listan en "también lo recibieron". */
const MAX_RECIPIENT_NAMES = 50;

export interface NotificationListResult extends WithServerNow {
  notifications: NotificationItem[];
  /** Total que cumple los filtros (sin paginar). */
  total: number;
  /** No leídos REALES del usuario (no solo los de esta página). */
  unreadCount: number;
  /** Avisos que piden respuesta y siguen pendientes (vigentes). */
  pendingResponseCount: number;
  /** Cursor de la página siguiente; `null` si no hay más. */
  nextCursor: string | null;
  hasMore: boolean;
}

export interface NotificationDetail extends NotificationItem, WithServerNow {
  /** Otras personas que recibieron el mismo aviso. */
  alsoReceivedBy: {
    count: number;
    /** Solo con permiso de administración; si no, `null`. */
    people: Array<{ id: string; name: string }> | null;
  };
}

interface Cursor {
  createdAt: Date;
  id: string;
}

const CURSOR_PATTERN =
  /^(\d{4}-\d{2}-\d{2}T[\d:.]{8,12}Z)\|([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/**
 * `createdAt` tiene precisión de microsegundos en Postgres y una fecha de JS
 * solo de milisegundos. Para que el cursor no se salte filas, el orden y la
 * comparación usan SIEMPRE el valor truncado a milisegundos (ver
 * `CREATED_AT_MS_SQL`): lo que codifica el cursor es exactamente lo que ordena
 * la consulta.
 */
const CREATED_AT_MS_SQL = `date_trunc('milliseconds', n."createdAt")`;

export function encodeCursor(
  row: Pick<Notification, 'createdAt' | 'id'>,
): string {
  return Buffer.from(`${row.createdAt.toISOString()}|${row.id}`).toString(
    'base64url',
  );
}

export function decodeCursor(raw: string): Cursor {
  const invalid = new BadRequestException('El cursor no es válido');
  if (!/^[A-Za-z0-9_-]{20,120}$/.test(raw)) {
    throw invalid;
  }
  const match = CURSOR_PATTERN.exec(
    Buffer.from(raw, 'base64url').toString('utf8'),
  );
  if (!match) {
    throw invalid;
  }
  const createdAt = new Date(match[1]);
  if (Number.isNaN(createdAt.getTime())) {
    throw invalid;
  }
  return { createdAt, id: match[2] };
}

/** Condición SQL de "pide respuesta y sigue pendiente (vigente)". */
const PENDING_SQL =
  'n."needsResponse" = true AND n."resolvedAt" IS NULL AND (n."expiresAt" IS NULL OR n."expiresAt" > :now)';

/**
 * Lado de LECTURA y de acciones del usuario sobre SUS avisos: lista paginada,
 * contadores reales, detalle, leer, borrar y restaurar. Todo se acota a
 * `recipientId = <usuario de la sesión>`: nadie ve ni toca avisos ajenos.
 */
@Injectable()
export class NotificationsQueryService {
  constructor(
    @InjectRepository(Notification)
    private readonly notifications: Repository<Notification>,
    private readonly writer: NotificationsService,
    private readonly names: UserNamesLookup,
  ) {}

  async list(
    userId: string,
    dto: GetNotificationsDto,
  ): Promise<NotificationListResult> {
    const now = new Date();
    const limit = dto.limit ?? DEFAULT_NOTIFICATIONS_PAGE_SIZE;

    const filtered = this.filteredQuery(userId, dto, now);
    const total = await filtered.clone().getCount();

    const pageQuery = filtered
      .clone()
      .addSelect(CREATED_AT_MS_SQL, 'createdAtMs')
      .orderBy('"createdAtMs"', 'DESC')
      .addOrderBy('n.id', 'DESC');
    if (dto.cursor) {
      const cursor = decodeCursor(dto.cursor);
      pageQuery.andWhere(
        `(${CREATED_AT_MS_SQL}, n.id) < (:cursorAt::timestamptz, :cursorId::uuid)`,
        { cursorAt: cursor.createdAt, cursorId: cursor.id },
      );
    } else if (dto.page && dto.page > 1) {
      pageQuery.offset((dto.page - 1) * limit);
    }
    // Una fila de más para saber si hay otra página.
    const rows = await pageQuery.limit(limit + 1).getMany();
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;

    const [counters, names] = await Promise.all([
      this.writer.countersOf([userId]),
      this.names.namesOf(
        page.flatMap((row) => (row.resolvedById ? [row.resolvedById] : [])),
      ),
    ]);
    const { unread, pendingResponses } = counters.get(userId) ?? {
      unread: 0,
      pendingResponses: 0,
    };

    return {
      notifications: page.map((row) =>
        toNotificationItem(row, { viewerId: userId, names, now }),
      ),
      total,
      unreadCount: unread,
      pendingResponseCount: pendingResponses,
      nextCursor: hasMore ? encodeCursor(page[page.length - 1]) : null,
      hasMore,
      serverNow: now.toISOString(),
    };
  }

  /** Contadores reales (no leídos y pendientes de respuesta) y la hora del servidor. */
  async summary(
    userId: string,
  ): Promise<NotificationCountersPayload & WithServerNow> {
    const counters = await this.writer.countersOf([userId]);
    return {
      ...(counters.get(userId) ?? { unread: 0, pendingResponses: 0 }),
      serverNow: new Date().toISOString(),
    };
  }

  /**
   * Un aviso propio, con cuántas personas más lo recibieron. Los nombres solo
   * los ve quien tiene permiso de administración (`canSeeRecipients`).
   */
  async detail(
    userId: string,
    id: string,
    canSeeRecipients: boolean,
  ): Promise<NotificationDetail> {
    const row = await this.notifications.findOne({
      where: { id, recipientId: userId },
    });
    if (!row) {
      throw new NotFoundException('Aviso no encontrado');
    }
    const now = new Date();
    const others = row.groupId
      ? await this.notifications
          .createQueryBuilder('n')
          .withDeleted()
          .select('n."recipientId"', 'recipientId')
          .where('n."groupId" = :groupId', { groupId: row.groupId })
          .andWhere('n.id <> :id', { id: row.id })
          .getRawMany<{ recipientId: string }>()
      : [];
    const otherIds = others.map((other) => other.recipientId);

    const peopleNames = canSeeRecipients
      ? await this.names.namesOf(otherIds.slice(0, MAX_RECIPIENT_NAMES))
      : new Map<string, string>();
    const resolverNames = row.resolvedById
      ? await this.names.namesOf([row.resolvedById])
      : new Map<string, string>();

    return {
      ...toNotificationItem(row, {
        viewerId: userId,
        names: resolverNames,
        now,
      }),
      alsoReceivedBy: {
        count: otherIds.length,
        people: canSeeRecipients
          ? otherIds.slice(0, MAX_RECIPIENT_NAMES).map((otherId) => ({
              id: otherId,
              name: peopleNames.get(otherId) ?? '',
            }))
          : null,
      },
      serverNow: now.toISOString(),
    };
  }

  /** Marca como leídos los avisos propios indicados (los ajenos se ignoran). */
  async markAsRead(userId: string, ids: readonly string[]): Promise<number> {
    const now = new Date();
    const result = await this.notifications
      .createQueryBuilder()
      .update(Notification)
      .set({ read: true, readAt: now })
      .where('"recipientId" = :userId', { userId })
      .andWhere('"id" IN (:...ids)', { ids: [...ids] })
      .andWhere('"read" = false')
      .returning(['id'])
      .execute();
    const changed = idsOf(result.raw);
    this.announce(userId, changed, { read: true, readAt: now.toISOString() });
    await this.writer.emitCounters([userId]);
    return changed.length;
  }

  async markAllAsRead(userId: string): Promise<number> {
    const now = new Date();
    const result = await this.notifications
      .createQueryBuilder()
      .update(Notification)
      .set({ read: true, readAt: now })
      .where('"recipientId" = :userId', { userId })
      .andWhere('"read" = false')
      .andWhere('"deletedAt" IS NULL')
      .returning(['id'])
      .execute();
    const changed = idsOf(result.raw);
    this.announce(userId, changed, { read: true, readAt: now.toISOString() });
    await this.writer.emitCounters([userId]);
    return changed.length;
  }

  /** Borrado lógico de UN aviso propio (se puede deshacer con `restore`). */
  async remove(userId: string, id: string): Promise<void> {
    const result = await this.notifications.softDelete({
      id,
      recipientId: userId,
      deletedAt: IsNull(),
    });
    if (!result.affected) {
      throw new NotFoundException('Aviso no encontrado');
    }
    this.announce(userId, [id], { deleted: true });
    await this.writer.emitCounters([userId]);
  }

  /**
   * Deshace el borrado de un aviso propio, hasta `RESTORE_WINDOW_MINUTES`
   * después de borrarlo. 404 si no existe, no es del usuario o no está
   * borrado; 400 si ya pasó la ventana.
   */
  async restore(
    userId: string,
    id: string,
  ): Promise<NotificationItem & WithServerNow> {
    const row = await this.notifications.findOne({
      where: { id, recipientId: userId, deletedAt: Not(IsNull()) },
      withDeleted: true,
    });
    if (!row || !row.deletedAt) {
      throw new NotFoundException('Aviso no encontrado');
    }
    const limit = Date.now() - RESTORE_WINDOW_MINUTES * 60_000;
    if (row.deletedAt.getTime() < limit) {
      throw new BadRequestException(
        `Solo se puede deshacer el borrado durante los ${RESTORE_WINDOW_MINUTES} minutos siguientes`,
      );
    }
    await this.notifications.restore({ id: row.id, recipientId: userId });
    const restored = await this.notifications.findOneOrFail({
      where: { id: row.id },
    });
    this.announce(userId, [id], { deleted: false });
    await this.writer.emitCounters([userId]);
    const names = restored.resolvedById
      ? await this.names.namesOf([restored.resolvedById])
      : new Map<string, string>();
    const now = new Date();
    return {
      ...toNotificationItem(restored, { viewerId: userId, names, now }),
      serverNow: now.toISOString(),
    };
  }

  /**
   * Borrado lógico de todos los avisos del usuario, SALVO los que piden
   * respuesta y siguen pendientes (borrarlos de la vista dejaría una decisión
   * escondida mientras todavía vale).
   */
  async removeAll(userId: string): Promise<number> {
    const now = new Date();
    const result = await this.notifications
      .createQueryBuilder()
      .softDelete()
      .from(Notification)
      .where('"recipientId" = :userId', { userId })
      .andWhere('"deletedAt" IS NULL')
      .andWhere(
        new Brackets((qb) =>
          qb
            .where('"needsResponse" = false')
            .orWhere('"resolvedAt" IS NOT NULL')
            .orWhere('("expiresAt" IS NOT NULL AND "expiresAt" <= :now)', {
              now,
            }),
        ),
      )
      .returning(['id'])
      .execute();
    const changed = idsOf(result.raw);
    this.announce(userId, changed, { deleted: true });
    await this.writer.emitCounters([userId]);
    return changed.length;
  }

  /** Borrado lógico de los avisos LEÍDOS con más de `daysOld` días. */
  async removeOld(userId: string, daysOld: number): Promise<number> {
    const cutoff = new Date(Date.now() - daysOld * 24 * 60 * 60 * 1000);
    const result = await this.notifications
      .createQueryBuilder()
      .softDelete()
      .from(Notification)
      .where('"recipientId" = :userId', { userId })
      .andWhere('"deletedAt" IS NULL')
      .andWhere('"read" = true')
      .andWhere('"createdAt" < :cutoff', { cutoff })
      .returning(['id'])
      .execute();
    const changed = idsOf(result.raw);
    this.announce(userId, changed, { deleted: true });
    return changed.length;
  }

  private announce(
    userId: string,
    ids: readonly string[],
    patch: Parameters<NotificationsService['emitUpdated']>[1]['patch'],
  ): void {
    if (ids.length === 0) {
      return;
    }
    this.writer.emitUpdated(userId, { ids: ids.slice(0, 200), patch });
  }

  private filteredQuery(
    userId: string,
    dto: GetNotificationsDto,
    now: Date,
  ): SelectQueryBuilder<Notification> {
    const query = this.notifications
      .createQueryBuilder('n')
      .where('n."recipientId" = :userId', { userId });

    if (dto.unread !== undefined) {
      query.andWhere('n."read" = :unreadRead', { unreadRead: !dto.unread });
    } else if (dto.read !== undefined) {
      query.andWhere('n."read" = :read', { read: dto.read });
    }
    if (dto.needsResponse === true) {
      query.andWhere(PENDING_SQL, { now });
    } else if (dto.needsResponse === false) {
      query.andWhere('n."needsResponse" = false');
    }
    if (dto.topic) {
      query.andWhere('n."eventKey" IN (:...topicKeys)', {
        topicKeys: eventKeysOfTopic(dto.topic),
      });
    }
    if (dto.type) {
      query.andWhere('n."type" = :type', { type: dto.type });
    }
    const pattern = containsPattern(dto.q);
    if (pattern) {
      query.andWhere(
        new Brackets((qb) =>
          qb
            .where('n."title" ILIKE :pattern', { pattern })
            .orWhere('n."message" ILIKE :pattern', { pattern }),
        ),
      );
    }
    return query;
  }
}

function idsOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.flatMap((row: unknown) =>
    typeof row === 'object' &&
    row !== null &&
    typeof (row as { id?: unknown }).id === 'string'
      ? [(row as { id: string }).id]
      : [],
  );
}
