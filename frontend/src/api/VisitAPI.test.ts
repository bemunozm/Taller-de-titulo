import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import type { CreateVisitFormData } from '@/types/index'
import {
  cancelVisit,
  checkInVisit,
  checkOutVisit,
  createVisit,
  getMyRecentChecks,
  lookupVisit,
  updateVisit,
  VisitApiError,
} from './VisitAPI'

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

beforeEach(() => {
  vi.clearAllMocks()
})

function httpError(status: number, data: unknown): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() }
  const response: AxiosResponse = { status, statusText: '', headers: {}, config, data }
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_RESPONSE', config, undefined, response)
}

const ID = '22222222-2222-4222-8222-222222222222'

describe('VisitAPI: errores del backend', () => {
  it.each([
    ['cancelar', () => cancelVisit(ID), 'post', 'No se puede cancelar la visita: está activa'],
    ['check-in', () => checkInVisit(ID), 'post', 'No se puede registrar la entrada: la visita está cancelada'],
    ['check-out', () => checkOutVisit(ID), 'post', 'La visita cambió mientras se registraba la salida; vuelve a intentarlo'],
    ['editar', () => updateVisit({ id: ID, formData: {} }), 'patch', 'No se puede editar la visita: está activa'],
  ] as const)('%s: propaga el mensaje del 409 tal cual', async (_action, call, method, message) => {
    apiMock[method].mockRejectedValueOnce(
      httpError(409, { statusCode: 409, message, error: 'Conflict' }),
    )

    await expect(call()).rejects.toMatchObject({ message })
  })

  it('une los mensajes de validación (message: string[])', async () => {
    apiMock.patch.mockRejectedValueOnce(
      httpError(400, { statusCode: 400, message: ['validFrom must be a date', 'maxUses must be >= 1'] }),
    )

    await expect(updateVisit({ id: ID, formData: {} })).rejects.toMatchObject({
      message: 'validFrom must be a date. maxUses must be >= 1',
    })
  })

  it('usa el fallback de la acción si la respuesta no trae mensaje', async () => {
    apiMock.post.mockRejectedValueOnce(httpError(502, '<html>Bad Gateway</html>'))

    await expect(cancelVisit(ID)).rejects.toMatchObject({ message: 'Error al cancelar la visita' })
  })

  it('usa el fallback de la acción si no hubo respuesta (red caída)', async () => {
    apiMock.post.mockRejectedValueOnce(new AxiosError('Network Error', 'ERR_NETWORK'))

    await expect(checkInVisit(ID)).rejects.toMatchObject({ message: 'Error al realizar el check-in' })
  })
})

describe('lookupVisit', () => {
  it('manda el código en el cuerpo, nunca en la URL', async () => {
    apiMock.post.mockResolvedValueOnce({ data: {} })

    await lookupVisit('K7MQ2RX9')

    expect(apiMock.post).toHaveBeenCalledWith('/visits/lookup', { code: 'K7MQ2RX9' })
    expect(apiMock.get).not.toHaveBeenCalled()
  })

  it('un contenido raro del QR viaja como dato, sin tocar la ruta', async () => {
    apiMock.post.mockResolvedValueOnce({ data: {} })

    await lookupVisit('../users?x=1#y')

    expect(apiMock.post).toHaveBeenCalledWith('/visits/lookup', { code: '../users?x=1#y' })
  })

  it.each([404, 403, 429, 400])('un %i llega como VisitApiError con su estado HTTP y el mensaje del backend', async (status) => {
    apiMock.post.mockRejectedValueOnce(httpError(status, { statusCode: status, message: 'Mensaje del servidor' }))

    const error: unknown = await lookupVisit('K7MQ2RX9').catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(VisitApiError)
    expect(error).toMatchObject({ status, message: 'Mensaje del servidor' })
  })

  it('una red caída llega con estado null y el mensaje de respaldo', async () => {
    apiMock.post.mockRejectedValueOnce(new AxiosError('Network Error', 'ERR_NETWORK'))

    await expect(lookupVisit('K7MQ2RX9')).rejects.toMatchObject({ status: null, message: 'Error al buscar la visita' })
  })
})

describe('VisitApiError en el resto de las llamadas', () => {
  it('un 409 al registrar la entrada conserva su estado y su mensaje', async () => {
    apiMock.post.mockRejectedValueOnce(httpError(409, { message: 'La visita cambió mientras se registraba la entrada' }))

    await expect(checkInVisit(ID)).rejects.toMatchObject({
      status: 409,
      message: 'La visita cambió mientras se registraba la entrada',
    })
  })
})

describe('getMyRecentChecks', () => {
  it('pide GET /visits/my-recent-checks y entrega la lista', async () => {
    const items = [{ id: 'c1', visitId: 'v1', visitorName: 'Ana Silva', kind: 'check-in', at: '2026-12-05T17:52:00.000Z' }]
    apiMock.get.mockResolvedValueOnce({ data: { items } })

    await expect(getMyRecentChecks()).resolves.toEqual(items)
    expect(apiMock.get).toHaveBeenCalledWith('/visits/my-recent-checks')
  })

  it('una respuesta sin lista se trata como vacía', async () => {
    apiMock.get.mockResolvedValueOnce({ data: {} })

    await expect(getMyRecentChecks()).resolves.toEqual([])
  })

  it('un error propaga el estado HTTP', async () => {
    apiMock.get.mockRejectedValueOnce(httpError(500, {}))

    await expect(getMyRecentChecks()).rejects.toMatchObject({ status: 500 })
  })
})

describe('createVisit: Idempotency-Key', () => {
  const BODY = { visitorName: 'Pedro Soto' } as unknown as CreateVisitFormData
  const KEY = '77777777-7777-4777-8777-777777777777'

  it('envía la clave en la cabecera Idempotency-Key', async () => {
    apiMock.post.mockResolvedValueOnce({ data: { id: ID } })

    await createVisit(BODY, KEY)

    expect(apiMock.post).toHaveBeenCalledWith('/visits', BODY, { headers: { 'Idempotency-Key': KEY } })
  })

  it('sin clave no agrega cabecera', async () => {
    apiMock.post.mockResolvedValueOnce({ data: { id: ID } })

    await createVisit(BODY)

    expect(apiMock.post).toHaveBeenCalledWith('/visits', BODY, undefined)
  })

  it('un 400 por clave inválida conserva el mensaje del servidor', async () => {
    apiMock.post.mockRejectedValueOnce(httpError(400, { message: 'Idempotency-Key must be a UUID' }))

    await expect(createVisit(BODY, 'no-es-uuid')).rejects.toMatchObject({
      status: 400,
      message: 'Idempotency-Key must be a UUID',
    })
  })

  it('sin respuesta el error trae status null (resultado incierto) y el mensaje genérico', async () => {
    apiMock.post.mockRejectedValueOnce(new AxiosError('Network Error', 'ERR_NETWORK'))

    await expect(createVisit(BODY, KEY)).rejects.toMatchObject({ status: null, message: 'Error al crear la visita' })
  })
})
