import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { makeFaceReviewDecisionWire, makeFaceReviewItemWire, makeFaceReviewMetricsWire } from '@/test/faceReviewFixtures'
import { getFaceDuplicates, validateMinSimilarity, getFaceReviewMetrics, listFaceReviewPassages, reviewFacePassage } from './FaceReviewAPI'

const apiMock = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

const http = (status: number, data: unknown) => Object.assign(new Error('x'), { isAxiosError: true, response: { status, data } })
const ORG = '7c9e6679-7425-40de-944b-e07fc1f90ae7'

beforeEach(() => vi.clearAllMocks())

describe('GET /biometrics/review/passages', () => {
  it('pide la página 1 de 25 sin parámetros vacíos y parsea la respuesta', async () => {
    apiMock.get.mockResolvedValueOnce({ data: { items: [makeFaceReviewItemWire(), { passageId: 'roto' }], total: 1, page: 1, limit: 25 } })

    const page = await listFaceReviewPassages()

    expect(apiMock.get).toHaveBeenCalledWith('/biometrics/review/passages', { params: { page: 1, limit: 25 }, signal: undefined })
    expect(page.items).toHaveLength(1)
    expect(page.total).toBe(1)
  })

  it('manda filtros, fechas y organizationId solo si vienen (reviewed=false se conserva)', async () => {
    apiMock.get.mockResolvedValueOnce({ data: { items: [], total: 0, page: 2, limit: 10 } })
    const signal = new AbortController().signal

    await listFaceReviewPassages(
      { page: 2, limit: 10, reviewed: false, reason: 'low_score', from: '2026-12-01T00:00:00-03:00', to: '2026-12-10T23:59:59-03:00', organizationId: ORG },
      signal,
    )

    expect(apiMock.get).toHaveBeenCalledWith('/biometrics/review/passages', {
      params: { page: 2, limit: 10, reviewed: false, reason: 'low_score', from: '2026-12-01T00:00:00-03:00', to: '2026-12-10T23:59:59-03:00', organizationId: ORG },
      signal,
    })
  })

  it('sin organizationId no lo manda', async () => {
    apiMock.get.mockResolvedValueOnce({ data: { items: [] } })
    await listFaceReviewPassages({ reviewed: true })
    expect(apiMock.get.mock.calls[0][1].params).toEqual({ page: 1, limit: 25, reviewed: true })
  })

  it.each([
    [403, {}, /No tienes permiso/],
    [400, {}, /condominio/],
    [500, {}, /No pudimos cargar/],
  ])('error %s con mensaje legible', async (status, body, message) => {
    apiMock.get.mockRejectedValueOnce(http(status, body))
    const error = await listFaceReviewPassages().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(status)
    expect((error as ApiError).message).toMatch(message)
  })

  it('un mensaje del servidor tiene prioridad', async () => {
    apiMock.get.mockRejectedValueOnce(http(403, { message: 'Requiere biometrics.review' }))
    await expect(listFaceReviewPassages()).rejects.toMatchObject({ message: 'Requiere biometrics.review', status: 403 })
  })
})

describe('PUT /biometrics/review/passages/:passageId', () => {
  it('confirmed manda outcome y userId, y devuelve el elemento actualizado', async () => {
    apiMock.put.mockResolvedValueOnce({ data: makeFaceReviewItemWire({ review: makeFaceReviewDecisionWire() }) })

    const item = await reviewFacePassage({ passageId: 'p 1', outcome: 'confirmed', userId: 'u1' })

    expect(apiMock.put).toHaveBeenCalledWith('/biometrics/review/passages/p%201', { outcome: 'confirmed', userId: 'u1' }, {})
    expect(item.review?.outcome).toBe('confirmed')
  })

  it.each(['unknown', 'unusable'] as const)('%s NO manda userId aunque venga', async (outcome) => {
    apiMock.put.mockResolvedValueOnce({ data: makeFaceReviewItemWire({ review: makeFaceReviewDecisionWire({ outcome, confirmed: null }) }) })

    await reviewFacePassage({ passageId: 'p1', outcome, userId: 'u1' })

    expect(apiMock.put).toHaveBeenCalledWith('/biometrics/review/passages/p1', { outcome }, {})
  })

  it('organizationId va por query, no en el cuerpo', async () => {
    apiMock.put.mockResolvedValueOnce({ data: makeFaceReviewItemWire() })

    await reviewFacePassage({ passageId: 'p1', outcome: 'unknown', organizationId: ORG })

    expect(apiMock.put).toHaveBeenCalledWith('/biometrics/review/passages/p1', { outcome: 'unknown' }, { params: { organizationId: ORG } })
  })

  it('una respuesta ilegible es un error, no un éxito', async () => {
    apiMock.put.mockResolvedValueOnce({ data: { passageId: 'p1' } })
    await expect(reviewFacePassage({ passageId: 'p1', outcome: 'unknown' })).rejects.toMatchObject({ message: expect.stringContaining('respuesta inesperada') })
  })

  it.each([
    [404, /no tiene una identificación/],
    [403, /No tienes permiso/],
    [400, /revisa la persona/],
    [422, /no se puede confirmar/],
  ])('error %s con mensaje legible', async (status, message) => {
    apiMock.put.mockRejectedValueOnce(http(status, {}))
    const error = await reviewFacePassage({ passageId: 'p1', outcome: 'unknown' }).catch((e: unknown) => e)
    expect((error as ApiError).status).toBe(status)
    expect((error as ApiError).message).toMatch(message)
  })

  it('el mensaje del servidor (validación) tiene prioridad', async () => {
    apiMock.put.mockRejectedValueOnce(http(400, { message: ['userId debe ser un UUID', 'otra'] }))
    await expect(reviewFacePassage({ passageId: 'p1', outcome: 'confirmed', userId: 'x' })).rejects.toMatchObject({ message: 'userId debe ser un UUID. otra' })
  })
})

describe('GET /biometrics/review/metrics', () => {
  it('sin rango no manda parámetros y parsea', async () => {
    apiMock.get.mockResolvedValueOnce({ data: makeFaceReviewMetricsWire() })

    const metrics = await getFaceReviewMetrics()

    expect(apiMock.get).toHaveBeenCalledWith('/biometrics/review/metrics', { params: {}, signal: undefined })
    expect(metrics.totals.reviewed).toBe(10)
  })

  it('manda fechas y organizationId', async () => {
    apiMock.get.mockResolvedValueOnce({ data: makeFaceReviewMetricsWire() })

    await getFaceReviewMetrics({ from: '2026-12-01T00:00:00Z', to: '2026-12-10T00:00:00Z', organizationId: ORG })

    expect(apiMock.get.mock.calls[0][1].params).toEqual({ from: '2026-12-01T00:00:00Z', to: '2026-12-10T00:00:00Z', organizationId: ORG })
  })

  it('una respuesta que no es un objeto es un error', async () => {
    apiMock.get.mockResolvedValueOnce({ data: 'nada' })
    await expect(getFaceReviewMetrics()).rejects.toMatchObject({ message: expect.stringContaining('respuesta inesperada') })
  })

  it.each([
    [403, /No tienes permiso/],
    [400, /condominio/],
  ])('error %s con mensaje legible', async (status, message) => {
    apiMock.get.mockRejectedValueOnce(http(status, {}))
    await expect(getFaceReviewMetrics()).rejects.toMatchObject({ status, message: expect.stringMatching(message) })
  })
})

describe('GET /biometrics/review/duplicates', () => {
  it('manda minSimilarity (también 0) y organizationId solo si vienen', async () => {
    apiMock.get.mockResolvedValue({ data: { items: [{ a: { id: 'a', name: 'A' }, b: { id: 'b', name: 'B' }, similarity: 0.8 }], minSimilarity: 0, peopleCompared: 2 } })

    const duplicates = await getFaceDuplicates({ minSimilarity: 0.45, organizationId: ORG })
    expect(apiMock.get).toHaveBeenCalledWith('/biometrics/review/duplicates', { params: { minSimilarity: 0.45, organizationId: ORG }, signal: undefined })
    expect(duplicates.items).toHaveLength(1)

    await getFaceDuplicates()
    expect(apiMock.get.mock.calls[1][1].params).toEqual({})
  })

  it('una respuesta que no es un objeto es un error', async () => {
    apiMock.get.mockResolvedValueOnce({ data: null })
    await expect(getFaceDuplicates()).rejects.toMatchObject({ message: expect.stringContaining('respuesta inesperada') })
  })

  it('una similitud menor a 0,45 (o fuera de rango) no llega al servidor', async () => {
    for (const value of [0.44, 0, -1, 1.5, Number.NaN]) {
      await expect(getFaceDuplicates({ minSimilarity: value })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/similitud mínima/) })
    }
    expect(apiMock.get).not.toHaveBeenCalled()
    expect(validateMinSimilarity(0.45)).toBeNull()
    expect(validateMinSimilarity(1)).toBeNull()
  })

  it('403 sin permiso', async () => {
    apiMock.get.mockRejectedValueOnce(http(403, {}))
    await expect(getFaceDuplicates()).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/No tienes permiso/) })
  })

  it('429 usa el mensaje de límite de peticiones', async () => {
    apiMock.get.mockRejectedValueOnce(http(429, { message: 'ThrottlerException: Too Many Requests' }))
    await expect(getFaceDuplicates()).rejects.toMatchObject({ status: 429, message: expect.stringMatching(/Demasiados intentos/) })
  })
})
