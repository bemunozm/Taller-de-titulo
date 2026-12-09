import api from '@/lib/axios'
import { toApiError } from '@/helpers/httpErrors'
import { syncServerClockFrom } from '@/helpers/serverClock'
import {
  NOTIFICATION_TOPICS,
  parseNotificationDetail,
  parseNotificationItem,
  parseNotificationSummary,
  parseNotificationsPage,
  type NotificationDetail,
  type NotificationItem,
  type NotificationSummary,
  type NotificationsPage,
  type NotificationTopic,
} from '@/types/notifications'

export interface ListNotificationsParams {
  /** Solo no leídos. */
  unread?: boolean
  /** Solo los que piden respuesta y siguen vigentes. */
  needsResponse?: boolean
  topic?: NotificationTopic
  q?: string
  cursor?: string | null
  limit?: number
}

const LOAD_ERROR = 'No pudimos cargar tus avisos'

function listQuery(params: ListNotificationsParams): Record<string, string | number> {
  const query: Record<string, string | number> = {}
  if (params.unread) query.unread = 'true'
  if (params.needsResponse) query.needsResponse = 'true'
  if (params.topic) query.topic = params.topic
  const text = params.q?.trim()
  if (text) query.q = text.slice(0, 100)
  if (params.cursor) query.cursor = params.cursor
  if (params.limit) query.limit = Math.min(100, params.limit)
  return query
}

export async function listNotifications(params: ListNotificationsParams = {}): Promise<NotificationsPage> {
  try {
    const { data } = await api.get<unknown>('/notifications', { params: listQuery(params) })
    syncServerClockFrom(data)
    return parseNotificationsPage(data)
  } catch (error) {
    throw toApiError(error, LOAD_ERROR)
  }
}

/** Contadores reales del servidor (la insignia de la campana). */
export async function getNotificationSummary(): Promise<NotificationSummary> {
  try {
    const { data } = await api.get<unknown>('/notifications/summary')
    syncServerClockFrom(data)
    return parseNotificationSummary(data)
  } catch (error) {
    throw toApiError(error, LOAD_ERROR)
  }
}

export async function getNotification(id: string): Promise<NotificationDetail> {
  try {
    const { data } = await api.get<unknown>(`/notifications/${id}`)
    syncServerClockFrom(data)
    const detail = parseNotificationDetail(data)
    if (!detail) throw new Error('Aviso inválido')
    return detail
  } catch (error) {
    throw toApiError(error, 'No pudimos abrir el aviso', { 404: 'Ese aviso ya no existe o no es tuyo.' })
  }
}

/** Marca como leídos hasta 100 avisos. Devuelve cuántos cambió el servidor. */
export async function markNotificationsAsRead(notificationIds: string[]): Promise<number> {
  try {
    const { data } = await api.post<unknown>('/notifications/mark-as-read', { notificationIds })
    return readCount(data, 'updated', notificationIds.length)
  } catch (error) {
    throw toApiError(error, 'No pudimos marcar el aviso como leído')
  }
}

export async function markAllNotificationsAsRead(): Promise<number> {
  try {
    const { data } = await api.post<unknown>('/notifications/mark-all-as-read')
    return readCount(data, 'updated', 0)
  } catch (error) {
    throw toApiError(error, 'No pudimos marcar los avisos como leídos')
  }
}

export async function deleteNotification(id: string): Promise<void> {
  try {
    await api.delete(`/notifications/${id}`)
  } catch (error) {
    throw toApiError(error, 'No pudimos eliminar el aviso')
  }
}

/** Deshace un borrado (hasta 15 minutos después). */
export async function restoreNotification(id: string): Promise<NotificationItem | null> {
  try {
    const { data } = await api.post<unknown>(`/notifications/${id}/restore`)
    syncServerClockFrom(data)
    return parseNotificationItem(data)
  } catch (error) {
    throw toApiError(error, 'No pudimos deshacer la eliminación', {
      400: 'Pasó demasiado tiempo para deshacer la eliminación.',
    })
  }
}

/** Elimina todos los avisos salvo los que siguen esperando respuesta. Devuelve cuántos. */
export async function deleteAllNotifications(): Promise<number> {
  try {
    const { data } = await api.post<unknown>('/notifications/delete-all')
    return readCount(data, 'deleted', 0)
  } catch (error) {
    throw toApiError(error, 'No pudimos eliminar los avisos')
  }
}

export interface SendTestNotificationOptions {
  requiresAction?: boolean
  priority?: 'low' | 'normal' | 'high' | 'urgent'
}

/** Aviso de prueba para uno mismo (exige `notifications.create`). */
export async function sendTestNotification(options: SendTestNotificationOptions = {}): Promise<void> {
  try {
    await api.post('/notifications/test', options)
  } catch (error) {
    throw toApiError(error, 'No pudimos enviar el aviso de prueba', {
      403: 'Tu cuenta no puede enviar avisos de prueba.',
    })
  }
}

/** Temas que le corresponden a la persona (los de sus avisos posibles); vacío si no se pudo saber. */
export async function getAvailableTopics(): Promise<NotificationTopic[]> {
  try {
    const { data } = await api.get<unknown>('/notifications/preferences')
    const rawTopics: unknown =
      typeof data === 'object' && data !== null ? (data as Record<string, unknown>).topics : undefined
    if (!Array.isArray(rawTopics)) return []
    const found = new Set<string>()
    for (const entry of rawTopics) {
      if (typeof entry === 'object' && entry !== null && typeof (entry as Record<string, unknown>).id === 'string') {
        found.add((entry as Record<string, string>).id)
      }
    }
    return NOTIFICATION_TOPICS.filter((topic) => found.has(topic))
  } catch {
    return []
  }
}

function readCount(data: unknown, key: string, fallback: number): number {
  if (typeof data === 'object' && data !== null) {
    const value = (data as Record<string, unknown>)[key]
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  return fallback
}
