import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { axiosError, makeAttempt } from '@/test/traceFixtures'
import { EXPORT_ATTEMPTS_CAP, getAccessAttempt, getAttemptStats, listAccessAttempts, listAllAttempts, listAnomalies } from './DetectionsAPI'

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: http }))

beforeEach(() => {
  vi.clearAllMocks()
})

describe('listAccessAttempts', () => {
  it('pide { items, total } con los filtros presentes y sin enviar los vacíos', async () => {
    http.get.mockResolvedValue({ data: { items: [makeAttempt()], total: 128 } })

    const page = await listAccessAttempts({
      decision: 'Denegado',
      cameraId: 'cam-1',
      from: '2026-12-04T03:00:00.000Z',
      to: '2026-12-06T02:59:59.999Z',
      search: 'KJTR',
      limit: 20,
      offset: 0,
    })

    expect(http.get).toHaveBeenCalledWith('/detections/plates/attempts', {
      params: {
        decision: 'Denegado',
        cameraId: 'cam-1',
        from: '2026-12-04T03:00:00.000Z',
        to: '2026-12-06T02:59:59.999Z',
        search: 'KJTR',
        limit: 20,
        offset: 0,
      },
    })
    expect(page.total).toBe(128)
    expect(page.items).toHaveLength(1)
  })

  it('los filtros vacíos no viajan', async () => {
    http.get.mockResolvedValue({ data: { items: [], total: 0 } })

    await listAccessAttempts({ decision: '', cameraId: '', search: '' })

    expect(http.get).toHaveBeenCalledWith('/detections/plates/attempts', { params: {} })
  })

  it('conserva nombre de cámara y límite de respuesta, y valida la pasada', async () => {
    http.get.mockResolvedValue({
      data: {
        items: [{ ...makeAttempt(), expiresAt: '2026-12-05T21:10:00.000Z', passage: { id: 'p', direction: 'raro', sightings: 'no' } }],
        total: 1,
      },
    })

    const { items } = await listAccessAttempts()

    expect(items[0].detection.cameraName).toBe('Portón principal')
    expect(items[0].expiresAt).toBe('2026-12-05T21:10:00.000Z')
    // Una pasada mal formada no tira el listado: llega tolerante o nula.
    expect(items[0].passage === null || items[0].passage?.direction === 'unknown').toBe(true)
  })

  it('acepta el arreglo suelto de la forma anterior del endpoint', async () => {
    http.get.mockResolvedValue({ data: [makeAttempt(), makeAttempt({ id: 'b' })] })

    expect(await listAccessAttempts()).toMatchObject({ total: 2, items: [{}, {}] })
  })

  it('un total menor que las filas se corrige a las filas', async () => {
    http.get.mockResolvedValue({ data: { items: [makeAttempt(), makeAttempt({ id: 'b' })], total: 1 } })

    expect((await listAccessAttempts()).total).toBe(2)
  })

  it('un 403 llega como ApiError con su mensaje', async () => {
    http.get.mockRejectedValue(axiosError(403, ''))

    await expect(listAccessAttempts()).rejects.toMatchObject({ status: 403 })
    await expect(listAccessAttempts()).rejects.toBeInstanceOf(ApiError)
  })
})

describe('getAccessAttempt', () => {
  it('pide un intento por id', async () => {
    http.get.mockResolvedValue({ data: makeAttempt({ id: 'x/y' }) })

    const attempt = await getAccessAttempt('x/y')

    expect(http.get).toHaveBeenCalledWith('/detections/plates/attempts/x%2Fy')
    expect(attempt.id).toBe('x/y')
  })

  it('un 404 dice que no existe o no es del condominio', async () => {
    http.get.mockRejectedValue(axiosError(404, ''))

    await expect(getAccessAttempt('x')).rejects.toMatchObject({ status: 404, message: 'El registro no existe o no pertenece a tu condominio' })
  })
})

describe('getAttemptStats', () => {
  it('total, denegados y por aprobar del rango', async () => {
    http.get.mockResolvedValue({ data: { total: 128, denied: 6, pending: 1 } })

    const stats = await getAttemptStats({ from: 'a', to: 'b' })

    expect(http.get).toHaveBeenCalledWith('/detections/plates/attempts/stats', { params: { from: 'a', to: 'b' } })
    expect(stats).toEqual({ total: 128, denied: 6, pending: 1 })
  })

  it('un campo ausente o inválido cuenta como cero', async () => {
    http.get.mockResolvedValue({ data: { total: 'x', denied: -1 } })

    expect(await getAttemptStats()).toEqual({ total: 0, denied: 0, pending: 0 })
  })
})

describe('listAllAttempts (exportar)', () => {
  it('recorre las páginas de 100 en 100 hasta el total', async () => {
    const all = Array.from({ length: 230 }, (_, index) => makeAttempt({ id: `a-${index}` }))
    http.get.mockImplementation(async (_url: string, config: { params: { offset: number; limit: number } }) => ({
      data: { items: all.slice(config.params.offset, config.params.offset + config.params.limit), total: all.length },
    }))

    const result = await listAllAttempts({ decision: 'Permitido' })

    expect(result.items).toHaveLength(230)
    expect(result.truncated).toBe(false)
    expect(http.get.mock.calls.map(([, config]) => (config as { params: { offset: number } }).params.offset)).toEqual([0, 100, 200])
    expect(http.get.mock.calls.every(([, config]) => (config as { params: { decision: string } }).params.decision === 'Permitido')).toBe(true)
  })

  it('se detiene en el tope y lo avisa', async () => {
    http.get.mockImplementation(async (_url: string, config: { params: { limit: number } }) => ({
      data: { items: Array.from({ length: config.params.limit }, (_, index) => makeAttempt({ id: `b-${index}` })), total: 999_999 },
    }))

    const result = await listAllAttempts({})

    expect(result.items).toHaveLength(EXPORT_ATTEMPTS_CAP)
    expect(result.truncated).toBe(true)
  })

  it('una página vacía corta el recorrido aunque el total mienta', async () => {
    http.get.mockResolvedValue({ data: { items: [], total: 50 } })

    const result = await listAllAttempts({})

    expect(result.items).toEqual([])
    expect(http.get).toHaveBeenCalledTimes(1)
  })
})

describe('listAnomalies: filtros nuevos', () => {
  it('envía from, to y search', async () => {
    http.get.mockResolvedValue({ data: { items: [], total: 0 } })

    await listAnomalies({ from: 'a', to: 'b', search: 'cerco', cameraId: 'cam-2' })

    expect(http.get).toHaveBeenCalledWith('/anomalies', { params: { cameraId: 'cam-2', from: 'a', to: 'b', search: 'cerco' } })
  })

  it('las filas traen el nombre de la cámara', async () => {
    http.get.mockResolvedValue({
      data: { items: [{ id: 'x', cameraId: 'cam-2', cameraName: 'Cerco norte', anomalyType: 'intrusion', timestamp: 't', status: 'open', hasSnapshot: false }], total: 1 },
    })

    expect((await listAnomalies()).items[0].cameraName).toBe('Cerco norte')
  })
})
