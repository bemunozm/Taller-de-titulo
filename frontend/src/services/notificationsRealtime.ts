import type { QueryClient } from '@tanstack/react-query'
import {
  applyNotificationPatch,
  insertNewItem,
  notificationKeys,
} from '@/helpers/notificationsCache'
import { serverNowMs, syncServerClockFrom } from '@/helpers/serverClock'
import { isStaleSystemNotification, patchSettlesNotifications, settledNotificationIds } from '@/helpers/systemNotifications'
import { closeSystemNotifications } from '@/services/pushClient'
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

  // Avisos del sistema (bandeja del teléfono) que ya no sirven: el llamado de una visita que otro integrante
  // respondió, que venció o que se resolvió con Vigilia abierta en otro equipo. Se revisan al abrir la app, al
  // volver a verla y cada vez que cambia la lista de pendientes; los de OTROS equipos se cierran cuando allí
  // se abre Vigilia (no hay un envío "silencioso" que los cierre: iOS lo prohíbe).
  const closeStaleSystemNotifications = () => {
    const settled = settledNotificationIds(queryClient.getQueryData<NotificationItem[]>(notificationKeys.pending(userId)))
    const now = serverNowMs()
    void closeSystemNotifications((data) => isStaleSystemNotification(data, settled, now))
  }
  closeStaleSystemNotifications()
  const pendingKey = JSON.stringify(notificationKeys.pending(userId))
  const offPendingCache = queryClient.getQueryCache().subscribe((event) => {
    // Solo cuando cambian los datos (una lectura o un `setQueryData`), no en cada cambio de estado de la consulta.
    if (event.type !== 'updated' || event.action.type !== 'success') return
    if (JSON.stringify(event.query.queryKey) === pendingKey) closeStaleSystemNotifications()
  })
  const onVisibility = () => {
    if (document.visibilityState === 'visible') closeStaleSystemNotifications()
  }
  document.addEventListener('visibilitychange', onVisibility)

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
    if (patchSettlesNotifications(update.patch)) {
      const ids = new Set(update.ids)
      void closeSystemNotifications((data) => data.notificationId !== null && ids.has(data.notificationId))
    }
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
    offPendingCache()
    document.removeEventListener('visibilitychange', onVisibility)
    offNew()
    offUpdated()
    offCounters()
    offStatus()
  }
}
