import { describe, expect, it } from 'vitest'
import { overviewFixture, responseData } from '@/test/metricsFixtures'
import { metricsOverviewSchema, responseTimeExportSchema } from './metrics'

describe('metricsOverviewSchema', () => {
  it('acepta la respuesta completa del servidor', () => {
    expect(metricsOverviewSchema.safeParse(overviewFixture()).success).toBe(true)
  })

  it('acepta secciones fallidas y sin datos (complianceRate null)', () => {
    const parsed = metricsOverviewSchema.parse({
      ...overviewFixture(),
      response: { ok: true, data: { ...overviewFixture().response, complianceRate: null } },
      daily: { ok: false },
      hourly: { ok: false },
    })
    expect(parsed.daily).toEqual({ ok: false })
    expect(parsed.hourly).toEqual({ ok: false })
  })

  it('una sección con forma inesperada se trata como fallida sin tumbar el resto', () => {
    const parsed = metricsOverviewSchema.parse({
      ...overviewFixture(),
      outcomes: { ok: true, data: { openedAlone: 'muchas' } },
      cameras: { ok: true, data: 'nada' },
    })
    expect(parsed.outcomes).toEqual({ ok: false })
    expect(parsed.cameras).toEqual({ ok: false })
    expect(parsed.visits.ok).toBe(true)
    expect(parsed.alerts.ok).toBe(true)
  })

  it('rechaza una respuesta sin generatedAt', () => {
    const incomplete: Record<string, unknown> = { ...overviewFixture() }
    delete incomplete.generatedAt
    expect(metricsOverviewSchema.safeParse(incomplete).success).toBe(false)
  })
})

describe('responseTimeExportSchema', () => {
  const baseRow = {
    attemptId: 'a1',
    detectionId: null,
    cameraId: null,
    cameraName: null,
    detectionCreatedAt: null,
    decision: 'Permitido',
    outcome: 'openedAlone',
    method: null,
    responseTimeMs: 0,
    withinTarget: true,
    detConfidence: null,
    ocrConfidence: null,
  }
  const parseRows = (rows: unknown[]) =>
    responseTimeExportSchema.parse({ range: { from: 'a', to: 'b', timezone: 'America/Santiago' }, rows, total: rows.length, truncated: false })

  it('no conserva la patente completa aunque un servidor viejo la envíe y tolera resultados nuevos', () => {
    const parsed = parseRows([{ ...baseRow, plate: 'ABCD12', decidedAt: '2026-12-08T02:30:06Z', outcome: 'algo-nuevo' }])
    expect(parsed.rows[0].outcome).toBe('other')
    expect('plate' in parsed.rows[0]).toBe(false)
    expect(parsed.rows[0].plateMasked).toBeNull()
  })

  it('conserva la patente enmascarada y la fecha de decisión', () => {
    const parsed = parseRows([{ ...baseRow, plateMasked: 'AB**12', decidedAt: '2026-12-08T02:30:06Z' }])
    expect(parsed.rows[0].plateMasked).toBe('AB**12')
    expect(parsed.rows[0].decidedAt).toBe('2026-12-08T02:30:06Z')
  })

  it('acepta el nombre anterior de la fecha (attemptCreatedAt) y rechaza una fila sin ninguna', () => {
    expect(parseRows([{ ...baseRow, attemptCreatedAt: '2026-12-08T02:30:06Z' }]).rows[0].decidedAt).toBe('2026-12-08T02:30:06Z')
    expect(() => parseRows([baseRow])).toThrow()
  })
})

describe('campos nuevos de la visión general', () => {
  it('una respuesta sin promedio, mínimo ni tiempos por categoría sigue siendo válida', () => {
    const oldResponse = { ...responseData() } as Record<string, unknown>
    delete oldResponse.averageMs
    delete oldResponse.fastestMs
    const oldOutcomes: Record<string, unknown> = { openedAlone: 1, waitedApproval: 1, notOpened: 1, expired: 1, total: 4 }
    const parsed = metricsOverviewSchema.parse({
      ...overviewFixture(),
      response: { ok: true, data: oldResponse },
      outcomes: { ok: true, data: oldOutcomes },
    })
    expect(parsed.response.ok).toBe(true)
    expect(parsed.outcomes.ok).toBe(true)
  })
})
