import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  VERSION_CHECK_MIN_GAP_MS,
  fetchDeployedVersion,
  getBuildVersion,
  isNewVersion,
  parseVersionPayload,
  shouldCheckVersion,
  shouldReloadOnNavigation,
} from './appVersion'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('getBuildVersion', () => {
  it('es null cuando no hay constante (dev y tests)', () => {
    expect(getBuildVersion()).toBeNull()
  })

  it('devuelve el id del build cuando está definida', () => {
    vi.stubGlobal('__APP_VERSION__', 'abc-123')
    expect(getBuildVersion()).toBe('abc-123')
  })
})

describe('parseVersionPayload', () => {
  it('lee el id de un version.json válido', () => {
    expect(parseVersionPayload({ version: 'x1' })).toBe('x1')
  })

  it.each([null, undefined, 'x1', 7, {}, { version: '' }, { version: 3 }])('rechaza %j', (payload) => {
    expect(parseVersionPayload(payload)).toBeNull()
  })
})

describe('isNewVersion', () => {
  it('es true solo con dos ids conocidos y distintos', () => {
    expect(isNewVersion('a', 'b')).toBe(true)
    expect(isNewVersion('a', 'a')).toBe(false)
  })

  it('ante un id desconocido no hay versión nueva', () => {
    expect(isNewVersion(null, 'b')).toBe(false)
    expect(isNewVersion('a', null)).toBe(false)
    expect(isNewVersion(null, null)).toBe(false)
  })
})

describe('shouldCheckVersion', () => {
  it('consulta si nunca se consultó', () => {
    expect(shouldCheckVersion(null, 1_000)).toBe(true)
  })

  it('no consulta antes del tiempo mínimo y sí al cumplirlo', () => {
    expect(shouldCheckVersion(1_000, 1_000 + VERSION_CHECK_MIN_GAP_MS - 1)).toBe(false)
    expect(shouldCheckVersion(1_000, 1_000 + VERSION_CHECK_MIN_GAP_MS)).toBe(true)
  })
})

describe('shouldReloadOnNavigation', () => {
  it('recarga solo con versión nueva y otra ruta', () => {
    expect(shouldReloadOnNavigation('/a', '/b', true)).toBe(true)
    expect(shouldReloadOnNavigation('/a', '/a', true)).toBe(false)
    expect(shouldReloadOnNavigation('/a', '/b', false)).toBe(false)
  })
})

describe('fetchDeployedVersion', () => {
  it('consulta /version.json sin caché y devuelve el id', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ version: 'v2' }) })
    vi.stubGlobal('fetch', fetchMock)

    await expect(fetchDeployedVersion()).resolves.toBe('v2')
    expect(fetchMock).toHaveBeenCalledWith('/version.json', { cache: 'no-store' })
  })

  it('devuelve null si falla la red', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    await expect(fetchDeployedVersion()).resolves.toBeNull()
  })

  it('devuelve null con una respuesta no ok', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: () => Promise.resolve({ version: 'v2' }) }))
    await expect(fetchDeployedVersion()).resolves.toBeNull()
  })

  it('devuelve null con JSON inválido', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: () => Promise.reject(new SyntaxError('bad json')) }))
    await expect(fetchDeployedVersion()).resolves.toBeNull()
  })
})
