import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { endVisitorCall, endVisitorCallOnUnload, fetchVisitorCallStatus, startVisitorCall, VisitorCallRejectedError } from './VisitorCallAPI'

const apiMock = vi.hoisted(() => ({ post: vi.fn() }))
// CI has no VITE_API_URL: the real client would throw on import.
vi.mock('@/lib/axios', () => ({ default: apiMock }))

function httpError(status: number, data: unknown = {}): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() }
  const response: AxiosResponse = { status, statusText: '', headers: {}, config, data }
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response)
}

const REQUEST = { houseNumber: 'A-303', sdpOffer: 'v=0 offer' }

beforeEach(() => {
  apiMock.post.mockReset()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('VisitorCallAPI', () => {
  it('inicia con X-Visitor-Token, sin cookie, y valida la respuesta', async () => {
    apiMock.post.mockResolvedValue({ data: { sessionId: 's-1', sdpAnswer: 'v=0 answer', maxCallSeconds: 360 } })
    await expect(startVisitorCall('vt-1', REQUEST)).resolves.toEqual({ sessionId: 's-1', sdpAnswer: 'v=0 answer', maxCallSeconds: 360 })
    expect(apiMock.post).toHaveBeenCalledWith(
      '/concierge/voice/sessions',
      REQUEST,
      expect.objectContaining({ headers: { 'X-Visitor-Token': 'vt-1' }, withCredentials: false }),
    )
  })

  it.each(['call_already_active', 'line_busy', 'house_unavailable', 'daily_limit_reached', 'too_many_calls'] as const)(
    'el code "%s" del cuerpo sale como rechazo tipado',
    async (code) => {
      apiMock.post.mockRejectedValue(httpError(code.startsWith('d') || code === 'too_many_calls' ? 429 : 409, { statusCode: 409, message: 'x', code }))
      const error = await startVisitorCall('vt-1', REQUEST).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(VisitorCallRejectedError)
      expect(error).toMatchObject({ code })
    },
  )

  it('un 429 sin code y un 401 salen como ApiError con su estado', async () => {
    apiMock.post.mockRejectedValueOnce(httpError(429, { statusCode: 429, message: 'Demasiados intentos' }))
    await expect(startVisitorCall('vt-1', REQUEST)).rejects.toMatchObject({ status: 429 })
    apiMock.post.mockRejectedValueOnce(httpError(401))
    const error = await startVisitorCall('vt-1', REQUEST).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 401 })
  })

  it('termina y consulta el estado con el token del visitante', async () => {
    apiMock.post.mockResolvedValue({ data: { active: true } })
    await endVisitorCall('vt-1', 's/1', 'completed')
    expect(apiMock.post).toHaveBeenCalledWith('/concierge/voice/sessions/s%2F1/end', { reason: 'completed' }, expect.objectContaining({ headers: { 'X-Visitor-Token': 'vt-1' } }))
    await expect(fetchVisitorCallStatus('vt-1', 's-1')).resolves.toEqual({ active: true })
    expect(apiMock.post).toHaveBeenLastCalledWith('/concierge/session/s-1/status', undefined, expect.objectContaining({ withCredentials: false }))
  })

  it('al cerrar la página termina con fetch keepalive y el header (sendBeacon no admite cabeceras)', () => {
    vi.stubEnv('VITE_API_URL', 'https://api.test/api/v1/')
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)
    endVisitorCallOnUnload('vt-1', 's-1')
    expect(fetchMock).toHaveBeenCalledWith('https://api.test/api/v1/concierge/voice/sessions/s-1/end', {
      method: 'POST',
      keepalive: true,
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json', 'X-Visitor-Token': 'vt-1' },
      body: JSON.stringify({ reason: 'cancelled' }),
    })
  })
})
