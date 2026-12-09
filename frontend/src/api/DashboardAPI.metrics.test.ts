import { beforeEach, describe, expect, it, vi } from 'vitest'
import { overviewFixture } from '@/test/metricsFixtures'
import DashboardAPI from './DashboardAPI'

const apiMock = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

beforeEach(() => {
  vi.clearAllMocks()
})

describe('DashboardAPI métricas', () => {
  it('pide el resumen con from y to, y valida la respuesta', async () => {
    apiMock.get.mockResolvedValueOnce({ data: overviewFixture() })
    const result = await DashboardAPI.getMetricsOverview('2026-12-07T03:00:00.000Z', '2026-12-08T02:30:00.000Z')
    expect(apiMock.get).toHaveBeenCalledWith('/dashboard/metrics/overview', {
      params: { from: '2026-12-07T03:00:00.000Z', to: '2026-12-08T02:30:00.000Z' },
    })
    expect(result.generatedAt).toBe('2026-12-08T18:32:10.000Z')
  })

  it('una respuesta con formato inesperado falla con un mensaje sin datos recibidos', async () => {
    apiMock.get.mockResolvedValueOnce({ data: { cualquier: 'cosa' } })
    await expect(DashboardAPI.getMetricsOverview('a', 'b')).rejects.toThrow('Las métricas llegaron con un formato inesperado.')
  })

  it('la exportación valida la forma nueva con total y truncated', async () => {
    apiMock.get.mockResolvedValueOnce({
      data: { range: { from: 'a', to: 'b', timezone: 'America/Santiago' }, rows: [], total: 0, truncated: false },
    })
    const result = await DashboardAPI.getResponseTimeExport('a', 'b')
    expect(apiMock.get).toHaveBeenCalledWith('/dashboard/metrics/response-time/detailed', { params: { from: 'a', to: 'b' } })
    expect(result).toMatchObject({ total: 0, truncated: false })
    apiMock.get.mockResolvedValueOnce({ data: [] })
    await expect(DashboardAPI.getResponseTimeExport('a', 'b')).rejects.toThrow('formato inesperado')
  })
})
