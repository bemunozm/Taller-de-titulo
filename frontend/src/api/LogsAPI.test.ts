import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axiosError } from '@/test/traceFixtures'
import { EXPORT_LOGS_CAP, getLogsByCorrelationId, getSystemLogById, getSystemLogs, getSystemLogStats, listAllSystemLogs } from './LogsAPI'

const http = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: http }))

const ID = '11111111-1111-4111-8111-000000000001'
const ROW = {
  id: ID,
  level: 'ERROR',
  type: 'HTTP_REQUEST',
  service: 'BACKEND',
  message: 'No se pudo abrir el portón',
  method: 'POST',
  url: '/streams/open',
  statusCode: 504,
  responseTime: 5012,
  errorMessage: 'sin respuesta',
  correlationId: 'op-1',
  ipAddress: '10.0.0.8',
  createdAt: '2026-12-08T18:32:08.000Z',
  requestData: { secret: 'no debe pasar a la lista' },
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('getSystemLogs', () => {
  it('acepta uno o varios niveles separados por coma y no manda lo vacío', async () => {
    http.get.mockResolvedValue({ data: { data: [ROW], meta: { total: 1, page: 1, limit: 50, totalPages: 1 } } })
    await getSystemLogs({ level: 'ERROR,FATAL', service: '', search: undefined, page: 1, limit: 50 })
    expect(http.get).toHaveBeenCalledWith('/logs', { params: { level: 'ERROR,FATAL', page: 1, limit: 50 } })
  })

  it('la fila de la lista no arrastra cuerpos ni datos que el servidor no declaró', async () => {
    http.get.mockResolvedValue({ data: { data: [ROW, { id: 4 }], meta: { total: 2, page: 1, limit: 50, totalPages: 1 } } })
    const page = await getSystemLogs({})
    expect(page.data).toHaveLength(1)
    expect(page.data[0]).not.toHaveProperty('requestData')
    expect(page.data[0]).toMatchObject({ level: 'ERROR', statusCode: 504, responseTime: 5012, ipAddress: '10.0.0.8' })
    expect(page.meta.total).toBe(2)
  })

  it('un 403 dice que solo el super administrador los ve', async () => {
    http.get.mockRejectedValue(axiosError(403, ''))
    await expect(getSystemLogs({})).rejects.toMatchObject({ status: 403, message: 'Solo el super administrador puede ver los registros técnicos' })
  })

  it('un 400 de nivel inválido trae el mensaje del servidor', async () => {
    http.get.mockRejectedValue(axiosError(400, 'level debe ser uno o varios (separados por coma) de: DEBUG, INFO, WARN, ERROR, FATAL'))
    await expect(getSystemLogs({ level: 'NOPE' })).rejects.toMatchObject({ status: 400, message: expect.stringContaining('separados por coma') })
  })
})

describe('getSystemLogById', () => {
  it('trae el registro completo con el id codificado', async () => {
    http.get.mockResolvedValue({
      data: { ...ROW, requestData: { a: 1 }, responseData: null, metadata: { b: 2 }, stackTrace: 'Error: x', userAgent: 'axios/1.7' },
    })
    const detail = await getSystemLogById('a/b')
    expect(http.get).toHaveBeenCalledWith('/logs/a%2Fb')
    expect(detail).toMatchObject({ requestData: { a: 1 }, responseData: null, metadata: { b: 2 }, stackTrace: 'Error: x', userAgent: 'axios/1.7' })
  })

  it('el detalle sin metadatos ni traza queda en null', async () => {
    http.get.mockResolvedValue({ data: { ...ROW, metadata: 'raro' } })
    expect(await getSystemLogById(ID)).toMatchObject({ metadata: null, stackTrace: null, userAgent: null })
  })

  it('un registro que ya no existe (404) o un enlace inválido (400) se explican', async () => {
    http.get.mockRejectedValueOnce(axiosError(404, ''))
    await expect(getSystemLogById(ID)).rejects.toMatchObject({ status: 404, message: expect.stringContaining('ya no existe') })
    http.get.mockRejectedValueOnce(axiosError(400, ''))
    await expect(getSystemLogById('x')).rejects.toMatchObject({ status: 400, message: 'El enlace de este registro no es válido' })
  })

  it('una respuesta sin forma de registro falla con mensaje legible', async () => {
    http.get.mockResolvedValue({ data: '' })
    await expect(getSystemLogById(ID)).rejects.toThrow('No se pudo leer el registro')
  })
})

describe('getSystemLogStats', () => {
  it('trae el resumen con la distribución por nivel y los errores más comunes', async () => {
    http.get.mockResolvedValue({
      data: {
        totalLogs: 1204,
        errorCount: 7,
        averageResponseTime: 90,
        medianResponseTime: 84,
        byLevel: { INFO: 1000, ERROR: 12, FATAL: 'x' },
        topErrors: [{ message: 'Cámara sin señal', count: 5, lastAt: '2026-12-08T18:30:00.000Z' }, { count: 2 }],
      },
    })
    const stats = await getSystemLogStats({ startDate: 'a', endDate: 'b' })
    expect(http.get).toHaveBeenCalledWith('/logs/stats', { params: { startDate: 'a', endDate: 'b' } })
    expect(stats).toEqual({
      totalLogs: 1204,
      errorCount: 7,
      medianResponseTime: 84,
      byLevel: { INFO: 1000, ERROR: 12, FATAL: 0 },
      topErrors: [{ message: 'Cámara sin señal', count: 5, lastAt: '2026-12-08T18:30:00.000Z' }],
    })
  })

  it('sin forma de resumen todo queda en cero', async () => {
    http.get.mockResolvedValue({ data: null })
    expect(await getSystemLogStats()).toEqual({ totalLogs: 0, errorCount: 0, medianResponseTime: 0, byLevel: {}, topErrors: [] })
  })

  it('un 403 se explica', async () => {
    http.get.mockRejectedValue(axiosError(403, ''))
    await expect(getSystemLogStats()).rejects.toMatchObject({ message: 'Solo el super administrador puede ver los registros técnicos' })
  })
})

describe('getLogsByCorrelationId y listAllSystemLogs', () => {
  it('"misma operación" filtra por el identificador de seguimiento', async () => {
    http.get.mockResolvedValue({ data: { data: [ROW], meta: { total: 1, page: 1, limit: 50, totalPages: 1 } } })
    const rows = await getLogsByCorrelationId('op-1')
    expect(rows).toHaveLength(1)
    expect(http.get).toHaveBeenCalledWith('/logs', { params: { correlationId: 'op-1', limit: 50 } })
  })

  const pageOf = (count: number, total: number) => ({
    data: {
      data: Array.from({ length: count }, (_, index) => ({ ...ROW, id: `11111111-1111-4111-8111-${String(index).padStart(12, '0')}` })),
      meta: { total, page: 1, limit: 200, totalPages: Math.ceil(total / 200) },
    },
  })

  it('exporta de 200 en 200 y se detiene en el tope avisando que hubo más', async () => {
    http.get.mockImplementation(async () => pageOf(200, 9000))
    const result = await listAllSystemLogs({ level: 'ERROR,FATAL' })
    expect(result.items).toHaveLength(EXPORT_LOGS_CAP)
    expect(result).toMatchObject({ total: 9000, truncated: true })
    expect(http.get).toHaveBeenCalledTimes(EXPORT_LOGS_CAP / 200)
    expect((http.get.mock.calls[0][1] as { params: Record<string, unknown> }).params).toEqual({ level: 'ERROR,FATAL', page: 1, limit: 200 })
  })

  it('con menos del tope trae todo sin marcar truncado', async () => {
    http.get.mockResolvedValueOnce(pageOf(200, 230)).mockResolvedValueOnce(pageOf(30, 230))
    const result = await listAllSystemLogs({})
    expect(result.items).toHaveLength(230)
    expect(result.truncated).toBe(false)
  })
})
