import { describe, expect, it } from 'vitest'
import { makeNotification } from '@/test/notificationFixtures'
import { isStaleSystemNotification, patchSettlesNotifications, settledNotificationIds } from './systemNotifications'

const NOW = Date.parse('2026-12-09T15:00:00.000Z')
const call = (overrides: Partial<{ notificationId: string | null; expiresAt: string | null; eventKey: string | null }> = {}) => ({
  notificationId: 'n-1',
  eventKey: 'intercom.call',
  expiresAt: '2026-12-09T15:05:00.000Z',
  ...overrides,
})

describe('avisos del sistema que ya no sirven', () => {
  it('un llamado vigente y sin resolver se deja (sigue esperando respuesta)', () => {
    expect(isStaleSystemNotification(call(), new Set(), NOW)).toBe(false)
  })

  it('se cierra si su aviso se resolvió o venció (otro integrante respondió)', () => {
    expect(isStaleSystemNotification(call(), new Set(['n-1']), NOW)).toBe(true)
    expect(isStaleSystemNotification(call({ eventKey: 'vehicle.pending' }), new Set(['n-1']), NOW)).toBe(true)
  })

  it('un llamado cuya espera ya terminó se cierra; otros eventos no se cierran por fecha', () => {
    expect(isStaleSystemNotification(call({ expiresAt: '2026-12-09T15:00:00.000Z' }), new Set(), NOW)).toBe(true)
    expect(isStaleSystemNotification(call({ eventKey: 'vehicle.pending', expiresAt: '2026-12-09T14:00:00.000Z' }), new Set(), NOW)).toBe(false)
    expect(isStaleSystemNotification(call({ expiresAt: 'no-es-fecha' }), new Set(), NOW)).toBe(false)
    expect(isStaleSystemNotification(call({ expiresAt: null }), new Set(), NOW)).toBe(false)
  })

  it('settledNotificationIds: solo resueltos o vencidos', () => {
    const ids = settledNotificationIds([
      makeNotification({ id: 'a', status: 'pending' }),
      makeNotification({ id: 'b', status: 'resolved' }),
      makeNotification({ id: 'c', status: 'expired' }),
    ])
    expect([...ids].sort()).toEqual(['b', 'c'])
    expect(settledNotificationIds(undefined).size).toBe(0)
  })

  it.each([
    [{ status: 'resolved' as const }, true],
    [{ status: 'expired' as const }, true],
    [{ deleted: true }, true],
    [{ read: true }, false],
    [{ status: 'pending' as const }, false],
  ])('patchSettlesNotifications(%j) -> %s', (patch, expected) => {
    expect(patchSettlesNotifications(patch)).toBe(expected)
  })
})
