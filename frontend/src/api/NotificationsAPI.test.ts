import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  deleteAllNotifications,
  deleteNotification,
  getAvailableTopics,
  getNotification,
  getNotificationSummary,
  listNotifications,
  markAllNotificationsAsRead,
  markNotificationsAsRead,
  restoreNotification,
  sendTestNotification,
} from './NotificationsAPI'
import { getServerOffsetMs, resetServerClock } from '@/helpers/serverClock'

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), delete: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

function httpError(status: number, data: unknown = {}): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() }
  const response: AxiosResponse = { status, statusText: '', headers: {}, config, data }
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response)
}

const ITEM = { id: 'n-1', createdAt: '2026-12-09T15:00:00.000Z', title: 'Hola' }

beforeEach(() => {
  vi.clearAllMocks()
  resetServerClock()
})

describe('listNotifications', () => {
  it('arma la consulta con los filtros y el cursor', async () => {
    apiMock.get.mockResolvedValue({ data: { notifications: [ITEM], total: 1 } })
    await listNotifications({ unread: true, topic: 'security', q: '  portón  ', cursor: 'abc', limit: 500 })
    expect(apiMock.get).toHaveBeenCalledWith('/notifications', {
      params: { unread: 'true', topic: 'security', q: 'portón', cursor: 'abc', limit: 100 },
    })
  })

  it('sin filtros no manda parámetros vacíos', async () => {
    apiMock.get.mockResolvedValue({ data: { notifications: [] } })
    await listNotifications({ q: '   ', cursor: null })
    expect(apiMock.get).toHaveBeenCalledWith('/notifications', { params: {} })
  })

  it('"por responder" pide solo los vigentes', async () => {
    apiMock.get.mockResolvedValue({ data: { notifications: [] } })
    await listNotifications({ needsResponse: true, limit: 20 })
    expect(apiMock.get).toHaveBeenCalledWith('/notifications', { params: { needsResponse: 'true', limit: 20 } })
  })

  it('devuelve la página parseada, tolerando campos que faltan', async () => {
    apiMock.get.mockResolvedValue({ data: { notifications: [ITEM, { basura: true }], nextCursor: 'x', hasMore: true } })
    const page = await listNotifications()
    expect(page.notifications).toHaveLength(1)
    expect(page).toMatchObject({ nextCursor: 'x', hasMore: true, unreadCount: 0 })
  })

  it('un error HTTP sale con un mensaje claro', async () => {
    apiMock.get.mockRejectedValue(httpError(500))
    await expect(listNotifications()).rejects.toThrow('No pudimos cargar tus avisos')
  })
})

describe('resumen y detalle', () => {
  it('lee los contadores reales', async () => {
    apiMock.get.mockResolvedValue({ data: { unread: 12, pendingResponses: 2 } })
    await expect(getNotificationSummary()).resolves.toEqual({ unread: 12, pendingResponses: 2 })
    expect(apiMock.get).toHaveBeenCalledWith('/notifications/summary')
  })

  it('el detalle trae "también lo recibieron"', async () => {
    apiMock.get.mockResolvedValue({ data: { ...ITEM, alsoReceivedBy: { count: 2, people: null } } })
    const detail = await getNotification('n-1')
    expect(apiMock.get).toHaveBeenCalledWith('/notifications/n-1')
    expect(detail.alsoReceivedBy.count).toBe(2)
  })

  it('un 404 dice que ya no existe o no es del usuario', async () => {
    apiMock.get.mockRejectedValue(httpError(404, {}))
    await expect(getNotification('x')).rejects.toThrow('Ese aviso ya no existe o no es tuyo.')
  })

  it('un detalle sin forma de aviso es un error', async () => {
    apiMock.get.mockResolvedValue({ data: { nada: 1 } })
    await expect(getNotification('x')).rejects.toThrow()
  })
})

describe('acciones', () => {
  it('marcar como leídos manda los ids y devuelve cuántos cambió el servidor', async () => {
    apiMock.post.mockResolvedValue({ data: { success: true, updated: 2 } })
    await expect(markNotificationsAsRead(['a', 'b', 'c'])).resolves.toBe(2)
    expect(apiMock.post).toHaveBeenCalledWith('/notifications/mark-as-read', { notificationIds: ['a', 'b', 'c'] })
  })

  it('marcar todo como leído', async () => {
    apiMock.post.mockResolvedValue({ data: { updated: 7 } })
    await expect(markAllNotificationsAsRead()).resolves.toBe(7)
    expect(apiMock.post).toHaveBeenCalledWith('/notifications/mark-all-as-read')
  })

  it('eliminar y restaurar', async () => {
    apiMock.delete.mockResolvedValue({ data: { success: true } })
    await deleteNotification('n-1')
    expect(apiMock.delete).toHaveBeenCalledWith('/notifications/n-1')

    apiMock.post.mockResolvedValue({ data: ITEM })
    await expect(restoreNotification('n-1')).resolves.toMatchObject({ id: 'n-1' })
    expect(apiMock.post).toHaveBeenCalledWith('/notifications/n-1/restore')
  })

  it('restaurar pasado el plazo dice por qué', async () => {
    apiMock.post.mockRejectedValue(httpError(400, {}))
    await expect(restoreNotification('n-1')).rejects.toThrow('Pasó demasiado tiempo para deshacer la eliminación.')
  })

  it('eliminar todos devuelve cuántos', async () => {
    apiMock.post.mockResolvedValue({ data: { success: true, deleted: 20 } })
    await expect(deleteAllNotifications()).resolves.toBe(20)
    expect(apiMock.post).toHaveBeenCalledWith('/notifications/delete-all')
  })

  it('el aviso de prueba sin permiso lo dice', async () => {
    apiMock.post.mockRejectedValue(httpError(403, {}))
    await expect(sendTestNotification({ requiresAction: true })).rejects.toThrow('Tu cuenta no puede enviar avisos de prueba.')
    expect(apiMock.post).toHaveBeenCalledWith('/notifications/test', { requiresAction: true })
  })
})

describe('getAvailableTopics', () => {
  it('devuelve solo los temas conocidos, en el orden del catálogo', async () => {
    apiMock.get.mockResolvedValue({ data: { topics: [{ id: 'security' }, { id: 'visits' }, { id: 'nuevo' }] } })
    await expect(getAvailableTopics()).resolves.toEqual(['visits', 'security'])
  })

  it('si falla o no trae temas, vacío (los filtros ofrecen todos)', async () => {
    apiMock.get.mockRejectedValue(httpError(500))
    await expect(getAvailableTopics()).resolves.toEqual([])
    apiMock.get.mockResolvedValue({ data: {} })
    await expect(getAvailableTopics()).resolves.toEqual([])
  })
})

describe('reloj del servidor', () => {
  const serverNow = () => new Date(Date.now() + 90_000).toISOString()

  it.each([
    ['la lista', () => { apiMock.get.mockResolvedValue({ data: { notifications: [], serverNow: serverNow() } }); return listNotifications() }],
    ['el resumen', () => { apiMock.get.mockResolvedValue({ data: { unread: 1, pendingResponses: 0, serverNow: serverNow() } }); return getNotificationSummary() }],
    ['el detalle', () => { apiMock.get.mockResolvedValue({ data: { ...ITEM, serverNow: serverNow() } }); return getNotification('n-1') }],
    ['restaurar', () => { apiMock.post.mockResolvedValue({ data: { ...ITEM, serverNow: serverNow() } }); return restoreNotification('n-1') }],
  ])('%s guarda el desfase del servidor', async (_name, call) => {
    await call()
    expect(Math.abs(getServerOffsetMs() - 90_000)).toBeLessThan(2_000)
  })

  it('sin serverNow no cambia el desfase', async () => {
    apiMock.get.mockResolvedValue({ data: { notifications: [] } })
    await listNotifications()
    expect(getServerOffsetMs()).toBe(0)
  })
})
