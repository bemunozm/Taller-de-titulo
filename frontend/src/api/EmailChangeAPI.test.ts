import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { ApiError, RATE_LIMIT_MESSAGE } from '@/helpers/httpErrors'
import { cancelEmailChange, confirmEmailChange, requestEmailChange } from './EmailChangeAPI'

const axiosMock = vi.hoisted(() => ({
  api: { get: vi.fn(), post: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/lib/axios', () => ({ default: axiosMock.api }))

function httpError(status: number, data: unknown = {}): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() }
  const response: AxiosResponse = { status, statusText: '', headers: {}, config, data }
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response)
}

const REQUESTED = {
  message: 'Te enviamos un enlace de confirmación a la dirección nueva. Tu correo no cambia hasta que lo abras.',
  pendingEmail: 'n•••@e•••.com',
  pendingEmailExpiresAt: '2026-12-13T15:00:00.000Z',
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('requestEmailChange', () => {
  it('manda el correo nuevo y la contraseña actual a POST /auth/email-change', async () => {
    axiosMock.api.post.mockResolvedValueOnce({ data: REQUESTED })

    const result = await requestEmailChange({ newEmail: 'nuevo@example.com', currentPassword: 'Secreta#123' })

    expect(axiosMock.api.post).toHaveBeenCalledWith('/auth/email-change', { newEmail: 'nuevo@example.com', currentPassword: 'Secreta#123' })
    expect(result).toEqual(REQUESTED)
  })

  it.each([
    'La contraseña no es correcta.',
    'Tu cuenta aún no tiene contraseña. Actívala antes de cambiar el correo.',
    'La dirección nueva es la misma que tu correo actual.',
  ])('un 400 conserva el mensaje del servidor: %s', async (message) => {
    axiosMock.api.post.mockRejectedValueOnce(httpError(400, { statusCode: 400, message, error: 'Bad Request' }))

    const error = await requestEmailChange({ newEmail: 'a@b.cl', currentPassword: 'x' }).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ message, status: 400 })
  })

  it('el límite por hora conserva su mensaje propio', async () => {
    const message = 'Pediste demasiados cambios de correo. Inténtalo de nuevo más tarde.'
    axiosMock.api.post.mockRejectedValueOnce(httpError(429, { statusCode: 429, message }))

    await expect(requestEmailChange({ newEmail: 'a@b.cl', currentPassword: 'x' })).rejects.toMatchObject({ message, status: 429 })
  })

  it('el 429 del limitador de la ruta se muestra con el mensaje amable', async () => {
    axiosMock.api.post.mockRejectedValueOnce(httpError(429, { statusCode: 429, message: 'ThrottlerException: Too Many Requests' }))

    await expect(requestEmailChange({ newEmail: 'a@b.cl', currentPassword: 'x' })).rejects.toMatchObject({ message: RATE_LIMIT_MESSAGE, status: 429 })
  })

  it('un 429 con Retry-After lleva la espera en segundos', async () => {
    const error = httpError(429, { statusCode: 429, message: 'Pediste demasiados cambios de correo. Inténtalo de nuevo más tarde.' })
    error.response!.headers = { 'retry-after': '120' }
    axiosMock.api.post.mockRejectedValueOnce(error)

    await expect(requestEmailChange({ newEmail: 'a@b.cl', currentPassword: 'x' })).rejects.toMatchObject({ status: 429, retryAfterSeconds: 120 })
  })

  it('una respuesta que no es la del contrato falla en vez de parecer un éxito', async () => {
    axiosMock.api.post.mockResolvedValueOnce({ data: { message: 'ok' } })

    await expect(requestEmailChange({ newEmail: 'a@b.cl', currentPassword: 'x' })).rejects.toBeInstanceOf(ApiError)
  })
})

describe('cancelEmailChange', () => {
  it('cancela con DELETE /auth/email-change', async () => {
    axiosMock.api.delete.mockResolvedValueOnce({ data: { message: 'Cancelamos el cambio de correo pendiente.', cancelled: true } })

    await expect(cancelEmailChange()).resolves.toEqual({ message: 'Cancelamos el cambio de correo pendiente.', cancelled: true })
    expect(axiosMock.api.delete).toHaveBeenCalledWith('/auth/email-change')
  })

  it('un 5xx se muestra con un texto en español', async () => {
    axiosMock.api.delete.mockRejectedValueOnce(httpError(500, {}))

    await expect(cancelEmailChange()).rejects.toMatchObject({ message: 'No pudimos cancelar el cambio de correo. Inténtalo de nuevo.', status: 500 })
  })
})

describe('confirmEmailChange', () => {
  it('manda solo el token a POST /auth/email-change/confirm', async () => {
    const confirmed = { message: 'Tu correo se cambió.', email: 'n•••@e•••.com', sessionKept: true, otherSessionsRevoked: true }
    axiosMock.api.post.mockResolvedValueOnce({ data: confirmed })

    await expect(confirmEmailChange('tok-abc')).resolves.toEqual(confirmed)
    expect(axiosMock.api.post).toHaveBeenCalledWith('/auth/email-change/confirm', { token: 'tok-abc' })
  })

  it('el 400 genérico llega tal cual', async () => {
    const message = 'El enlace no es válido o ya venció. Pide el cambio de correo otra vez desde Mi perfil.'
    axiosMock.api.post.mockRejectedValueOnce(httpError(400, { statusCode: 400, message, error: 'Bad Request' }))

    await expect(confirmEmailChange('malo')).rejects.toMatchObject({ message, status: 400 })
  })

  it('sin respuesta del servidor (red caída) deja status null y un texto en español', async () => {
    axiosMock.api.post.mockRejectedValueOnce(new AxiosError('Network Error', 'ERR_NETWORK'))

    await expect(confirmEmailChange('tok')).rejects.toMatchObject({
      message: expect.stringContaining('No pudimos confirmar el cambio de correo'),
      status: null,
    })
  })
})
