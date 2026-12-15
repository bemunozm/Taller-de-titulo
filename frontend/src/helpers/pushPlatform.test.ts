import { afterEach, describe, expect, it, vi } from 'vitest'
import { assessPushSupport, detectPlatform, isRunningStandalone, readPlatformEnv, type PlatformEnv } from './pushPlatform'

const UA = {
  iphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  // iPadOS 13+ pide el sitio de escritorio: se presenta como un Mac.
  ipadDesktop:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  android:
    'Mozilla/5.0 (Linux; Android 14; SM-A515F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
  windows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  linux: 'Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0',
}

function env(overrides: Partial<PlatformEnv> = {}): PlatformEnv {
  return {
    userAgent: UA.windows,
    platform: 'Win32',
    maxTouchPoints: 0,
    standalone: false,
    hasServiceWorker: true,
    hasPushManager: true,
    hasNotification: true,
    isSecureContext: true,
    ...overrides,
  }
}

describe('detectPlatform', () => {
  it.each([
    ['iPhone', { userAgent: UA.iphone, platform: 'iPhone', maxTouchPoints: 5 }, 'ios'],
    ['iPad', { userAgent: UA.ipad, platform: 'iPad', maxTouchPoints: 5 }, 'ios'],
    ['iPad pidiendo el sitio de escritorio', { userAgent: UA.ipadDesktop, platform: 'MacIntel', maxTouchPoints: 5 }, 'ios'],
    ['Android', { userAgent: UA.android, platform: 'Linux armv8l', maxTouchPoints: 5 }, 'android'],
    ['Windows', { userAgent: UA.windows, platform: 'Win32', maxTouchPoints: 0 }, 'desktop'],
    ['Mac de verdad (sin pantalla táctil)', { userAgent: UA.mac, platform: 'MacIntel', maxTouchPoints: 0 }, 'desktop'],
    ['Linux', { userAgent: UA.linux, platform: 'Linux x86_64', maxTouchPoints: 0 }, 'desktop'],
    ['algo desconocido', { userAgent: 'curl/8.0', platform: '', maxTouchPoints: 0 }, 'other'],
    ['sin user agent', { userAgent: '', platform: '', maxTouchPoints: 0 }, 'other'],
  ] as const)('reconoce %s', (_name, input, expected) => {
    expect(detectPlatform(input)).toBe(expected)
  })

  it('una entrada enorme se resuelve al instante (sin expresiones regulares)', () => {
    const started = Date.now()

    expect(detectPlatform({ userAgent: 'a'.repeat(1_000_000), platform: '', maxTouchPoints: 0 })).toBe('other')
    expect(Date.now() - started).toBeLessThan(500)
  })
})

describe('assessPushSupport', () => {
  it('iPhone sin agregar a la pantalla de inicio: lleva a la guía de instalación', () => {
    const result = assessPushSupport(env({ userAgent: UA.iphone, platform: 'iPhone', maxTouchPoints: 5, hasPushManager: false }))

    expect(result).toEqual({ status: 'ios-install', platform: 'ios', standalone: false })
  })

  it('iPhone con Vigilia instalada y iOS 16.4+: se puede activar', () => {
    const result = assessPushSupport(env({ userAgent: UA.iphone, platform: 'iPhone', maxTouchPoints: 5, standalone: true }))

    expect(result).toEqual({ status: 'supported', platform: 'ios', standalone: true })
  })

  it('iPhone instalado pero sin PushManager (iOS anterior a 16.4): no compatible, por versión', () => {
    const result = assessPushSupport(
      env({ userAgent: UA.iphone, platform: 'iPhone', maxTouchPoints: 5, standalone: true, hasPushManager: false }),
    )

    expect(result).toEqual({ status: 'unsupported', platform: 'ios', standalone: true, reason: 'ios-too-old' })
  })

  it('Android y computador con todo el soporte: compatible, instalado o no', () => {
    expect(assessPushSupport(env({ userAgent: UA.android, platform: 'Linux armv8l' }))).toMatchObject({ status: 'supported', platform: 'android', standalone: false })
    expect(assessPushSupport(env({ standalone: true }))).toMatchObject({ status: 'supported', platform: 'desktop', standalone: true })
  })

  it.each([
    ['service worker', { hasServiceWorker: false }],
    ['PushManager', { hasPushManager: false }],
    ['Notification', { hasNotification: false }],
  ])('sin %s: no compatible', (_name, overrides) => {
    expect(assessPushSupport(env(overrides))).toMatchObject({ status: 'unsupported', reason: 'no-browser-support' })
  })

  it('sin conexión segura (HTTP): no compatible, y el motivo es ese', () => {
    expect(assessPushSupport(env({ isSecureContext: false }))).toMatchObject({ status: 'unsupported', reason: 'insecure-context' })
  })
})

describe('isRunningStandalone / readPlatformEnv', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    Reflect.deleteProperty(window.navigator, 'standalone')
  })

  it('detecta la app abierta desde la pantalla de inicio por display-mode o por navigator.standalone', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(display-mode: standalone)' }))
    expect(isRunningStandalone()).toBe(true)

    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    expect(isRunningStandalone()).toBe(false)

    Object.defineProperty(window.navigator, 'standalone', { configurable: true, value: true })
    expect(isRunningStandalone()).toBe(true)
  })

  it('sin matchMedia (pruebas) no está instalada y no lanza', () => {
    vi.stubGlobal('matchMedia', undefined)

    expect(isRunningStandalone()).toBe(false)
  })

  it('lee el entorno del navegador una sola vez en un objeto', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }))

    const result = readPlatformEnv()

    expect(result).toMatchObject({ hasNotification: false, standalone: false })
    expect(typeof result.userAgent).toBe('string')
  })
})
