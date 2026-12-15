import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import {
  makeFaceReviewDecisionWire,
  makeFaceReviewItemWire,
  makeFaceReviewMetricsWire,
  makeFaceReviewPersonWire,
  makeFaceReviewProposalWire,
  makeHiddenFaceReviewItemWire,
} from '@/test/faceReviewFixtures'
import {
  getFaceDuplicates,
  getFaceReviewMetrics,
  getFaceReviewProposal,
  listFaceReviewPassages,
  reviewFacePassage,
  searchFaceReviewPeople,
  validateMinSimilarity,
} from './FaceReviewAPI'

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

  it('manda filtros, fechas y organizationId solo si vienen (reason va con reviewed=true)', async () => {
    apiMock.get.mockResolvedValueOnce({ data: { items: [], total: 0, page: 2, limit: 10 } })
    const signal = new AbortController().signal

    await listFaceReviewPassages(
      { page: 2, limit: 10, reviewed: true, reason: 'low_score', from: '2026-12-01T00:00:00-03:00', to: '2026-12-10T23:59:59-03:00', organizationId: ORG },
      signal,
    )

    expect(apiMock.get).toHaveBeenCalledWith('/biometrics/review/passages', {
      params: { page: 2, limit: 10, reviewed: true, reason: 'low_score', from: '2026-12-01T00:00:00-03:00', to: '2026-12-10T23:59:59-03:00', organizationId: ORG },
      signal,
    })
  })

  it('sin organizationId no lo manda', async () => {
    apiMock.get.mockResolvedValueOnce({ data: { items: [] } })
    await listFaceReviewPassages({ reviewed: true })
    expect(apiMock.get.mock.calls[0][1].params).toEqual({ page: 1, limit: 25, reviewed: true })
  })

  it('manda cameraId y reason junto con reviewed=true', async () => {
    apiMock.get.mockResolvedValueOnce({ data: { items: [] } })
    await listFaceReviewPassages({ reviewed: true, reason: 'low_margin', cameraId: 'cam-1' })
    expect(apiMock.get.mock.calls[0][1].params).toEqual({ page: 1, limit: 25, reviewed: true, reason: 'low_margin', cameraId: 'cam-1' })
  })

  it.each([
    ['pendientes', false],
    ['todos', undefined],
  ])('NO manda reason con %s (el servidor respondería 400): lo descarta', async (_label, reviewed) => {
    apiMock.get.mockResolvedValueOnce({ data: { items: [] } })
    await listFaceReviewPassages({ reviewed, reason: 'low_score', cameraId: 'cam-1' })
    const params = apiMock.get.mock.calls[0][1].params
    expect(params).not.toHaveProperty('reason')
    expect(params).toMatchObject({ cameraId: 'cam-1' })
  })

  it('parsea pendingCount y los pasos con la propuesta oculta', async () => {
    apiMock.get.mockResolvedValueOnce({ data: { items: [makeHiddenFaceReviewItemWire()], total: 1, page: 1, limit: 25, pendingCount: 14 } })
    const page = await listFaceReviewPassages({ reviewed: false })
    expect(page.pendingCount).toBe(14)
    expect(page.items[0].identification).toMatchObject({ proposalHidden: true, matched: null, reason: null })
  })

  it('un 400 del servidor por reason explica el motivo con su propio mensaje', async () => {
    apiMock.get.mockRejectedValueOnce(http(400, { message: 'El filtro reason solo se admite junto con reviewed=true' }))
    await expect(listFaceReviewPassages({ reviewed: true })).rejects.toMatchObject({ status: 400, message: expect.stringContaining('reviewed=true') })
  })

  it('un 400 con mensaje del servidor lo prioriza en listado, métricas y buscador; el texto del condominio solo es respaldo', async () => {
    const server = { message: 'Indica el condominio (organizationId) que se revisa' }
    apiMock.get.mockRejectedValue(http(400, { message: 'organizationId debe ser un UUID' }))
    await expect(listFaceReviewPassages()).rejects.toMatchObject({ status: 400, message: 'organizationId debe ser un UUID' })
    await expect(getFaceReviewMetrics()).rejects.toMatchObject({ status: 400, message: 'organizationId debe ser un UUID' })
    await expect(searchFaceReviewPeople({ search: 'ana' })).rejects.toMatchObject({ status: 400, message: 'organizationId debe ser un UUID' })
    apiMock.get.mockRejectedValue(http(400, server))
    await expect(listFaceReviewPassages()).rejects.toMatchObject({ message: server.message })
    apiMock.get.mockRejectedValue(http(400, {}))
    await expect(listFaceReviewPassages()).rejects.toMatchObject({ message: expect.stringMatching(/condominio/) })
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

describe('GET /biometrics/review/passages/:passageId/proposal', () => {
  it('pide la propuesta del paso (id codificado) y la parsea', async () => {
    apiMock.get.mockResolvedValueOnce({ data: makeFaceReviewProposalWire({ passageId: 'p 1' }) })
    const signal = new AbortController().signal

    const proposal = await getFaceReviewProposal('p 1', {}, signal)

    expect(apiMock.get).toHaveBeenCalledWith('/biometrics/review/passages/p%201/proposal', { params: {}, signal })
    expect(proposal).toMatchObject({ passageId: 'p 1', matched: { id: 'u1', name: 'Ana Pérez' }, votes: 5, frames: 7, reason: 'identified' })
  })

  it('manda organizationId por query solo si viene', async () => {
    apiMock.get.mockResolvedValueOnce({ data: makeFaceReviewProposalWire() })
    await getFaceReviewProposal('p1', { organizationId: ORG })
    expect(apiMock.get.mock.calls[0][1].params).toEqual({ organizationId: ORG })
  })

  it('una respuesta ilegible es un error, no una propuesta vacía', async () => {
    apiMock.get.mockResolvedValueOnce({ data: { matched: null } })
    await expect(getFaceReviewProposal('p1')).rejects.toMatchObject({ message: expect.stringContaining('respuesta inesperada') })
  })

  it.each([
    [404, /no tiene una identificación/],
    [403, /No tienes permiso/],
    [400, /condominio/],
    [500, /No pudimos mostrar la propuesta/],
  ])('error %s con mensaje legible', async (status, message) => {
    apiMock.get.mockRejectedValueOnce(http(status, {}))
    const error = await getFaceReviewProposal('p1').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(status)
    expect((error as ApiError).message).toMatch(message)
  })
})

describe('GET /biometrics/review/people', () => {
  it('manda el término recortado con el límite por defecto y parsea', async () => {
    apiMock.get.mockResolvedValueOnce({ data: { items: [makeFaceReviewPersonWire(), { name: 'sin id' }] } })
    const signal = new AbortController().signal

    const people = await searchFaceReviewPeople({ search: '  Ana  ' }, signal)

    expect(apiMock.get).toHaveBeenCalledWith('/biometrics/review/people', { params: { search: 'Ana', limit: 10 }, signal })
    expect(people.items).toEqual([{ userId: 'u1', name: 'Ana Pérez', unit: { id: 'unit-12', identifier: '12' }, family: { id: 'fam-1', name: 'Familia Pérez' } }])
  })

  it('manda limit y organizationId, y acota el límite a 1..20', async () => {
    apiMock.get.mockResolvedValue({ data: { items: [] } })
    await searchFaceReviewPeople({ search: 'ana', limit: 5, organizationId: ORG })
    await searchFaceReviewPeople({ search: 'ana', limit: 500 })
    await searchFaceReviewPeople({ search: 'ana', limit: 0 })
    await searchFaceReviewPeople({ search: 'ana', limit: Number.NaN })
    expect(apiMock.get.mock.calls.map((call) => call[1].params)).toEqual([
      { search: 'ana', limit: 5, organizationId: ORG },
      { search: 'ana', limit: 20 },
      { search: 'ana', limit: 1 },
      { search: 'ana', limit: 10 },
    ])
  })

  it('limita el término a 80 caracteres', async () => {
    apiMock.get.mockResolvedValueOnce({ data: { items: [] } })
    await searchFaceReviewPeople({ search: 'a'.repeat(120) })
    expect(apiMock.get.mock.calls[0][1].params.search).toHaveLength(80)
  })

  it.each(['', ' ', 'a', '  a  ', '\t'])('con "%s" (menos de 2 caracteres) NO llama al servidor y devuelve vacío', async (search) => {
    await expect(searchFaceReviewPeople({ search })).resolves.toEqual({ items: [] })
    expect(apiMock.get).not.toHaveBeenCalled()
  })

  it('una respuesta que no es un objeto es un error', async () => {
    apiMock.get.mockResolvedValueOnce({ data: null })
    await expect(searchFaceReviewPeople({ search: 'ana' })).rejects.toMatchObject({ message: expect.stringContaining('respuesta inesperada') })
  })

  it.each([
    [403, /No tienes permiso/],
    [400, /condominio/],
    [500, /No pudimos buscar personas/],
  ])('error %s con mensaje legible', async (status, message) => {
    apiMock.get.mockRejectedValueOnce(http(status, {}))
    await expect(searchFaceReviewPeople({ search: 'ana' })).rejects.toMatchObject({ status, message: expect.stringMatching(message) })
  })

  it('429 usa el mensaje de límite de peticiones', async () => {
    apiMock.get.mockRejectedValueOnce(http(429, { message: 'ThrottlerException: Too Many Requests' }))
    await expect(searchFaceReviewPeople({ search: 'ana' })).rejects.toMatchObject({ status: 429, message: expect.stringMatching(/Demasiados intentos/) })
  })
})

describe('PUT /biometrics/review/passages/:passageId', () => {
  it('confirmed manda outcome y userId, y devuelve el elemento actualizado', async () => {
    apiMock.put.mockResolvedValueOnce({ data: makeFaceReviewItemWire({ review: makeFaceReviewDecisionWire() }) })

    const item = await reviewFacePassage({ passageId: 'p 1', outcome: 'confirmed', userId: 'u1' })

    expect(apiMock.put).toHaveBeenCalledWith('/biometrics/review/passages/p%201', { outcome: 'confirmed', userId: 'u1' }, {})
    expect(item.review?.outcome).toBe('confirmed')
    expect(item.review?.confirmed).toEqual({ id: 'u1', name: 'Ana Pérez', unit: { id: 'unit-12', identifier: '12' }, family: { id: 'fam-1', name: 'Familia Pérez' } })
  })

  it('un confirmado sin casa (unit y family null) llega con ambos en null', async () => {
    apiMock.put.mockResolvedValueOnce({
      data: makeFaceReviewItemWire({ review: makeFaceReviewDecisionWire({ confirmed: { id: 'u1', name: 'Ana Pérez', unit: null, family: null } }) }),
    })

    const item = await reviewFacePassage({ passageId: 'p1', outcome: 'confirmed', userId: 'u1' })

    expect(item.review?.confirmed).toEqual({ id: 'u1', name: 'Ana Pérez', unit: null, family: null })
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

  it('NUNCA envía proposalSeen y devuelve la propuesta revelada con proposalSeen', async () => {
    apiMock.put.mockResolvedValueOnce({ data: makeFaceReviewItemWire({ review: makeFaceReviewDecisionWire({ proposalSeen: false }) }) })

    const item = await reviewFacePassage({ passageId: 'p1', outcome: 'confirmed', userId: 'u1', proposalSeen: false } as never)

    expect(apiMock.put.mock.calls[0][1]).toEqual({ outcome: 'confirmed', userId: 'u1' })
    expect(item.identification.proposalHidden).toBe(false)
    expect(item.review?.proposalSeen).toBe(false)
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

  it('expone latestConfig (y null cuando el servidor lo manda null)', async () => {
    apiMock.get.mockResolvedValueOnce({ data: makeFaceReviewMetricsWire() })
    expect((await getFaceReviewMetrics()).latestConfig).toEqual({ threshold: 0.45, minMargin: 0.06, model: 'face-model', usedAt: '2026-12-12T10:00:00.000Z' })

    apiMock.get.mockResolvedValueOnce({ data: makeFaceReviewMetricsWire({ latestConfig: null }) })
    expect((await getFaceReviewMetrics()).latestConfig).toBeNull()
  })

  it('blind=true se manda; false o ausente no se manda', async () => {
    apiMock.get.mockResolvedValue({ data: makeFaceReviewMetricsWire({ blind: true }) })
    const metrics = await getFaceReviewMetrics({ blind: true })
    await getFaceReviewMetrics({ blind: false })
    await getFaceReviewMetrics({})
    expect(apiMock.get.mock.calls.map((call) => call[1].params)).toEqual([{ blind: true }, {}, {}])
    expect(metrics.blind).toBe(true)
    expect(metrics.totals.blindReviewed).toBe(6)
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

  it('parsea la unidad y la familia de cada cuenta', async () => {
    apiMock.get.mockResolvedValueOnce({
      data: {
        items: [{ a: { id: 'a', name: 'A', unit: { id: 'u1', identifier: '12' }, family: { id: 'f1', name: 'Familia Pérez' } }, b: { id: 'b', name: 'B', unit: null, family: null }, similarity: 0.8 }],
      },
    })
    const duplicates = await getFaceDuplicates()
    expect(duplicates.items[0].a).toMatchObject({ unit: { identifier: '12' }, family: { name: 'Familia Pérez' } })
    expect(duplicates.items[0].b).toMatchObject({ unit: null, family: null })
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
