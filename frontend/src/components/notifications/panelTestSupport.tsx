import { QueryClient } from '@tanstack/react-query'
import { vi } from 'vitest'
import type { NotificationItem } from '@/types/notifications'

/** Doble de la API de avisos compartido por las pruebas de la campana, el panel y la página. */
export const notificationsApi = {
  listNotifications: vi.fn(),
  getNotificationSummary: vi.fn(),
  getNotification: vi.fn(),
  markNotificationsAsRead: vi.fn(),
  markAllNotificationsAsRead: vi.fn(),
  deleteNotification: vi.fn(),
  restoreNotification: vi.fn(),
  deleteAllNotifications: vi.fn(),
  getAvailableTopics: vi.fn(),
}

export function newTestClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false }, mutations: { retry: false } } })
}

export interface ListResponseOverrides {
  total?: number
  unreadCount?: number
  pendingResponseCount?: number
  nextCursor?: string | null
  hasMore?: boolean
}

/** Respuesta de `GET /notifications`. */
export function listResponse(notifications: NotificationItem[], overrides: ListResponseOverrides = {}) {
  return {
    notifications,
    total: notifications.length,
    unreadCount: notifications.filter((item) => !item.read).length,
    pendingResponseCount: 0,
    nextCursor: null,
    hasMore: false,
    ...overrides,
  }
}

/**
 * La lista responde según el filtro pedido: `needsResponse` devuelve las pendientes y el resto, lo demás.
 */
export function serveNotifications(all: NotificationItem[], summary = { unread: 0, pendingResponses: 0 }) {
  notificationsApi.getNotificationSummary.mockResolvedValue(summary)
  notificationsApi.getAvailableTopics.mockResolvedValue([])
  notificationsApi.listNotifications.mockImplementation((params: { needsResponse?: boolean; unread?: boolean; topic?: string; q?: string } = {}) => {
    let items = all
    if (params.needsResponse) items = items.filter((item) => item.needsResponse && item.status === 'pending')
    if (params.unread) items = items.filter((item) => !item.read)
    if (params.topic) items = items.filter((item) => item.topic === params.topic)
    if (params.q) items = items.filter((item) => `${item.title} ${item.message}`.toLowerCase().includes(String(params.q).toLowerCase()))
    return Promise.resolve(listResponse(items))
  })
}
