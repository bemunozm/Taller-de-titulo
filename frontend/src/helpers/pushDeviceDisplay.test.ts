import { describe, expect, it } from 'vitest'
import type { PushDevice } from '@/types/notificationSettings'
import {
  STALE_DEVICE_DAYS,
  describeLastActivity,
  isPhoneLabel,
  isStaleDevice,
  sortDevices,
} from './pushDeviceDisplay'

const NOW = Date.parse('2026-12-09T15:00:00Z')
const daysAgo = (days: number) => new Date(NOW - days * 24 * 60 * 60 * 1000).toISOString()

function device(overrides: Partial<PushDevice> = {}): PushDevice {
  return { id: 'd1', label: 'Chrome en Android', createdAt: null, lastSeenAt: daysAgo(0), lastSuccessAt: null, current: false, ...overrides }
}

describe('describeLastActivity', () => {
  it.each([
    [0, 'activo hoy'],
    [1, 'activo ayer'],
    [3, 'activo hace 3 días'],
    [STALE_DEVICE_DAYS - 1, `activo hace ${STALE_DEVICE_DAYS - 1} días`],
    [STALE_DEVICE_DAYS, `sin actividad hace ${STALE_DEVICE_DAYS} días`],
    [40, 'sin actividad hace 40 días'],
  ])('hace %i días: %s', (days, expected) => {
    expect(describeLastActivity(device({ lastSeenAt: daysAgo(days) }), NOW)).toBe(expected)
  })

  it('sin fecha o con una fecha inválida no inventa un dato', () => {
    expect(describeLastActivity(device({ lastSeenAt: null }), NOW)).toBe('sin actividad registrada')
    expect(describeLastActivity(device({ lastSeenAt: 'no-es-fecha' }), NOW)).toBe('sin actividad registrada')
  })

  it('una fecha en el futuro (reloj desfasado) cuenta como hoy', () => {
    expect(describeLastActivity(device({ lastSeenAt: daysAgo(-2) }), NOW)).toBe('activo hoy')
  })
})

describe('isStaleDevice', () => {
  it('avisa que puede no recibir avisos desde el umbral de días sin actividad', () => {
    expect(isStaleDevice(device({ lastSeenAt: daysAgo(STALE_DEVICE_DAYS - 1) }), NOW)).toBe(false)
    expect(isStaleDevice(device({ lastSeenAt: daysAgo(STALE_DEVICE_DAYS) }), NOW)).toBe(true)
    expect(isStaleDevice(device({ lastSeenAt: null }), NOW)).toBe(false)
  })
})

describe('isPhoneLabel', () => {
  it.each([
    ['Chrome en Android', true],
    ['Safari en iPhone', true],
    ['Safari en iPad', true],
    ['Chrome en Windows', false],
    ['Edge en macOS', false],
  ])('%s', (label, expected) => {
    expect(isPhoneLabel(label)).toBe(expected)
  })
})

describe('sortDevices', () => {
  it('pone primero este equipo y luego los más recientes, sin modificar el arreglo original', () => {
    const old = device({ id: 'old', lastSeenAt: daysAgo(10) })
    const recent = device({ id: 'recent', lastSeenAt: daysAgo(1) })
    const mine = device({ id: 'mine', current: true, lastSeenAt: daysAgo(5) })
    const input = [old, recent, mine]

    expect(sortDevices(input).map((item) => item.id)).toEqual(['mine', 'recent', 'old'])
    expect(input.map((item) => item.id)).toEqual(['old', 'recent', 'mine'])
  })
})
