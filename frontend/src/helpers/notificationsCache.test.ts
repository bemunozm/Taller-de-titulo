import { QueryClient } from '@tanstack/react-query'
import { beforeEach, describe, expect, it } from 'vitest'
import { makeIntercomCall, makeNotification, makeVehiclePending } from '@/test/notificationFixtures'
import type { NotificationItem, NotificationsPage } from '@/types/notifications'
import {
  applyNotificationPatch,
  clearFresh,
  countKnownUnread,
  dropSettledResponses,
  insertNewItem,
  listKnownItems,
  mergePendingResponses,
  notificationKeys,
  restoreNotifications,
  snapshotNotifications,
  sortResponses,
  type FreshEntry,
  type ListData,
  type NotificationListFilters,
} from './notificationsCache'

const USER = 'user-1'
const FILTERS: NotificationListFilters = { filter: 'all', topic: null, q: '', pageSize: 20 }

function listData(items: NotificationItem[], total = items.length): ListData {
  const page: NotificationsPage = {
    notifications: items,
    total,
    unreadCount: 0,
    pendingResponseCount: 0,
    nextCursor: null,
    hasMore: false,
  }
  return { pages: [page], pageParams: [null] }
}

let queryClient: QueryClient

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } })
})

function readList(): NotificationItem[] {
  return queryClient.getQueryData<ListData>(notificationKeys.list(USER, FILTERS))?.pages[0].notifications ?? []
}

describe('applyNotificationPatch', () => {
  it('marca como leído en la lista, en pendientes y en el detalle', () => {
    const item = makeNotification({ id: 'a' })
    queryClient.setQueryData(notificationKeys.list(USER, FILTERS), listData([item]))
    queryClient.setQueryData(notificationKeys.pending(USER), [item])
    queryClient.setQueryData(notificationKeys.detail(USER, 'a'), { ...item, alsoReceivedBy: { count: 1, people: null } })

    applyNotificationPatch(queryClient, USER, ['a'], { read: true, readAt: '2026-12-09T15:00:00.000Z' })

    expect(readList()[0]).toMatchObject({ read: true, readAt: '2026-12-09T15:00:00.000Z' })
    expect(queryClient.getQueryData<NotificationItem[]>(notificationKeys.pending(USER))?.[0].read).toBe(true)
    expect(queryClient.getQueryData<{ read: boolean; alsoReceivedBy: unknown }>(notificationKeys.detail(USER, 'a'))).toMatchObject({
      read: true,
      alsoReceivedBy: { count: 1 },
    })
  })

  it('solo toca los ids indicados', () => {
    queryClient.setQueryData(notificationKeys.list(USER, FILTERS), listData([makeNotification({ id: 'a' }), makeNotification({ id: 'b' })]))
    applyNotificationPatch(queryClient, USER, ['b'], { read: true })
    expect(readList().map((n) => n.read)).toEqual([false, true])
  })

  it('resuelto por otra persona: queda resuelto y no "por mí"', () => {
    queryClient.setQueryData(notificationKeys.pending(USER), [makeVehiclePending()])
    applyNotificationPatch(queryClient, USER, ['vehicle-1'], {
      status: 'resolved',
      resolution: 'approved',
      resolvedBy: { id: 'u-2', name: 'Pedro Soto' },
    })
    expect(queryClient.getQueryData<NotificationItem[]>(notificationKeys.pending(USER))?.[0]).toMatchObject({
      status: 'resolved',
      resolution: 'approved',
      resolvedByMe: false,
      resolvedBy: { name: 'Pedro Soto' },
    })
  })

  it('resuelto por mí: resolvedByMe', () => {
    queryClient.setQueryData(notificationKeys.pending(USER), [makeVehiclePending()])
    applyNotificationPatch(queryClient, USER, ['vehicle-1'], { status: 'resolved', resolvedBy: { id: USER, name: 'Yo' } })
    expect(queryClient.getQueryData<NotificationItem[]>(notificationKeys.pending(USER))?.[0].resolvedByMe).toBe(true)
  })

  it('eliminado: sale de la lista y de pendientes y baja el total', () => {
    queryClient.setQueryData(notificationKeys.list(USER, FILTERS), listData([makeNotification({ id: 'a' }), makeNotification({ id: 'b' })], 5))
    queryClient.setQueryData(notificationKeys.pending(USER), [makeVehiclePending({ id: 'a' })])
    applyNotificationPatch(queryClient, USER, ['a'], { deleted: true })
    expect(readList().map((n) => n.id)).toEqual(['b'])
    expect(queryClient.getQueryData<ListData>(notificationKeys.list(USER, FILTERS))?.pages[0].total).toBe(4)
    expect(queryClient.getQueryData<NotificationItem[]>(notificationKeys.pending(USER))).toEqual([])
  })

  it('restaurado desde otro equipo: se vuelve a pedir la lista', () => {
    queryClient.setQueryData(notificationKeys.list(USER, FILTERS), listData([]))
    applyNotificationPatch(queryClient, USER, ['a'], { deleted: false })
    expect(queryClient.getQueryState(notificationKeys.list(USER, FILTERS))?.isInvalidated).toBe(true)
  })

  it('sin caché cargada no crea nada', () => {
    applyNotificationPatch(queryClient, USER, ['a'], { read: true })
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0)
  })

  it('no mezcla la caché de otro usuario', () => {
    queryClient.setQueryData(notificationKeys.pending('otro'), [makeVehiclePending()])
    applyNotificationPatch(queryClient, USER, ['vehicle-1'], { status: 'resolved' })
    expect(queryClient.getQueryData<NotificationItem[]>(notificationKeys.pending('otro'))?.[0].status).toBe('pending')
  })
})

describe('foto y reversión', () => {
  it('restaura exactamente lo que había', () => {
    const item = makeNotification({ id: 'a' })
    queryClient.setQueryData(notificationKeys.list(USER, FILTERS), listData([item]))
    const snapshot = snapshotNotifications(queryClient, USER)
    applyNotificationPatch(queryClient, USER, ['a'], { deleted: true })
    expect(readList()).toEqual([])
    restoreNotifications(queryClient, snapshot)
    expect(readList()).toEqual([item])
  })

  it('cuenta los sin leer que la caché conoce', () => {
    queryClient.setQueryData(notificationKeys.list(USER, FILTERS), listData([makeNotification({ id: 'a' }), makeNotification({ id: 'b', read: true })]))
    queryClient.setQueryData(notificationKeys.pending(USER), [makeVehiclePending({ id: 'a' })])
    expect(countKnownUnread(queryClient, USER, ['a', 'b', 'zzz'])).toBe(1)
    expect(listKnownItems(queryClient, USER).map((i) => i.id).sort()).toEqual(['a', 'b'])
  })
})

describe('orden y unión de "Esperan tu respuesta"', () => {
  const NOW = Date.now()

  it('primero lo vigente (lo que vence antes arriba) y después lo resuelto', () => {
    const late = makeVehiclePending({ id: 'late' }, 50_000)
    const soon = makeVehiclePending({ id: 'soon' }, 10_000)
    const done = makeVehiclePending({ id: 'done', status: 'resolved' })
    expect(sortResponses([done, late, soon], NOW).map((i) => i.id)).toEqual(['soon', 'late', 'done'])
  })

  it('una tarjeta que se resolvió mientras se miraba se queda tras el refresco', () => {
    const resolved = makeVehiclePending({ id: 'r', status: 'resolved', resolution: 'approved' })
    const fresh = makeVehiclePending({ id: 'f' })
    expect(mergePendingResponses([fresh], [resolved, fresh], NOW).map((i) => i.id)).toEqual(['f', 'r'])
  })

  it('una pendiente que el servidor ya no trae se descarta; una vencida por reloj queda como vencida', () => {
    const gone = makeVehiclePending({ id: 'g' }, 30_000)
    const lapsed = makeVehiclePending({ id: 'l', expiresAt: new Date(NOW - 1000).toISOString() })
    const merged = mergePendingResponses([], [gone, lapsed], NOW)
    expect(merged.map((i) => [i.id, i.status])).toEqual([['l', 'expired']])
  })

  it('al cerrar el panel se sueltan las resueltas y vencidas', () => {
    queryClient.setQueryData(notificationKeys.pending(USER), [
      makeVehiclePending({ id: 'vigente' }),
      makeVehiclePending({ id: 'resuelta', status: 'resolved' }),
      makeVehiclePending({ id: 'vencida', expiresAt: new Date(NOW - 1000).toISOString() }),
    ])
    dropSettledResponses(queryClient, USER, NOW)
    expect(queryClient.getQueryData<NotificationItem[]>(notificationKeys.pending(USER))?.map((i) => i.id)).toEqual(['vigente'])
  })
})

describe('avisos nuevos del socket', () => {
  it('uno que pide respuesta entra a pendientes y no al banner', () => {
    queryClient.setQueryData(notificationKeys.pending(USER), [])
    insertNewItem(queryClient, USER, makeVehiclePending({ id: 'v' }))
    expect(queryClient.getQueryData<NotificationItem[]>(notificationKeys.pending(USER))?.map((i) => i.id)).toEqual(['v'])
    expect(queryClient.getQueryData(notificationKeys.fresh(USER))).toBeUndefined()
  })

  it('no duplica si el mismo llega dos veces', () => {
    queryClient.setQueryData(notificationKeys.pending(USER), [])
    insertNewItem(queryClient, USER, makeVehiclePending({ id: 'v' }))
    insertNewItem(queryClient, USER, makeVehiclePending({ id: 'v' }))
    expect(queryClient.getQueryData<NotificationItem[]>(notificationKeys.pending(USER))).toHaveLength(1)
  })

  it('uno informativo queda como "nuevo" sin tocar la lista abierta', () => {
    queryClient.setQueryData(notificationKeys.list(USER, FILTERS), listData([makeNotification({ id: 'a' })]))
    insertNewItem(queryClient, USER, makeNotification({ id: 'nuevo', topic: 'security' }))
    insertNewItem(queryClient, USER, makeNotification({ id: 'nuevo', topic: 'security' }))
    expect(queryClient.getQueryData<FreshEntry[]>(notificationKeys.fresh(USER))).toEqual([{ id: 'nuevo', topic: 'security' }])
    expect(readList().map((n) => n.id)).toEqual(['a'])
    clearFresh(queryClient, USER)
    expect(queryClient.getQueryData<FreshEntry[]>(notificationKeys.fresh(USER))).toEqual([])
  })

  it('una llamada del citófono también entra a pendientes', () => {
    queryClient.setQueryData(notificationKeys.pending(USER), [])
    insertNewItem(queryClient, USER, makeIntercomCall())
    expect(queryClient.getQueryData<NotificationItem[]>(notificationKeys.pending(USER))).toHaveLength(1)
  })
})
