import type { MetricsPreset, MetricsRangeInput } from './metricsRange'
import type { RangePreset } from './traceRange'
import { filterChanges, TRACE_PARAMS } from './traceUrl'

const TRACE_PRESET: Record<MetricsPreset, RangePreset> = {
  today: 'today',
  '7d': '7days',
  '30d': '30days',
  custom: 'custom',
}

/** Enlace a la pestaña de alertas de Trazabilidad con el mismo período que se está mirando. */
export function alertsLink(input: MetricsRangeInput): string {
  const changes = filterChanges({
    range: { preset: TRACE_PRESET[input.preset], from: input.from, to: input.to },
    camera: '',
    result: '',
  })
  const params = new URLSearchParams({ [TRACE_PARAMS.tab]: 'alerts' })
  for (const [key, value] of Object.entries(changes)) {
    if (value !== null) params.set(key, value)
  }
  return `/traceability?${params.toString()}`
}
