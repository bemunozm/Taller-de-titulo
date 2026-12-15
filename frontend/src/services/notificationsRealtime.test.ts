import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { notificationKeys, type FreshEntry } from '@/helpers/notificationsCache'
import { makeNotification, makeVehiclePending } from '@/test/notificationFixtures'
import type { NotificationItem, NotificationSummary } from '@/types/notifications'
import { getServerOffsetMs, resetServerClock } from '@/helpers/serverClock'
import { COUNTERS_GRACE_MS, startNotificationsRealtime } from './notificationsRealtime'

type Handler = (payload: unknown) => void

const socket = vi.hoisted(() => ({
  status: 'connected' as string,
  newItem: new Set<(payload: unknown) => void>(),
  updated: new Set<(payload: unknown) => void>(),
  counters: new Set<(payload: unknown) => void>(),
  statusListeners: new Set<() => void>(),
}))

const systemNotifications = vi.hoisted(() => ({
  close: vi.fn<(shouldClose: (data: { notificationId: string | null; eventKey: string | null; expiresAt: string | null }) => boolean) => Promise<number>>(
    async () => 0,
  ),
}))

vi.mock('@/services/pushClient', () => ({
  closeSystemNotifications: systemNotifications.close,
}))

vi.mock('@/services/WebSocketService', () => {
  const on = (set: Set<Handler>) => (handler: Handler) => {
    set.add(handler)
    return () => set.delete(handler)
  }
  return {
    webSocketService: {
      onNotification: on(socket.newItem),
      onNotificationUpdated: on(socket.updated),
      onNotificationCounters: on(socket.counters),
      onStatusChange: (listener: () => void) => {
        socket.statusListeners.add(listener)
        return () => socket.statusListeners.delete(listener)
      },
      getStatus: () => socket.status,
    },
  }
})

const USER = 'user-1'
let queryClient: QueryClient
let stop: () => void
const onNewItem = vi.fn<(item: NotificationItem) => void>()

function emit(set: Set<Handler>, payload: unknown) {
  set.forEach((handler) => handler(payload))
}

beforeEach(() => {
  vi.useFakeTimers()
  resetServerClock()
  socket.status = 'connected'
  queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } })
  onNewItem.mockClear()
  systemNotifications.close.mockClear()
  stop = startNotificationsRealtime({ queryClient, userId: USER, onNewItem })
})

afterEach(() => {
  stop()
  vi.useRealTimers()
})

describe('notificationsRealtime', () => {
  it('un aviso que pide respuesta entra a pendientes y avisa al llamador', () => {
    queryClient.setQueryData(notificationKeys.pending(USER), [])
    emit(socket.newItem, { ...makeVehiclePending({ id: 'v' }), timestamp: 'x' })
    expect(queryClient.getQueryData<NotificationItem[]>(notificationKeys.pending(USER))?.map((i) => i.id)).toEqual(['v'])
    expect(onNewItem).toHaveBeenCalledTimes(1)
  })

  it('un informativo queda como "nuevo" sin tocar la lista', () => {
    emit(socket.newItem, makeNotification({ id: 'info' }))
    expect(queryClient.getQueryData<FreshEntry[]>(notificationKeys.fresh(USER))).toEqual([{ id: 'info', topic: 'visits' }])
    expect(onNewItem).toHaveBeenCalledWith(expect.objectContaining({ id: 'info' }))
  })

  it('un aviso nuevo NO pide los contadores si el servidor los manda justo después (notification:counters)', () => {
    queryClient.setQueryData(notificationKeys.summary(USER), { unread: 1, pendingResponses: 0 })
    emit(socket.newItem, makeNotification({ id: 'info' }))
    emit(socket.counters, { unread: 2, pendingResponses: 0 })
    vi.advanceTimersByTime(COUNTERS_GRACE_MS * 2)
    const state = queryClient.getQueryState(notificationKeys.summary(USER))
    expect(state?.isInvalidated).toBe(false)
    expect(queryClient.getQueryData<NotificationSummary>(notificationKeys.summary(USER))).toEqual({ unread: 2, pendingResponses: 0 })
  })

  it('si los contadores no llegan (servidor anterior o evento perdido), los pide pasado un momento', () => {
    queryClient.setQueryData(notificationKeys.summary(USER), { unread: 1, pendingResponses: 0 })
    emit(socket.newItem, makeNotification({ id: 'info' }))
    expect(queryClient.getQueryState(notificationKeys.summary(USER))?.isInvalidated).toBe(false)
    vi.advanceTimersByTime(COUNTERS_GRACE_MS + 1)
    expect(queryClient.getQueryState(notificationKeys.summary(USER))?.isInvalidated).toBe(true)
  })

  it('guarda el desfase del reloj con el serverNow de cada evento', () => {
    vi.setSystemTime(new Date('2026-12-09T18:00:00.000Z'))
    emit(socket.counters, { unread: 1, pendingResponses: 0, serverNow: '2026-12-09T18:05:00.000Z' })
    expect(getServerOffsetMs()).toBe(5 * 60_000)
    emit(socket.updated, { ids: ['x'], patch: { read: true }, serverNow: '2026-12-09T17:58:00.000Z' })
    expect(getServerOffsetMs()).toBe(-2 * 60_000)
    emit(socket.newItem, { ...makeNotification({ id: 'n' }), serverNow: '2026-12-09T18:00:30.000Z' })
    expect(getServerOffsetMs()).toBe(30_000)
  })

  it('un payload que no se entiende no se ignora: se vuelve a pedir todo', () => {
    queryClient.setQueryData(notificationKeys.summary(USER), { unread: 1, pendingResponses: 0 })
    emit(socket.newItem, { basura: true })
    expect(onNewItem).not.toHaveBeenCalled()
    expect(queryClient.getQueryState(notificationKeys.summary(USER))?.isInvalidated).toBe(true)
  })

  it('notification:updated resuelve la tarjeta sin esperar a recargar', () => {
    queryClient.setQueryData(notificationKeys.pending(USER), [makeVehiclePending({ id: 'v' })])
    emit(socket.updated, {
      ids: ['v'],
      patch: { status: 'resolved', resolution: 'approved', read: true, resolvedBy: { id: 'u-2', name: 'Pedro Soto' } },
    })
    expect(queryClient.getQueryData<NotificationItem[]>(notificationKeys.pending(USER))?.[0]).toMatchObject({
      status: 'resolved',
      read: true,
      resolvedBy: { name: 'Pedro Soto' },
      resolvedByMe: false,
    })
  })

  it('notification:updated con vencimiento no marca leído', () => {
    queryClient.setQueryData(notificationKeys.pending(USER), [makeVehiclePending({ id: 'v' })])
    emit(socket.updated, { ids: ['v'], patch: { status: 'expired', resolution: 'expired', resolvedBy: null } })
    expect(queryClient.getQueryData<NotificationItem[]>(notificationKeys.pending(USER))?.[0]).toMatchObject({ status: 'expired', read: false })
  })

  it('un notification:updated inválido vuelve a pedir lo del servidor', () => {
    queryClient.setQueryData(notificationKeys.summary(USER), { unread: 1, pendingResponses: 0 })
    emit(socket.updated, { ids: 'no' })
    expect(queryClient.getQueryState(notificationKeys.summary(USER))?.isInvalidated).toBe(true)
  })

  it('notification:counters fija los contadores reales', () => {
    emit(socket.counters, { unread: 12, pendingResponses: 2 })
    expect(queryClient.getQueryData<NotificationSummary>(notificationKeys.summary(USER))).toEqual({ unread: 12, pendingResponses: 2 })
  })

  it('al recuperar la conexión vuelve a pedir todo (pudo perderse algo)', () => {
    queryClient.setQueryData(notificationKeys.summary(USER), { unread: 1, pendingResponses: 0 })
    socket.status = 'reconnecting'
    socket.statusListeners.forEach((listener) => listener())
    expect(queryClient.getQueryState(notificationKeys.summary(USER))?.isInvalidated).toBe(false)
    socket.status = 'connected'
    socket.statusListeners.forEach((listener) => listener())
    expect(queryClient.getQueryState(notificationKeys.summary(USER))?.isInvalidated).toBe(true)
  })

  it('al detenerse deja de escuchar', () => {
    stop()
    expect(socket.newItem.size + socket.updated.size + socket.counters.size + socket.statusListeners.size).toBe(0)
  })
})

describe('avisos del sistema (bandeja del teléfono) que ya no sirven', () => {
  type Predicate = Parameters<typeof systemNotifications.close>[0]
  const lastPredicate = (): Predicate => systemNotifications.close.mock.calls.at(-1)?.[0] as Predicate
  const data = (notificationId: string, eventKey = 'intercom.call', expiresAt: string | null = null) => ({ notificationId, eventKey, expiresAt })

  it('al abrir la app revisa la bandeja (los llamados vencidos se cierran, los vigentes no)', () => {
    expect(systemNotifications.close).toHaveBeenCalledTimes(1)
    const predicate = lastPredicate()
    const now = Date.now()
    expect(predicate(data('n-1', 'intercom.call', new Date(now - 1000).toISOString()))).toBe(true)
    expect(predicate(data('n-2', 'intercom.call', new Date(now + 60_000).toISOString()))).toBe(false)
  })

  it('resuelto por otro integrante (notification:updated): cierra los de esos avisos', () => {
    systemNotifications.close.mockClear()
    emit(socket.updated, { ids: ['n-1'], patch: { status: 'resolved', resolution: 'approved' } })

    expect(systemNotifications.close).toHaveBeenCalled()
    const predicate = lastPredicate()
    expect(predicate(data('n-1'))).toBe(true)
    expect(predicate(data('n-9'))).toBe(false)
  })

  it('marcar como leído no cierra nada', () => {
    systemNotifications.close.mockClear()
    emit(socket.updated, { ids: ['n-1'], patch: { read: true } })
    expect(systemNotifications.close).not.toHaveBeenCalled()
  })

  it('cuando la lista de pendientes trae uno ya resuelto, se cierra su aviso del sistema', () => {
    systemNotifications.close.mockClear()
    queryClient.setQueryData<NotificationItem[]>(notificationKeys.pending(USER), [
      makeNotification({ id: 'n-5', status: 'resolved', eventKey: 'intercom.call' }),
      makeNotification({ id: 'n-6', status: 'pending', eventKey: 'intercom.call' }),
    ])

    expect(systemNotifications.close).toHaveBeenCalled()
    const predicate = lastPredicate()
    expect(predicate(data('n-5'))).toBe(true)
    expect(predicate(data('n-6'))).toBe(false)
  })

  it('al volver a ver la app revisa de nuevo; al detenerse deja de escuchar', () => {
    systemNotifications.close.mockClear()
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(systemNotifications.close).toHaveBeenCalledTimes(1)

    stop()
    document.dispatchEvent(new Event('visibilitychange'))
    expect(systemNotifications.close).toHaveBeenCalledTimes(1)
    stop = () => undefined
  })
})
