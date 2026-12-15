import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { notificationKeys, type ListData } from '@/helpers/notificationsCache'
import { makeNotification, makeVehiclePending } from '@/test/notificationFixtures'
import type { NotificationsPage, NotificationSummary } from '@/types/notifications'
import {
  BACKUP_REFRESH_MS,
  useAvailableTopics,
  useNotificationActions,
  useNotificationList,
  useNotificationSummary,
  usePendingResponses,
} from './useNotifications'

const api = vi.hoisted(() => ({
  listNotifications: vi.fn(),
  getNotificationSummary: vi.fn(),
  getNotification: vi.fn(),
  markNotificationsAsRead: vi.fn(),
  markAllNotificationsAsRead: vi.fn(),
  deleteNotification: vi.fn(),
  restoreNotification: vi.fn(),
  deleteAllNotifications: vi.fn(),
  getAvailableTopics: vi.fn(),
}))
vi.mock('@/api/NotificationsAPI', () => api)
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'user-1', name: 'Ana' } }) }))

const socket = vi.hoisted(() => ({ status: 'connected' }))
vi.mock('@/services/WebSocketService', () => ({
  webSocketService: { onStatusChange: () => () => undefined, getStatus: () => socket.status },
}))

const USER = 'user-1'
const FILTERS = { filter: 'all', topic: null, q: '', pageSize: 2 } as const

function page(overrides: Partial<NotificationsPage> = {}): NotificationsPage {
  return { notifications: [], total: 0, unreadCount: 0, pendingResponseCount: 0, nextCursor: null, hasMore: false, ...overrides }
}

let queryClient: QueryClient

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
}

beforeEach(() => {
  vi.clearAllMocks()
  socket.status = 'connected'
  queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false }, mutations: { retry: false } } })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useNotificationSummary', () => {
  it('trae los contadores reales del servidor', async () => {
    api.getNotificationSummary.mockResolvedValue({ unread: 12, pendingResponses: 2 })
    const { result } = renderHook(() => useNotificationSummary(), { wrapper })
    await waitFor(() => expect(result.current.unread).toBe(12))
    expect(result.current.pendingResponses).toBe(2)
  })

  it('sin conexión en vivo se refresca solo cada minuto; con conexión, no', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    api.getNotificationSummary.mockResolvedValue({ unread: 1, pendingResponses: 0 })

    socket.status = 'idle'
    const offline = renderHook(() => useNotificationSummary(), { wrapper })
    await waitFor(() => expect(api.getNotificationSummary).toHaveBeenCalledTimes(1))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(BACKUP_REFRESH_MS + 100)
    })
    expect(api.getNotificationSummary.mock.calls.length).toBeGreaterThanOrEqual(2)
    offline.unmount()

    api.getNotificationSummary.mockClear()
    queryClient.clear()
    socket.status = 'connected'
    renderHook(() => useNotificationSummary(), { wrapper })
    await waitFor(() => expect(api.getNotificationSummary).toHaveBeenCalledTimes(1))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(BACKUP_REFRESH_MS * 2)
    })
    expect(api.getNotificationSummary).toHaveBeenCalledTimes(1)
  })
})

describe('useNotificationList (por cursor)', () => {
  it('pide la primera página y "Ver más" usa el cursor; no repite avisos', async () => {
    const a = makeNotification({ id: 'a' })
    const b = makeNotification({ id: 'b' })
    const c = makeNotification({ id: 'c' })
    api.listNotifications
      .mockResolvedValueOnce(page({ notifications: [a, b], total: 3, hasMore: true, nextCursor: 'cursor-1' }))
      .mockResolvedValueOnce(page({ notifications: [b, c], total: 3 }))

    const { result } = renderHook(() => useNotificationList(FILTERS), { wrapper })
    await waitFor(() => expect(result.current.items.map((i) => i.id)).toEqual(['a', 'b']))
    expect(result.current.hasMore).toBe(true)
    expect(result.current.total).toBe(3)
    expect(api.listNotifications).toHaveBeenLastCalledWith({ unread: false, topic: undefined, q: '', cursor: null, limit: 2 })

    act(() => result.current.loadMore())
    await waitFor(() => expect(result.current.items.map((i) => i.id)).toEqual(['a', 'b', 'c']))
    expect(api.listNotifications).toHaveBeenLastCalledWith({ unread: false, topic: undefined, q: '', cursor: 'cursor-1', limit: 2 })
    expect(result.current.hasMore).toBe(false)
  })

  it('el filtro "sin leer" y el tema llegan al servidor', async () => {
    api.listNotifications.mockResolvedValue(page())
    renderHook(() => useNotificationList({ filter: 'unread', topic: 'security', q: 'portón', pageSize: 20 }), { wrapper })
    await waitFor(() => expect(api.listNotifications).toHaveBeenCalled())
    expect(api.listNotifications).toHaveBeenCalledWith({ unread: true, topic: 'security', q: 'portón', cursor: null, limit: 20 })
  })

  it('un error de carga queda a la vista para poder reintentar', async () => {
    api.listNotifications.mockRejectedValueOnce(new Error('sin red')).mockResolvedValueOnce(page({ notifications: [makeNotification({ id: 'a' })] }))
    const { result } = renderHook(() => useNotificationList(FILTERS), { wrapper })
    await waitFor(() => expect(result.current.isError).toBe(true))
    act(() => result.current.refetch())
    await waitFor(() => expect(result.current.items).toHaveLength(1))
  })

  it('"enabled: false" no pide nada', () => {
    renderHook(() => useNotificationList(FILTERS, false), { wrapper })
    expect(api.listNotifications).not.toHaveBeenCalled()
  })
})

describe('usePendingResponses', () => {
  it('pide solo los que piden respuesta y los deja ordenados', async () => {
    api.listNotifications.mockResolvedValue(
      page({ notifications: [makeVehiclePending({ id: 'tarde' }, 50_000), makeVehiclePending({ id: 'pronto' }, 10_000)] }),
    )
    const { result } = renderHook(() => usePendingResponses(), { wrapper })
    await waitFor(() => expect(result.current.items).toHaveLength(2))
    expect(api.listNotifications).toHaveBeenCalledWith({ needsResponse: true, limit: 20 })
    expect(result.current.items.map((i) => i.id)).toEqual(['pronto', 'tarde'])
  })

  it('al refrescar conserva la tarjeta que se resolvió mientras se miraba', async () => {
    const vigente = makeVehiclePending({ id: 'v' })
    api.listNotifications.mockResolvedValue(page({ notifications: [vigente] }))
    const { result } = renderHook(() => usePendingResponses(), { wrapper })
    await waitFor(() => expect(result.current.items).toHaveLength(1))

    act(() => {
      queryClient.setQueryData(notificationKeys.pending(USER), [{ ...vigente, status: 'resolved', resolution: 'approved' }])
    })
    api.listNotifications.mockResolvedValue(page({ notifications: [] }))
    await act(async () => {
      await result.current.refetch()
    })

    await waitFor(() => expect(result.current.items.map((i) => [i.id, i.status])).toEqual([['v', 'resolved']]))
  })
})

describe('useNotificationActions: cambios optimistas', () => {
  function seed(items = [makeNotification({ id: 'a' }), makeNotification({ id: 'b' })]) {
    const data: ListData = { pages: [page({ notifications: items, total: items.length })], pageParams: [null] }
    queryClient.setQueryData(notificationKeys.list(USER, FILTERS), data)
    queryClient.setQueryData<NotificationSummary>(notificationKeys.summary(USER), { unread: 2, pendingResponses: 0 })
    return items
  }
  const list = () => queryClient.getQueryData<ListData>(notificationKeys.list(USER, FILTERS))?.pages[0].notifications ?? []
  const unread = () => queryClient.getQueryData<NotificationSummary>(notificationKeys.summary(USER))?.unread

  it('leer: cambia de inmediato la fila y el contador, antes de que responda el servidor', async () => {
    seed()
    let finish: (value: number) => void = () => undefined
    api.markNotificationsAsRead.mockReturnValue(new Promise<number>((resolve) => (finish = resolve)))
    api.getNotificationSummary.mockResolvedValue({ unread: 1, pendingResponses: 0 })
    const { result } = renderHook(() => useNotificationActions(), { wrapper })

    let pending: Promise<void> = Promise.resolve()
    act(() => {
      pending = result.current.markAsRead(['a'])
    })
    await waitFor(() => expect(list()[0].read).toBe(true))
    expect(unread()).toBe(1)
    expect(list()[1].read).toBe(false)

    await act(async () => {
      finish(1)
      await pending
    })
    expect(api.markNotificationsAsRead).toHaveBeenCalledWith(['a'])
  })

  it('leer: si el servidor falla, todo vuelve a como estaba', async () => {
    seed()
    api.markNotificationsAsRead.mockRejectedValue(new Error('500'))
    api.getNotificationSummary.mockResolvedValue({ unread: 2, pendingResponses: 0 })
    const { result } = renderHook(() => useNotificationActions(), { wrapper })

    await act(async () => {
      await expect(result.current.markAsRead(['a'])).rejects.toThrow()
    })

    expect(list()[0].read).toBe(false)
    expect(unread()).toBe(2)
  })

  it('leer uno ya leído no descuenta el contador', async () => {
    seed([makeNotification({ id: 'a', read: true }), makeNotification({ id: 'b' })])
    api.markNotificationsAsRead.mockResolvedValue(0)
    api.getNotificationSummary.mockResolvedValue({ unread: 2, pendingResponses: 0 })
    const { result } = renderHook(() => useNotificationActions(), { wrapper })
    await act(async () => {
      await result.current.markAsRead(['a'])
    })
    expect(unread()).toBe(2)
  })

  it('marcar todo: deja todo leído y el contador en cero; devuelve cuántos', async () => {
    seed()
    api.markAllNotificationsAsRead.mockResolvedValue(2)
    api.getNotificationSummary.mockResolvedValue({ unread: 0, pendingResponses: 0 })
    const { result } = renderHook(() => useNotificationActions(), { wrapper })
    let count = 0
    await act(async () => {
      count = await result.current.markAllAsRead()
    })
    expect(count).toBe(2)
    expect(list().every((item) => item.read)).toBe(true)
    expect(unread()).toBe(0)
  })

  it('marcar todo que falla revierte', async () => {
    seed()
    api.markAllNotificationsAsRead.mockRejectedValue(new Error('500'))
    api.getNotificationSummary.mockResolvedValue({ unread: 2, pendingResponses: 0 })
    const { result } = renderHook(() => useNotificationActions(), { wrapper })
    await act(async () => {
      await expect(result.current.markAllAsRead()).rejects.toThrow()
    })
    expect(list().some((item) => !item.read)).toBe(true)
    expect(unread()).toBe(2)
  })

  it('eliminar: sale de la lista al tocar; si falla, vuelve', async () => {
    seed()
    api.getNotificationSummary.mockResolvedValue({ unread: 1, pendingResponses: 0 })
    api.deleteNotification.mockResolvedValueOnce(undefined)
    const { result } = renderHook(() => useNotificationActions(), { wrapper })
    await act(async () => {
      await result.current.remove('a')
    })
    expect(list().map((i) => i.id)).toEqual(['b'])
    expect(unread()).toBe(1)

    api.deleteNotification.mockRejectedValueOnce(new Error('500'))
    await act(async () => {
      await expect(result.current.remove('b')).rejects.toThrow()
    })
    expect(list().map((i) => i.id)).toEqual(['b'])
  })

  it('deshacer: restaura y vuelve a pedir la lista', async () => {
    seed()
    api.restoreNotification.mockResolvedValue(null)
    api.getNotificationSummary.mockResolvedValue({ unread: 2, pendingResponses: 0 })
    const { result } = renderHook(() => useNotificationActions(), { wrapper })
    await act(async () => {
      await result.current.restore('a')
    })
    expect(api.restoreNotification).toHaveBeenCalledWith('a')
    expect(queryClient.getQueryState(notificationKeys.list(USER, FILTERS))?.isInvalidated).toBe(true)
  })

  it('eliminar todos no saca lo que sigue esperando respuesta', async () => {
    const waiting = makeVehiclePending({ id: 'w' })
    seed([makeNotification({ id: 'a' }), waiting])
    queryClient.setQueryData(notificationKeys.pending(USER), [waiting])
    api.deleteAllNotifications.mockResolvedValue(1)
    api.getNotificationSummary.mockResolvedValue({ unread: 0, pendingResponses: 1 })
    const { result } = renderHook(() => useNotificationActions(), { wrapper })
    let deleted = 0
    await act(async () => {
      deleted = await result.current.removeAll()
    })
    expect(deleted).toBe(1)
    expect(list().map((i) => i.id)).toEqual(['w'])
  })

  it('pasa como mucho 100 ids al servidor', async () => {
    api.markNotificationsAsRead.mockResolvedValue(100)
    api.getNotificationSummary.mockResolvedValue({ unread: 0, pendingResponses: 0 })
    const { result } = renderHook(() => useNotificationActions(), { wrapper })
    await act(async () => {
      await result.current.markAsRead(Array.from({ length: 130 }, (_, i) => `id-${i}`))
    })
    expect(api.markNotificationsAsRead.mock.calls[0][0]).toHaveLength(100)
  })
})

describe('useAvailableTopics', () => {
  it('ofrece los temas que le corresponden; si no se sabe, todos', async () => {
    api.getAvailableTopics.mockResolvedValue(['visits', 'account'])
    const first = renderHook(() => useAvailableTopics(), { wrapper })
    await waitFor(() => expect(first.result.current).toEqual(['visits', 'account']))
    first.unmount()

    queryClient.clear()
    api.getAvailableTopics.mockResolvedValue([])
    const second = renderHook(() => useAvailableTopics(), { wrapper })
    await waitFor(() => expect(api.getAvailableTopics).toHaveBeenCalledTimes(2))
    expect(second.result.current).toHaveLength(5)
  })
})
