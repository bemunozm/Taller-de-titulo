import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AxiosError, type AxiosResponse } from 'axios'
import { ApiError } from '@/helpers/httpErrors'
import { getFeedbackAvailability, sendFeedback } from './FeedbackAPI'

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: http }))

function failure(status: number, data: unknown): AxiosError {
  return new AxiosError('x', 'ERR', undefined, undefined, { status, data, headers: {}, statusText: '', config: {} } as unknown as AxiosResponse)
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('FeedbackAPI', () => {
  it('lee la disponibilidad y exige la forma del contrato', async () => {
    http.get.mockResolvedValueOnce({ data: { enabled: true } })
    await expect(getFeedbackAvailability()).resolves.toBe(true)
    expect(http.get).toHaveBeenCalledWith('/feedback/availability')

    http.get.mockResolvedValueOnce({ data: { enabled: 'si' } })
    await expect(getFeedbackAvailability()).rejects.toBeInstanceOf(ApiError)
  })

  it('envía el cuerpo tal cual y acepta el 202 { received: true }', async () => {
    http.post.mockResolvedValueOnce({ data: { received: true } })
    await expect(sendFeedback({ category: 'idea', message: 'hola' })).resolves.toBeUndefined()
    expect(http.post).toHaveBeenCalledWith('/feedback', { category: 'idea', message: 'hola' })
  })

  it('un 2xx cuyo cuerpo no cumple { received: true } cuenta como enviado (no se pide reenviar)', async () => {
    for (const data of [{}, '', null, { received: false }, { ok: 1 }]) {
      http.post.mockResolvedValueOnce({ data })
      await expect(sendFeedback({ category: 'idea', message: 'hola' })).resolves.toBeUndefined()
    }
    expect(http.post).toHaveBeenCalledTimes(5)
  })

  it('un 400 con message[] muestra el primer mensaje', async () => {
    http.post.mockRejectedValueOnce(failure(400, { message: ['context.path debe empezar con /', 'otro'] }))
    await expect(sendFeedback({ category: 'idea', message: 'x' })).rejects.toMatchObject({ status: 400, message: 'context.path debe empezar con /' })
  })

  it('un 429 conserva el mensaje del servidor', async () => {
    http.post.mockRejectedValueOnce(failure(429, { message: 'Enviaste varios comentarios seguidos. Inténtalo de nuevo más tarde.' }))
    await expect(sendFeedback({ category: 'idea', message: 'x' })).rejects.toMatchObject({ status: 429, message: 'Enviaste varios comentarios seguidos. Inténtalo de nuevo más tarde.' })
  })
})
