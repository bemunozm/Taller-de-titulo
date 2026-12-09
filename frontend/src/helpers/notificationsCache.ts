import type { InfiniteData, QueryClient, QueryKey } from '@tanstack/react-query'
import type { NotificationFilter } from '@/helpers/notifications'
import { effectiveStatus, isActionable } from '@/helpers/notifications'
import type {
  NotificationDetail,
  NotificationItem,
  NotificationPatch,
  NotificationsPage,
  NotificationSummary,
  NotificationTopic,
} from '@/types/notifications'

/** Filtros de una lista (forman parte de la clave de la consulta). */
export interface NotificationListFilters {
  filter: NotificationFilter
  topic: NotificationTopic | null
  q: string
  pageSize: number
}

/**
 * Claves de TanStack Query del centro de avisos. Todas cuelgan de
 * `['notifications', userId]`: una sesión nueva nunca ve la caché de otra.
 */
export const notificationKeys = {
  all: (userId: string | undefined) => ['notifications', userId] as const,
  summary: (userId: string | undefined) => ['notifications', userId, 'summary'] as const,
  pending: (userId: string | undefined) => ['notifications', userId, 'pending'] as const,
  lists: (userId: string | undefined) => ['notifications', userId, 'list'] as const,
  list: (userId: string | undefined, filters: NotificationListFilters) =>
    ['notifications', userId, 'list', filters] as const,
  detail: (userId: string | undefined, id: string) => ['notifications', userId, 'detail', id] as const,
  fresh: (userId: string | undefined) => ['notifications', userId, 'fresh'] as const,
}

export type ListData = InfiniteData<NotificationsPage, string | null>
export type NotificationsSnapshot = ReadonlyArray<readonly [QueryKey, unknown]>

type CacheKind = 'summary' | 'pending' | 'list' | 'detail' | 'fresh'

function kindOf(key: QueryKey): CacheKind | null {
  const kind = key[2]
  return kind === 'summary' || kind === 'pending' || kind === 'list' || kind === 'detail' || kind === 'fresh' ? kind : null
}

/** Aplica un cambio parcial a un aviso (nunca `deleted`: eso lo decide el llamador). */
export function patchItem<T extends NotificationItem>(item: T, patch: NotificationPatch, userId: string | undefined): T {
  const next: T = { ...item }
  if (patch.read !== undefined) next.read = patch.read
  if (patch.readAt !== undefined) next.readAt = patch.readAt
  if (patch.status !== undefined) next.status = patch.status
  if (patch.resolution !== undefined) next.resolution = patch.resolution
  if (patch.resolvedAt !== undefined) next.resolvedAt = patch.resolvedAt
  if (patch.resolvedBy !== undefined) {
    next.resolvedBy = patch.resolvedBy
    next.resolvedByMe = patch.resolvedBy !== null && patch.resolvedBy.id === userId
  }
  return next
}

function patchItems(
  items: NotificationItem[],
  ids: ReadonlySet<string>,
  patch: NotificationPatch,
  userId: string | undefined,
): NotificationItem[] {
  if (patch.deleted === true) return items.filter((item) => !ids.has(item.id))
  return items.map((item) => (ids.has(item.id) ? patchItem(item, patch, userId) : item))
}

function patchList(data: ListData, ids: ReadonlySet<string>, patch: NotificationPatch, userId: string | undefined): ListData {
  return {
    ...data,
    pages: data.pages.map((page) => {
      const notifications = patchItems(page.notifications, ids, patch, userId)
      const removed = page.notifications.length - notifications.length
      return { ...page, notifications, total: Math.max(0, page.total - removed) }
    }),
  }
}

/** Aplica un `notification:updated` (o un cambio optimista) a toda la caché del usuario. */
export function applyNotificationPatch(
  queryClient: QueryClient,
  userId: string | undefined,
  idList: ReadonlyArray<string>,
  patch: NotificationPatch,
): void {
  const ids = new Set(idList)
  queryClient.setQueriesData<ListData>({ queryKey: notificationKeys.lists(userId) }, (data) =>
    data ? patchList(data, ids, patch, userId) : data,
  )
  queryClient.setQueryData<NotificationItem[]>(notificationKeys.pending(userId), (items) =>
    items ? patchItems(items, ids, patch, userId) : items,
  )
  for (const id of ids) {
    queryClient.setQueryData<NotificationDetail>(notificationKeys.detail(userId, id), (detail) =>
      detail && patch.deleted !== true ? patchItem(detail, patch, userId) : detail,
    )
  }
  // Un aviso restaurado desde otro equipo vuelve a la lista: se pide de nuevo.
  if (patch.deleted === false) {
    void queryClient.invalidateQueries({ queryKey: notificationKeys.lists(userId) })
    void queryClient.invalidateQueries({ queryKey: notificationKeys.pending(userId) })
  }
}

/** Foto de toda la caché de avisos, para revertir un cambio optimista que falló. */
export function snapshotNotifications(queryClient: QueryClient, userId: string | undefined): NotificationsSnapshot {
  return queryClient.getQueriesData<unknown>({ queryKey: notificationKeys.all(userId) })
}

export function restoreNotifications(queryClient: QueryClient, snapshot: NotificationsSnapshot): void {
  for (const [key, data] of snapshot) queryClient.setQueryData(key, data)
}

function knownItems(queryClient: QueryClient, userId: string | undefined): Map<string, NotificationItem> {
  const known = new Map<string, NotificationItem>()
  for (const [key, data] of queryClient.getQueriesData<unknown>({ queryKey: notificationKeys.all(userId) })) {
    const kind = kindOf(key)
    if (kind === 'list' && data) {
      for (const page of (data as ListData).pages) for (const item of page.notifications) known.set(item.id, item)
    } else if (kind === 'pending' && Array.isArray(data)) {
      for (const item of data as NotificationItem[]) known.set(item.id, item)
    } else if (kind === 'detail' && data) {
      const item = data as NotificationDetail
      known.set(item.id, item)
    }
  }
  return known
}

/** Cuántos de esos avisos se sabe (por la caché) que estaban sin leer. */
export function countKnownUnread(queryClient: QueryClient, userId: string | undefined, ids: ReadonlyArray<string>): number {
  const known = knownItems(queryClient, userId)
  return ids.filter((id) => known.get(id)?.read === false).length
}

export function setSummary(
  queryClient: QueryClient,
  userId: string | undefined,
  update: (summary: NotificationSummary) => NotificationSummary,
): void {
  queryClient.setQueryData<NotificationSummary>(notificationKeys.summary(userId), (summary) =>
    summary ? update(summary) : summary,
  )
}

/** Orden de "Esperan tu respuesta": primero lo vigente, lo que vence antes arriba; después lo ya resuelto. */
export function sortResponses(items: ReadonlyArray<NotificationItem>, nowMs: number): NotificationItem[] {
  const rank = (item: NotificationItem) => (isActionable(item, nowMs) ? 0 : 1)
  const expiry = (item: NotificationItem) => (item.expiresAt ? Date.parse(item.expiresAt) : Number.MAX_SAFE_INTEGER)
  return [...items].sort(
    (a, b) => rank(a) - rank(b) || expiry(a) - expiry(b) || Date.parse(b.createdAt) - Date.parse(a.createdAt),
  )
}

/**
 * Une lo que dice el servidor (solo vigentes) con lo que la persona estaba viendo: una tarjeta que
 * se resolvió o venció mientras miraba se queda, con su resultado, hasta que cierre el panel.
 */
export function mergePendingResponses(
  fresh: ReadonlyArray<NotificationItem>,
  previous: ReadonlyArray<NotificationItem> | undefined,
  nowMs: number,
): NotificationItem[] {
  const freshIds = new Set(fresh.map((item) => item.id))
  const kept: NotificationItem[] = []
  for (const item of previous ?? []) {
    if (freshIds.has(item.id)) continue
    const status = effectiveStatus(item, nowMs)
    if (status === 'pending') continue
    kept.push(status === 'expired' && item.status === 'pending' ? { ...item, status: 'expired', resolution: 'expired' } : item)
  }
  return sortResponses([...fresh, ...kept], nowMs)
}

/** Saca de "Esperan tu respuesta" lo que ya terminó (al cerrar el panel o salir de la página). */
export function dropSettledResponses(queryClient: QueryClient, userId: string | undefined, nowMs: number): void {
  queryClient.setQueryData<NotificationItem[]>(notificationKeys.pending(userId), (items) => {
    if (!items) return items
    const active = items.filter((item) => isActionable(item, nowMs))
    return active.length === items.length ? items : active
  })
}

/** Aviso nuevo que la lista abierta todavía no muestra (el banner "1 aviso nuevo"). */
export interface FreshEntry {
  id: string
  topic: NotificationTopic
}

/** Un aviso nuevo del socket: entra a "Esperan tu respuesta" si pide respuesta; si no, queda como "nuevo". */
export function insertNewItem(queryClient: QueryClient, userId: string | undefined, item: NotificationItem): void {
  if (item.needsResponse && item.status === 'pending') {
    queryClient.setQueryData<NotificationItem[]>(notificationKeys.pending(userId), (items) => {
      if (!items) return items
      return [item, ...items.filter((existing) => existing.id !== item.id)]
    })
    return
  }
  queryClient.setQueryData<FreshEntry[]>(notificationKeys.fresh(userId), (entries) =>
    entries?.some((entry) => entry.id === item.id) ? entries : [...(entries ?? []), { id: item.id, topic: item.topic }],
  )
}

export function clearFresh(queryClient: QueryClient, userId: string | undefined): void {
  queryClient.setQueryData<FreshEntry[]>(notificationKeys.fresh(userId), [])
}

/** Ids de todos los avisos que la caché conoce, con su estado de lectura y de respuesta. */
export function listKnownItems(queryClient: QueryClient, userId: string | undefined): NotificationItem[] {
  return [...knownItems(queryClient, userId).values()]
}
