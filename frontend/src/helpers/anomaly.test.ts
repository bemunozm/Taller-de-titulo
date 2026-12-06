import { describe, expect, it } from 'vitest'
import {
  anomalyDetailPath,
  ANOMALY_AI_POLL_MAX_UPDATES,
  ANOMALY_AI_POLL_MS,
  anomalyAiPollInterval,
  anomalyStatusActions,
  formatAnomalyConfidence,
  formatAnomalyDuration,
} from './anomaly'

describe('anomaly helpers', () => {
  it('anomalyDetailPath codifica el id', () => {
    expect(anomalyDetailPath('abc')).toBe('/traceability/anomalies/abc')
    expect(anomalyDetailPath('../x')).toBe('/traceability/anomalies/..%2Fx')
  })

  it('formatAnomalyConfidence y formatAnomalyDuration', () => {
    expect(formatAnomalyConfidence(0.917)).toBe('92%')
    expect(formatAnomalyDuration(45)).toBe('45 s')
    expect(formatAnomalyDuration(65)).toBe('1 min 5 s')
    expect(formatAnomalyDuration(null)).toBeNull()
    expect(formatAnomalyDuration(-1)).toBeNull()
  })

  it('una anomalía abierta se puede revisar, descartar o marcar falsa alarma', () => {
    expect(anomalyStatusActions('open').map((action) => action.target)).toEqual(['reviewed', 'dismissed', 'false_alarm'])
  })

  it.each(['reviewed', 'dismissed', 'false_alarm'] as const)('una anomalía %s solo se reabre', (status) => {
    const actions = anomalyStatusActions(status)
    expect(actions.map((action) => action.target)).toEqual(['open'])
    expect(actions[0].label).toBe('Reabrir')
  })

  it('anomalyAiPollInterval refresca solo mientras la IA analiza y con tope', () => {
    expect(anomalyAiPollInterval(true, 1)).toBe(ANOMALY_AI_POLL_MS)
    expect(anomalyAiPollInterval(false, 1)).toBe(false)
    expect(anomalyAiPollInterval(true, ANOMALY_AI_POLL_MAX_UPDATES)).toBe(false)
  })
})
