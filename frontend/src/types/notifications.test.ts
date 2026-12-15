import { describe, expect, it } from 'vitest'
import {
  parseNotificationCounters,
  parseNotificationDetail,
  parseNotificationItem,
  parseNotificationSummary,
  parseNotificationsPage,
  parseNotificationUpdate,
} from './notifications'

const BASE = {
  id: 'n-1',
  eventKey: 'vehicle.pending',
  topic: 'vehicles-gate',
  urgency: 'needs-response',
  title: 'Vehículo esperando respuesta',
  message: 'Hay un vehículo esperando.',
  createdAt: '2026-12-09T15:00:00.000Z',
  read: false,
  readAt: null,
  targetPath: '/traceability/a-1',
  data: { attemptId: 'a-1' },
  needsResponse: true,
  status: 'pending',
  expiresAt: '2026-12-09T15:02:00.000Z',
  resolution: null,
  resolvedAt: null,
  resolvedBy: null,
  resolvedByMe: false,
}

describe('parseNotificationItem (tolerante)', () => {
  it('lee un aviso completo', () => {
    expect(parseNotificationItem(BASE)).toMatchObject({ id: 'n-1', topic: 'vehicles-gate', status: 'pending', needsResponse: true })
  })

  it('un campo ausente toma su valor por defecto en vez de tumbar el aviso', () => {
    const item = parseNotificationItem({ id: 'n-2', createdAt: '2026-12-09T15:00:00.000Z' })
    expect(item).toMatchObject({
      eventKey: 'unknown',
      topic: 'system',
      urgency: 'info',
      title: '',
      read: false,
      targetPath: null,
      data: {},
      needsResponse: false,
      status: null,
      resolvedBy: null,
    })
  })

  it('un tema o urgencia nuevos del servidor no rompen: caen en "sistema" e "info"', () => {
    expect(parseNotificationItem({ ...BASE, topic: 'billing', urgency: 'critical', needsResponse: false })).toMatchObject({
      topic: 'system',
      urgency: 'info',
    })
  })

  it('campos extra se ignoran', () => {
    expect(parseNotificationItem({ ...BASE, extraNuevo: { a: 1 }, requiresAction: true })).not.toBeNull()
  })

  it('"pide respuesta" sale de la urgencia aunque falte la columna, y arranca pendiente', () => {
    const item = parseNotificationItem({ id: 'n-3', createdAt: BASE.createdAt, urgency: 'needs-response' })
    expect(item).toMatchObject({ needsResponse: true, status: 'pending' })
  })

  it('sin id o con una fecha inválida se descarta', () => {
    expect(parseNotificationItem({ ...BASE, id: '' })).toBeNull()
    expect(parseNotificationItem({ ...BASE, createdAt: 'ayer' })).toBeNull()
    expect(parseNotificationItem(null)).toBeNull()
    expect(parseNotificationItem('x')).toBeNull()
  })

  it('un objeto de persona mal formado queda en null', () => {
    expect(parseNotificationItem({ ...BASE, resolvedBy: { nombre: 'x' } })?.resolvedBy).toBeNull()
    expect(parseNotificationItem({ ...BASE, resolvedBy: { id: 'u-1', name: 'Pedro Soto' } })?.resolvedBy).toEqual({
      id: 'u-1',
      name: 'Pedro Soto',
    })
  })
})

describe('parseNotificationsPage', () => {
  it('descarta solo los avisos inválidos y conserva los demás', () => {
    const page = parseNotificationsPage({
      notifications: [BASE, { id: '', createdAt: 'x' }, { ...BASE, id: 'n-9' }],
      total: 3,
      unreadCount: 2,
      pendingResponseCount: 1,
      nextCursor: 'abc',
      hasMore: true,
    })
    expect(page.notifications.map((n) => n.id)).toEqual(['n-1', 'n-9'])
    expect(page).toMatchObject({ total: 3, unreadCount: 2, pendingResponseCount: 1, nextCursor: 'abc', hasMore: true })
  })

  it('contadores o cursor ausentes no tumban la lista', () => {
    const page = parseNotificationsPage({ notifications: [BASE] })
    expect(page).toMatchObject({ total: 0, unreadCount: 0, pendingResponseCount: 0, nextCursor: null, hasMore: false })
  })

  it('hasMore sin cursor no ofrece "Ver más"', () => {
    expect(parseNotificationsPage({ notifications: [], hasMore: true, nextCursor: null }).hasMore).toBe(false)
  })

  it('una respuesta que no es un objeto es un error', () => {
    expect(() => parseNotificationsPage('oops')).toThrow()
    expect(() => parseNotificationsPage(null)).toThrow()
  })
})

describe('parseNotificationDetail', () => {
  it('trae "también lo recibieron" y tolera que falte', () => {
    expect(parseNotificationDetail({ ...BASE, alsoReceivedBy: { count: 2, people: [{ id: 'u', name: 'Ana' }] } })?.alsoReceivedBy).toEqual({
      count: 2,
      people: [{ id: 'u', name: 'Ana' }],
    })
    expect(parseNotificationDetail(BASE)?.alsoReceivedBy).toEqual({ count: 0, people: null })
  })
})

describe('parseNotificationSummary y counters', () => {
  it('lee los contadores y nunca baja de cero', () => {
    expect(parseNotificationSummary({ unread: 12, pendingResponses: 2 })).toEqual({ unread: 12, pendingResponses: 2 })
    expect(parseNotificationSummary({ unread: -4 })).toEqual({ unread: 0, pendingResponses: 0 })
    expect(parseNotificationSummary(undefined)).toEqual({ unread: 0, pendingResponses: 0 })
  })

  it('un evento de contadores incompleto no se aplica', () => {
    expect(parseNotificationCounters({ unread: 3, pendingResponses: 1 })).toEqual({ unread: 3, pendingResponses: 1 })
    expect(parseNotificationCounters({ unread: 3 })).toBeNull()
    expect(parseNotificationCounters(null)).toBeNull()
  })
})

describe('parseNotificationUpdate', () => {
  it('lee los ids y solo los campos que cambiaron', () => {
    expect(
      parseNotificationUpdate({
        ids: ['a', 'b'],
        patch: { status: 'resolved', resolution: 'approved', resolvedBy: { id: 'u', name: 'Carla' }, read: true },
      }),
    ).toEqual({
      ids: ['a', 'b'],
      patch: { status: 'resolved', resolution: 'approved', resolvedBy: { id: 'u', name: 'Carla' }, read: true },
    })
  })

  it('resolvedBy null (venció) se conserva y un valor desconocido se descarta', () => {
    expect(parseNotificationUpdate({ ids: ['a'], patch: { status: 'expired', resolvedBy: null } })?.patch).toEqual({
      status: 'expired',
      resolvedBy: null,
    })
    expect(parseNotificationUpdate({ ids: ['a'], patch: { status: 'archivado', deleted: true } })?.patch).toEqual({ deleted: true })
  })

  it('sin ids válidos no hay actualización', () => {
    expect(parseNotificationUpdate({ ids: [], patch: {} })).toBeNull()
    expect(parseNotificationUpdate({ patch: {} })).toBeNull()
    expect(parseNotificationUpdate('x')).toBeNull()
  })
})
