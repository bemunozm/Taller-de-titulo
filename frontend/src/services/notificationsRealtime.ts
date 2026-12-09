import type { QueryClient } from '@tanstack/react-query'
import {
  applyNotificationPatch,
  insertNewItem,
  notificationKeys,
} from '@/helpers/notificationsCache'
import { syncServerClockFrom } from '@/helpers/serverClock'
import { webSocketService } from '@/services/WebSocketService'
import {
  parseNotificationCounters,
  parseNotificationItem,
  parseNotificationUpdate,
  type NotificationItem,
} from '@/types/notifications'

/** Cuánto se espera `notification:counters` tras un aviso nuevo antes de pedir los contadores por HTTP. */
export const COUNTERS_GRACE_MS = 2000

export interface NotificationsRealtimeOptions {
  queryClient: QueryClient
  userId: string
  /** Llegó un aviso nuevo y válido (para el aviso flotante). */
  onNewItem?: (item: NotificationItem) => void
}

/**
 * Mantiene la caché de avisos al día con los eventos del socket: `notification` (aviso nuevo),
 * `notification:updated` (leído, resuelto, vencido, eliminado) y `notification:counters` (contadores
 * reales). Un evento que no se entiende no se ignora: se vuelve a pedir lo del servidor. Al
 * recuperar la conexión también, porque pudo perderse algo mientras estuvo caída.
 */
export function startNotificationsRealtime({ queryClient, userId, onNewItem }: NotificationsRealtimeOptions): () => void {
  const refetchAll = () => void queryClient.invalidateQueries({ queryKey: notificationKeys.all(userId) })

  // El servidor manda los contadores justo después de cada aviso: se espera un momento y, si no
  // llegaron (servidor anterior o evento perdido), se piden. Con los contadores a mano no se consulta.
  let countersTimer: ReturnType<typeof setTimeout> | null = null
  const clearCountersTimer = () => {
    if (countersTimer !== null) {
      clearTimeout(countersTimer)
      countersTimer = null
    }
  }

  const offNew = webSocketService.onNotification((payload) => {
    syncServerClockFrom(payload)
    const item = parseNotificationItem(payload)
    if (!item) {
      refetchAll()
      return
    }
    insertNewItem(queryClient, userId, item)
    clearCountersTimer()
    countersTimer = setTimeout(() => {
      countersTimer = null
      void queryClient.invalidateQueries({ queryKey: notificationKeys.summary(userId) })
    }, COUNTERS_GRACE_MS)
    onNewItem?.(item)
  })

  const offUpdated = webSocketService.onNotificationUpdated((payload) => {
    syncServerClockFrom(payload)
    const update = parseNotificationUpdate(payload)
    if (!update) {
      refetchAll()
      return
    }
    applyNotificationPatch(queryClient, userId, update.ids, update.patch)
  })

  const offCounters = webSocketService.onNotificationCounters((payload) => {
    syncServerClockFrom(payload)
    const counters = parseNotificationCounters(payload)
    if (counters) {
      clearCountersTimer()
      queryClient.setQueryData(notificationKeys.summary(userId), counters)
    } else void queryClient.invalidateQueries({ queryKey: notificationKeys.summary(userId) })
  })

  let lastStatus = webSocketService.getStatus()
  const offStatus = webSocketService.onStatusChange(() => {
    const status = webSocketService.getStatus()
    if (status === 'connected' && lastStatus === 'reconnecting') refetchAll()
    lastStatus = status
  })

  return () => {
    clearCountersTimer()
    offNew()
    offUpdated()
    offCounters()
    offStatus()
  }
}
