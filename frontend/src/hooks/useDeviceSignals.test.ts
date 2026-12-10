import { describe, expect, it, vi } from 'vitest'
import { deriveNotificationSignal } from './useDeviceSignals'

vi.mock('@/hooks/usePushChannel', () => ({ usePushChannel: vi.fn() }))
vi.mock('@/hooks/useInstallPrompt', () => ({ useInstallPrompt: vi.fn() }))

describe('deriveNotificationSignal', () => {
  it('activo: este equipo ya recibe avisos', () => {
    expect(deriveNotificationSignal('active')).toBe('active')
  })

  it('listo, bloqueado o iPhone sin instalar: se pueden lograr, es un pendiente de la persona', () => {
    expect(deriveNotificationSignal('ready')).toBe('pending')
    expect(deriveNotificationSignal('blocked')).toBe('pending')
    expect(deriveNotificationSignal('ios-install')).toBe('pending')
  })

  it('canal apagado, equipo sin soporte o servidor sin respuesta: no disponible, no es un pendiente', () => {
    expect(deriveNotificationSignal('disabled')).toBe('unavailable')
    expect(deriveNotificationSignal('unsupported')).toBe('unavailable')
    expect(deriveNotificationSignal('unavailable')).toBe('unavailable')
  })

  it('mientras se averigua no afirma nada', () => {
    expect(deriveNotificationSignal('loading')).toBeUndefined()
  })
})
