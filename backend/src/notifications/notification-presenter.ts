import {
  findEventDefinition,
  type NotificationTopic,
  type NotificationUrgency,
} from './catalog/notification-catalog';
import type {
  Notification,
  NotificationData,
  NotificationPriority,
  NotificationResolution,
  NotificationType,
} from './entities/notification.entity';

/**
 * Estado de un aviso que pide respuesta:
 *  - `pending`: vigente, hay que responder;
 *  - `resolved`: alguien respondió (para todos los destinatarios);
 *  - `expired`: venció la espera sin respuesta.
 * `null` en los avisos que no piden respuesta.
 */
export type NotificationStatus = 'pending' | 'resolved' | 'expired';

export interface ResolvedByView {
  id: string;
  name: string;
}

/** Aviso tal como lo entregan `GET /notifications` y el evento de socket `notification`. */
export interface NotificationItem {
  id: string;
  eventKey: string;
  topic: NotificationTopic;
  urgency: NotificationUrgency;
  /** Tipo legado (enum de Postgres), para el frontend actual. */
  type: NotificationType;
  priority: NotificationPriority;
  title: string;
  message: string;
  createdAt: string;
  read: boolean;
  readAt: string | null;
  /** Ruta interna de la app a la que lleva el aviso. */
  targetPath: string | null;
  data: NotificationData | null;
  needsResponse: boolean;
  status: NotificationStatus | null;
  expiresAt: string | null;
  resolution: NotificationResolution | null;
  resolvedAt: string | null;
  resolvedBy: ResolvedByView | null;
  /** La respuesta la dio el propio usuario que consulta. */
  resolvedByMe: boolean;
  /** Compatibilidad con el frontend actual: `status === 'pending'`. */
  requiresAction: boolean;
  /** Compatibilidad con el frontend actual: alguien ya respondió. */
  actionTaken: boolean;
}

/** Estado de un aviso que pide respuesta, derivado de las columnas y la hora. */
export function statusOf(
  row: Pick<
    Notification,
    'needsResponse' | 'resolvedAt' | 'resolution' | 'expiresAt'
  >,
  now: Date,
): NotificationStatus | null {
  if (!row.needsResponse) {
    return null;
  }
  if (row.resolvedAt) {
    return row.resolution === 'expired' ? 'expired' : 'resolved';
  }
  if (row.expiresAt && row.expiresAt.getTime() <= now.getTime()) {
    return 'expired';
  }
  return 'pending';
}

export interface PresentContext {
  /** Usuario que consulta (para `resolvedByMe`). */
  viewerId: string;
  /** Nombres de quienes respondieron, por id. */
  names: ReadonlyMap<string, string>;
  now: Date;
}

export function toNotificationItem(
  row: Notification,
  context: PresentContext,
): NotificationItem {
  const definition = findEventDefinition(row.eventKey);
  const status = statusOf(row, context.now);
  const resolvedById = row.resolvedById;
  const expiredWithoutAnswer = status === 'expired';
  return {
    id: row.id,
    eventKey: row.eventKey ?? 'system.test',
    topic: definition?.topic ?? 'system',
    urgency: definition?.urgency ?? 'info',
    type: row.type,
    priority: row.priority,
    title: row.title,
    message: row.message,
    createdAt: row.createdAt.toISOString(),
    read: row.read,
    readAt: row.readAt?.toISOString() ?? null,
    targetPath: row.targetPath,
    data: withLegacyResponseFields(row, status),
    needsResponse: row.needsResponse,
    status,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    resolution:
      expiredWithoutAnswer && !row.resolution ? 'expired' : row.resolution,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    resolvedBy:
      resolvedById && context.names.has(resolvedById)
        ? { id: resolvedById, name: context.names.get(resolvedById) ?? '' }
        : null,
    resolvedByMe: resolvedById !== null && resolvedById === context.viewerId,
    requiresAction: status === 'pending',
    actionTaken: row.resolvedAt !== null,
  };
}

/**
 * Alias de compatibilidad para el frontend actual, que lee `data.requiresAction`
 * y `data.expiresAt` de los avisos que piden respuesta. Se DERIVAN de las
 * columnas al presentar (la fuente de verdad); no se guardan en `data`.
 * @deprecated el frontend nuevo usa `status` y `expiresAt` del aviso.
 */
function withLegacyResponseFields(
  row: Pick<Notification, 'data' | 'needsResponse' | 'expiresAt'>,
  status: NotificationStatus | null,
): NotificationData | null {
  if (!row.needsResponse) {
    return row.data;
  }
  return {
    ...(row.data ?? {}),
    requiresAction: status === 'pending',
    expiresAt: row.expiresAt?.toISOString() ?? null,
  };
}
