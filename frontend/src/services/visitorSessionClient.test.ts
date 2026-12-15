import { describe, expect, it, vi } from 'vitest'
import type { KioskQrRedeemResult } from '@/api/ConciergeAPI'
import type { VisitorSession } from '@/api/VisitorAccessAPI'
import { ApiError } from '@/helpers/httpErrors'
import {
  SESSION_RENEW_MARGIN_MS,
  VisitorAccessGoneError,
  VisitorRequestError,
  VisitorSessionClient,
  type VisitorSessionDeps,
} from './visitorSessionClient'

// CI has no VITE_API_URL: the real client would throw on import (the client imports the real API module).
vi.mock('@/lib/axios', () => ({ default: { post: vi.fn(), get: vi.fn() } }))

const START = Date.parse('2026-12-15T12:00:00.000Z')
const TWENTY_MIN = 20 * 60_000

function session(token: string, now: number): VisitorSession {
  return { visitorToken: token, expiresAt: new Date(now + TWENTY_MIN).toISOString(), condominium: { name: 'San Lorenzo' } }
}

const GRANTED: KioskQrRedeemResult = { status: 'granted', access: 'pedestrian', doorOpened: true }

function setup(overrides: Partial<VisitorSessionDeps> = {}) {
  const clock = { now: START }
  let counter = 0
  const open = vi.fn(async () => session(`vt-${(counter += 1)}`, clock.now))
  const redeem = vi.fn(async (): Promise<KioskQrRedeemResult> => GRANTED)
  const client = new VisitorSessionClient('access-token', { open, redeem, now: () => clock.now, ...overrides })
  return { client, open, redeem, clock }
}

describe('VisitorSessionClient: sesión', () => {
  it('abre la sesión con el token de acceso y devuelve el condominio', async () => {
    const { client, open } = setup()
    const result = await client.ensureSession()
    expect(open).toHaveBeenCalledWith('access-token')
    expect(result.condominium.name).toBe('San Lorenzo')
  })

  it('aperturas simultáneas comparten una sola (StrictMode monta dos veces)', async () => {
    const { client, open } = setup()
    await Promise.all([client.ensureSession(), client.ensureSession()])
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('reutiliza la sesión mientras le queda más que el margen de renovación', async () => {
    const { client, open, clock } = setup()
    await client.ensureSession()
    clock.now += TWENTY_MIN - SESSION_RENEW_MARGIN_MS - 1_000
    await client.ensureSession()
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('renueva antes de que venza y canjea con la sesión nueva', async () => {
    const { client, open, redeem, clock } = setup()
    await client.ensureSession()
    clock.now += TWENTY_MIN - SESSION_RENEW_MARGIN_MS + 1_000
    await client.redeem('K7MQ2RX9')
    expect(open).toHaveBeenCalledTimes(2)
    expect(redeem).toHaveBeenCalledWith('vt-2', 'K7MQ2RX9')
  })

  it('un 404 al abrir deja el acceso sin vigencia y no vuelve a intentar', async () => {
    const open = vi.fn().mockRejectedValue(new ApiError('x', 404))
    const { client } = setup({ open })
    await expect(client.ensureSession()).rejects.toBeInstanceOf(VisitorAccessGoneError)
    await expect(client.ensureSession()).rejects.toBeInstanceOf(VisitorAccessGoneError)
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('un fallo de red al abrir se clasifica y permite reintentar a mano', async () => {
    const open = vi.fn().mockRejectedValueOnce(new ApiError('x', null, null, null, true)).mockResolvedValueOnce(session('vt-9', START))
    const { client } = setup({ open })
    await expect(client.ensureSession()).rejects.toMatchObject({ kind: 'offline' })
    await expect(client.ensureSession()).resolves.toMatchObject({ visitorToken: 'vt-9' })
  })
})

describe('VisitorSessionClient: canje', () => {
  it('manda el token de sesión y el código, y devuelve el resultado del servidor', async () => {
    const { client, redeem } = setup()
    await expect(client.redeem('K7MQ2RX9')).resolves.toEqual(GRANTED)
    expect(redeem).toHaveBeenCalledWith('vt-1', 'K7MQ2RX9')
  })

  it('ante un 401 reabre la sesión y reintenta UNA sola vez', async () => {
    const redeem = vi.fn().mockRejectedValueOnce(new ApiError('x', 401)).mockResolvedValueOnce(GRANTED)
    const { client, open } = setup({ redeem })
    await expect(client.redeem('K7MQ2RX9')).resolves.toEqual(GRANTED)
    expect(open).toHaveBeenCalledTimes(2)
    expect(redeem).toHaveBeenNthCalledWith(1, 'vt-1', 'K7MQ2RX9')
    expect(redeem).toHaveBeenNthCalledWith(2, 'vt-2', 'K7MQ2RX9')
  })

  it('un segundo 401 no entra en bucle: sale como fallo de sesión', async () => {
    const redeem = vi.fn().mockRejectedValue(new ApiError('x', 401))
    const { client, open } = setup({ redeem })
    await expect(client.redeem('K7MQ2RX9')).rejects.toMatchObject({ kind: 'session' })
    expect(redeem).toHaveBeenCalledTimes(2)
    expect(open).toHaveBeenCalledTimes(2)
  })

  it('un 429 por token inválido repetido (en vez de 401) NO dispara la renovación: sale como "intenta más tarde"', async () => {
    const tooMany = new ApiError('Demasiados intentos con un enlace de acceso inválido. Intenta más tarde.', 429)
    const redeem = vi.fn().mockRejectedValue(tooMany)
    const { client, open } = setup({ redeem })
    await expect(client.redeem('K7MQ2RX9')).rejects.toMatchObject({ kind: 'rate-limited' })
    expect(redeem).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('request(): un 429 sale tal cual, sin reabrir la sesión ni reintentar', async () => {
    const tooMany = new ApiError('Demasiados intentos con un enlace de acceso inválido. Intenta más tarde.', 429)
    const { client, open } = setup()
    const run = vi.fn().mockRejectedValue(tooMany)
    await expect(client.request(run)).rejects.toBe(tooMany)
    expect(run).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('renovar presenta la sesión vigente; si el servidor responde 429 no hay otro intento', async () => {
    const open = vi
      .fn()
      .mockResolvedValueOnce(session('vt-1', START))
      .mockRejectedValueOnce(new ApiError('Demasiados intentos con un enlace de acceso inválido. Intenta más tarde.', 429))
    const { client } = setup({ open })
    await client.ensureSession()
    await expect(client.renew()).rejects.toMatchObject({ kind: 'rate-limited' })
    expect(open).toHaveBeenCalledTimes(2)
    expect(open).toHaveBeenLastCalledWith('access-token', 'vt-1')
  })

  it('si al reabrir la sesión da 404, el afiche ya no está vigente', async () => {
    const open = vi.fn().mockResolvedValueOnce(session('vt-1', START)).mockRejectedValueOnce(new ApiError('x', 404))
    const redeem = vi.fn().mockRejectedValue(new ApiError('x', 401))
    const { client } = setup({ open, redeem })
    await expect(client.redeem('K7MQ2RX9')).rejects.toBeInstanceOf(VisitorAccessGoneError)
    expect(redeem).toHaveBeenCalledTimes(1)
  })

  it.each([
    [new ApiError('x', null, null, null, true), 'offline'],
    [new ApiError('x', 429), 'rate-limited'],
    [new ApiError('x', 503), 'server'],
    [new ApiError('x', 400), 'unexpected'],
  ])('clasifica el error %# como %s sin reintentar', async (error, kind) => {
    const redeem = vi.fn().mockRejectedValue(error)
    const { client } = setup({ redeem })
    const failure = await client.redeem('K7MQ2RX9').catch((caught: unknown) => caught)
    expect(failure).toBeInstanceOf(VisitorRequestError)
    expect(failure).toMatchObject({ kind })
    expect(redeem).toHaveBeenCalledTimes(1)
  })
})
