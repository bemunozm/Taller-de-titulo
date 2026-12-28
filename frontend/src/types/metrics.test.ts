import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { overviewFixture } from '@/test/metricsFixtures'
import { GATE_STAGE_KEYS, gateResponseExportSchema, metricsOverviewSchema } from './metrics'

// Contrato compartido con el backend: contracts/metrics-lpr.json (los ejemplos son lo que el servidor manda).
interface MetricsContract {
  plateReadRate: { example: unknown }
  gateResponse: { example: unknown; stageKeysOrder: string[] }
}

const contractPath = [resolve(process.cwd(), '..', 'contracts', 'metrics-lpr.json'), resolve(process.cwd(), 'contracts', 'metrics-lpr.json')].find((candidate) =>
  existsSync(candidate),
)
if (!contractPath) throw new Error('No se encontró contracts/metrics-lpr.json')
const contract = JSON.parse(readFileSync(contractPath, 'utf8')) as MetricsContract

describe('metricsOverviewSchema con las secciones LPR del contrato', () => {
  const base = JSON.parse(JSON.stringify(overviewFixture())) as Record<string, unknown>

  it('el ejemplo de plateReadRate del contrato se lee entero', () => {
    const parsed = metricsOverviewSchema.parse({ ...base, plateReadRate: contract.plateReadRate.example })
    expect(parsed.plateReadRate).toEqual(contract.plateReadRate.example)
  })

  it('el ejemplo de gateResponse del contrato se lee entero', () => {
    const parsed = metricsOverviewSchema.parse({ ...base, gateResponse: contract.gateResponse.example })
    expect(parsed.gateResponse).toEqual(contract.gateResponse.example)
  })

  it('los tramos van en el mismo orden y con los mismos nombres que el contrato', () => {
    expect([...GATE_STAGE_KEYS]).toEqual(contract.gateResponse.stageKeysOrder)
  })

  it('un servidor que aún no envía las secciones deja el campo sin definir (no falla)', () => {
    const { plateReadRate, gateResponse, ...old } = base
    void plateReadRate
    void gateResponse
    const parsed = metricsOverviewSchema.parse(old)
    expect(parsed.plateReadRate).toBeUndefined()
    expect(parsed.gateResponse).toBeUndefined()
  })

  it('un servidor que aún no envía el cruce ni las franjas no deja sin vista la respuesta del portón', () => {
    const example = JSON.parse(JSON.stringify(contract.gateResponse.example)) as { data: Record<string, unknown> }
    delete example.data.daytime
    delete example.data.nighttime
    delete example.data.sinceCrossing
    const parsed = metricsOverviewSchema.parse({ ...base, gateResponse: example })
    expect(parsed.gateResponse).toEqual(example)
  })

  it('la exportación del portón conserva las columnas del cruce y también se lee sin ellas', () => {
    const row = {
      attemptId: 'a1',
      cameraId: null,
      cameraName: null,
      vehicleFirstSeenAt: '2026-12-08T15:30:00Z',
      openConfirmedAt: '2026-12-08T15:30:03Z',
      totalMs: 3000,
      appearToFirstReadMs: 1000,
      firstReadToEmitMs: 1000,
      emitToDecisionMs: 500,
      decisionToOrderMs: 30,
      orderToConfirmMs: 470,
      withinTarget: true,
    }
    const crossing = { crossedAt: '2026-12-08T15:30:02Z', crossingToConfirmMs: 1000, withinTargetSinceCrossing: true }
    const noCrossing = { crossedAt: null, crossingToConfirmMs: null, withinTargetSinceCrossing: null }
    const rows = [{ ...row, ...crossing }, { ...row, ...noCrossing }, row]
    const range = { from: 'a', to: 'b', timezone: 'America/Santiago' }
    expect(gateResponseExportSchema.parse({ range, rows, total: 3, truncated: false }).rows).toEqual(rows)
  })

  it('una sección con forma inesperada cuenta como fallida sin tumbar el resto', () => {
    const parsed = metricsOverviewSchema.parse({ ...base, plateReadRate: { ok: true, data: { totals: 'mal' } } })
    expect(parsed.plateReadRate).toEqual({ ok: false })
    expect(parsed.response.ok).toBe(true)
  })

  it('un tramo desconocido invalida solo la sección de la respuesta del portón', () => {
    const example = JSON.parse(JSON.stringify(contract.gateResponse.example)) as { data: { stages: Array<{ key: string }> } }
    example.data.stages[0].key = 'otro_tramo'
    const parsed = metricsOverviewSchema.parse({ ...base, gateResponse: example })
    expect(parsed.gateResponse).toEqual({ ok: false })
  })
})
