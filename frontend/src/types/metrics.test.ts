import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { overviewFixture } from '@/test/metricsFixtures'
import { GATE_STAGE_KEYS, metricsOverviewSchema } from './metrics'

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
