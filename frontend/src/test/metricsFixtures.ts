import type { MetricsOverview, ResponseMetrics } from '@/types/metrics'

export function responseData(overrides: Partial<ResponseMetrics> = {}): ResponseMetrics {
  return {
    measured: 1284,
    withinTarget: 1238,
    complianceRate: 96.4,
    targetMs: 5000,
    targetRate: 95,
    typicalMs: 1800,
    averageMs: 2400,
    fastestMs: 320,
    slowestMs: 11200,
    buckets: [
      { key: 'lt1', count: 412 },
      { key: '1to2', count: 468 },
      { key: '2to3', count: 214 },
      { key: '3to5', count: 144 },
      { key: 'gt5', count: 46 },
    ],
    slowestCamera: null,
    ...overrides,
  }
}

export function hourlyCells() {
  const data = []
  for (let weekday = 1; weekday <= 7; weekday += 1) {
    for (let hour = 0; hour < 24; hour += 1) {
      data.push({ weekday, hour, count: hour === 8 ? 40 : hour >= 6 && hour <= 20 ? 10 : 0 })
    }
  }
  return data
}

export function overviewFixture(overrides: Partial<MetricsOverview> = {}): MetricsOverview {
  return {
    range: { from: '2026-11-08T03:00:00.000Z', to: '2026-12-08T18:32:00.000Z', timezone: 'America/Santiago' },
    generatedAt: '2026-12-08T18:32:10.000Z',
    response: { ok: true, data: responseData() },
    outcomes: { ok: true, data: { openedAlone: 1012, waitedApproval: 143, notOpened: 97, expired: 32, total: 1284, typicalMs: { openedAlone: 1600, waitedApproval: 2100, notOpened: 1400, expired: 2300 } } },
    daily: {
      ok: true,
      data: [
        { date: '2026-12-03', vehicles: 60, pedestrians: 30 },
        { date: '2026-12-04', vehicles: 71, pedestrians: 40 },
        { date: '2026-12-05', vehicles: 0, pedestrians: 0 },
      ],
    },
    hourly: { ok: true, data: hourlyCells(), peak: { hourFrom: 8, hourTo: 9 } },
    cameras: {
      ok: true,
      data: [
        { id: 'c1', name: 'Portón 1', active: true, count: 842 },
        { id: 'c2', name: 'Acceso HD', active: true, count: 301 },
        { id: 'c3', name: 'Estac 02', active: false, count: 0 },
      ],
    },
    visits: { ok: true, data: { total: 214, vehicular: 130, pedestrian: 84, typicalStayMinutes: 100 } },
    alerts: { ok: true, data: { total: 18, reviewed: 15, open: 3 } },
    ...overrides,
  }
}
