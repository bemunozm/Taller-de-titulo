import type { GateResponseMetrics, MetricsOverview, PlateReadRateMetrics, ResponseMetrics } from '@/types/metrics'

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

/** 168 celdas: de día entra y sale gente; de noche menos y se lee menos. */
export function plateReadHourlyCells(): PlateReadRateMetrics['hourly'] {
  const cells: PlateReadRateMetrics['hourly'] = []
  for (let weekday = 1; weekday <= 7; weekday += 1) {
    for (let hour = 0; hour < 24; hour += 1) {
      const day = hour >= 7 && hour < 20
      const crossings = day ? 4 : hour >= 22 || hour < 5 ? 0 : 1
      cells.push({ weekday, hour, crossings, read: day ? (hour === 8 ? 3 : 4) : crossings })
    }
  }
  return cells
}

export function plateReadRateData(overrides: Partial<PlateReadRateMetrics> = {}): PlateReadRateMetrics {
  return {
    targetRate: 80,
    band: { start: '07:00', end: '20:00', startMinutes: 420, endMinutes: 1200, timezone: 'America/Santiago' },
    countingCameras: [{ id: 'c1', name: 'Portón 1' }],
    totals: { crossings: 100, read: 84, unread: 16, readRate: 84, bySelf: 70, byOtherCamera: 14 },
    daytime: { crossings: 80, read: 68, unread: 12, readRate: 85, meetsTarget: true },
    nighttime: { crossings: 20, read: 16, unread: 4, readRate: 80 },
    daily: [
      { date: '2026-12-03', crossings: 40, read: 34, readRate: 85, daytimeCrossings: 32, daytimeRead: 28, daytimeReadRate: 87.5 },
      { date: '2026-12-04', crossings: 60, read: 50, readRate: 83.3, daytimeCrossings: 48, daytimeRead: 38, daytimeReadRate: 79.2 },
      { date: '2026-12-05', crossings: 0, read: 0, readRate: null, daytimeCrossings: 0, daytimeRead: 0, daytimeReadRate: null },
    ],
    hourly: plateReadHourlyCells(),
    byReadingCamera: [
      { id: 'c1', name: 'Portón 1', read: 70 },
      { id: 'c2', name: 'Acceso HD', read: 14 },
    ],
    ...overrides,
  }
}

export function gateResponseData(overrides: Partial<GateResponseMetrics> = {}): GateResponseMetrics {
  return {
    n: 40,
    medianMs: 3100,
    p95Ms: 5200,
    averageMs: 3300,
    withinTarget: 37,
    withinTargetPct: 92.5,
    targetMs: 5000,
    targetRate: 95,
    excluded: 2,
    stages: [
      { key: 'appear_to_first_read', medianMs: 900, p95Ms: 1800, averageMs: 1000 },
      { key: 'first_read_to_emit', medianMs: 1200, p95Ms: 2200, averageMs: 1300 },
      { key: 'emit_to_decision', medianMs: 450, p95Ms: 900, averageMs: 500 },
      { key: 'decision_to_order', medianMs: 20, p95Ms: 60, averageMs: 30 },
      { key: 'order_to_confirm', medianMs: 400, p95Ms: 700, averageMs: 470 },
    ],
    total: { key: 'appear_to_confirm', medianMs: 3100, p95Ms: 5200, averageMs: 3300 },
    daytime: { n: 34, medianMs: 2900, withinTarget: 33, withinTargetPct: 97.1 },
    nighttime: { n: 6, medianMs: 4400, withinTarget: 4, withinTargetPct: 66.7 },
    sinceCrossing: {
      n: 38,
      medianMs: 900,
      p95Ms: 3100,
      averageMs: 1200,
      withinTarget: 37,
      withinTargetPct: 97.4,
      withoutCrossing: 2,
      daytime: { n: 33, medianMs: 800, withinTarget: 33, withinTargetPct: 100 },
      nighttime: { n: 5, medianMs: 2700, withinTarget: 4, withinTargetPct: 80 },
    },
    ...overrides,
  }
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
    plateReadRate: { ok: true, data: plateReadRateData() },
    gateResponse: { ok: true, data: gateResponseData() },
    ...overrides,
  }
}
