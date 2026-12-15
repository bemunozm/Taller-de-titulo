import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { ApiError } from '@/helpers/httpErrors'
import {
  PENDING_ALREADY_RESPONDED_MESSAGE,
  PENDING_EXPIRED_MESSAGE,
  PENDING_GATE_FORBIDDEN_MESSAGE,
  isPendingAlreadyRespondedError,
  parsePendingResponse,
  respondToPendingDetection,
} from './PendingDetectionsAPI'

const apiMock = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

beforeEach(() => {
  vi.clearAllMocks()
})

function httpError(status: number, data: unknown): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() }
  const response: AxiosResponse = { status, statusText: '', headers: {}, config, data }
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response)
}

const ATTEMPT_ID = '11111111-1111-4111-8111-111111111111'

describe('respondToPendingDetection', () => {
  it('envía la decisión a PATCH /detections/pending/:id/respond', async () => {
    apiMock.patch.mockResolvedValueOnce({ data: { ok: true } })

    await respondToPendingDetection(ATTEMPT_ID, 'approved', 'Aprobado')

    expect(apiMock.patch).toHaveBeenCalledWith(`/detections/pending/${ATTEMPT_ID}/respond`, {
      decision: 'approved',
      response: 'Aprobado',
    })
  })

  it('409 (segunda respuesta): ApiError con un mensaje claro', async () => {
    apiMock.patch.mockRejectedValueOnce(httpError(409, { message: 'Conflict' }))

    const error = await respondToPendingDetection(ATTEMPT_ID, 'denied').catch((reason: unknown) => reason)

    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 409, message: PENDING_ALREADY_RESPONDED_MESSAGE })
    expect(isPendingAlreadyRespondedError(error)).toBe(true)
  })

  it('400 (vencida): no es un "ya respondida"', async () => {
    apiMock.patch.mockRejectedValueOnce(httpError(400, {}))

    const error = await respondToPendingDetection(ATTEMPT_ID, 'approved').catch((reason: unknown) => reason)

    expect(error).toMatchObject({ status: 400, message: PENDING_EXPIRED_MESSAGE })
    expect(isPendingAlreadyRespondedError(error)).toBe(false)
  })
})

describe('respondToPendingDetection: resultado del portón (gate)', () => {
  it('al aprobar entrega gate con opened y modules', async () => {
    apiMock.patch.mockResolvedValueOnce({ data: { attempt: {}, decision: 'approved', gate: { opened: true, modules: 2 } } })

    await expect(respondToPendingDetection(ATTEMPT_ID, 'approved')).resolves.toEqual({ gate: { opened: true, modules: 2 } })
  })

  it('opened en falso con 0 módulos', async () => {
    apiMock.patch.mockResolvedValueOnce({ data: { decision: 'approved', gate: { opened: false, modules: 0 } } })

    await expect(respondToPendingDetection(ATTEMPT_ID, 'approved')).resolves.toEqual({ gate: { opened: false, modules: 0 } })
  })

  it.each([
    ['sin el campo (servidor anterior)', { decision: 'approved' }],
    ['gate null (rechazo)', { decision: 'denied', gate: null }],
    ['gate con otra forma', { decision: 'approved', gate: { opened: 'si' } }],
    ['gate que no es objeto', { decision: 'approved', gate: 'abierto' }],
    ['cuerpo vacío', undefined],
    ['cuerpo que no es objeto', 'ok'],
  ])('%s: gate es null y no falla', async (_label, body) => {
    apiMock.patch.mockResolvedValueOnce({ data: body })

    await expect(respondToPendingDetection(ATTEMPT_ID, 'approved')).resolves.toEqual({ gate: null })
  })

  it('sin modules infiere 1 si abrió y 0 si no', () => {
    expect(parsePendingResponse({ gate: { opened: true } })).toEqual({ gate: { opened: true, modules: 1 } })
    expect(parsePendingResponse({ gate: { opened: false } })).toEqual({ gate: { opened: false, modules: 0 } })
  })
})

describe('respondToPendingDetection: 403 sin permiso de apertura', () => {
  it('usa el mensaje del servidor si viene y, si no, el de por defecto', async () => {
    apiMock.patch.mockRejectedValueOnce(httpError(403, { message: 'Falta el permiso de apertura' }))
    await expect(respondToPendingDetection(ATTEMPT_ID, 'approved')).rejects.toMatchObject({
      status: 403,
      message: 'Falta el permiso de apertura',
    })

    apiMock.patch.mockRejectedValueOnce(httpError(403, {}))
    await expect(respondToPendingDetection(ATTEMPT_ID, 'approved')).rejects.toMatchObject({
      status: 403,
      message: PENDING_GATE_FORBIDDEN_MESSAGE,
    })
  })
})

describe('respondToPendingDetection: openGate', () => {
  it('con openGate: false al aprobar lo envía en el cuerpo', async () => {
    apiMock.patch.mockResolvedValueOnce({ data: { decision: 'approved', gate: null } })

    await respondToPendingDetection(ATTEMPT_ID, 'approved', 'Aprobado', { openGate: false })

    expect(apiMock.patch.mock.calls[0][1]).toEqual({ decision: 'approved', response: 'Aprobado', openGate: false })
  })

  it.each([
    ['sin opciones', 'approved', undefined],
    ['openGate true', 'approved', { openGate: true }],
    ['rechazar aunque se pida openGate: false', 'denied', { openGate: false }],
  ] as const)('%s: el campo no viaja', async (_label, decision, options) => {
    apiMock.patch.mockResolvedValueOnce({ data: {} })

    await respondToPendingDetection(ATTEMPT_ID, decision, 'x', options)

    expect(Object.keys(apiMock.patch.mock.calls[0][1] as object)).not.toContain('openGate')
  })
})
