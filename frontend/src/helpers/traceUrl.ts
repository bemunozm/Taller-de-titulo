import { isAccessDecision } from './accessDecision'
import { DEFAULT_RANGE_PRESET, isRangePreset, type RangeInput } from './traceRange'
import { ANOMALY_STATUSES } from '@/types/anomaly'

/**
 * Estado de Trazabilidad en la URL: pestaña, registro abierto y filtros. Así
 * un enlace (o recargar la página) deja la vista como estaba.
 *
 * `?tab=vehicles|alerts|people&item=<id>&range=…&from=…&to=…&camera=<id>&result=…`
 */

export type TraceTab = 'vehicles' | 'alerts' | 'people'

/** Valor de `?result=` en vehículos para ver solo los que cruzaron sin que se leyera su patente. */
export const NO_PLATE_RESULT = 'no-plate'

export const TRACE_TABS: ReadonlyArray<TraceTab> = ['vehicles', 'alerts', 'people']

export const TRACE_PARAMS = {
  tab: 'tab',
  item: 'item',
  range: 'range',
  from: 'from',
  to: 'to',
  camera: 'camera',
  result: 'result',
  /** Búsqueda inicial (p. ej. la patente desde Vehículos); se usa al abrir y se quita de la URL. */
  query: 'q',
} as const

/** Longitud máxima de la búsqueda: la misma que acepta el servidor. */
export const TRACE_QUERY_MAX_LENGTH = 100

/** Búsqueda inicial de `?q=`; vacía si no viene. */
export function readInitialQuery(params: URLSearchParams): string {
  return (params.get(TRACE_PARAMS.query) ?? '').trim().slice(0, TRACE_QUERY_MAX_LENGTH)
}

// Valores antiguos de `?tab=` (enlaces guardados y rutas de las notificaciones).
const LEGACY_TABS: Readonly<Record<string, TraceTab>> = {
  access: 'vehicles',
  anomalies: 'alerts',
}

/** Pestaña de un valor de `?tab=`, aceptando los valores antiguos; `null` si no es ninguno. */
export function parseTab(value: string | null | undefined): TraceTab | null {
  if (!value) return null
  if ((TRACE_TABS as ReadonlyArray<string>).includes(value)) return value as TraceTab
  return LEGACY_TABS[value] ?? null
}

export interface TraceFilters {
  range: RangeInput
  /** Id de la cámara; vacío = todas. */
  camera: string
  /** Resultado (vehículos), estado (alertas) o dirección (personas); vacío = todos. */
  result: string
}

const DATE_VALUE = /^\d{4}-\d{2}-\d{2}$/

/** Valores válidos del filtro "resultado" de cada pestaña. */
export function isValidResult(tab: TraceTab, value: string): boolean {
  if (tab === 'vehicles') return isAccessDecision(value) || value === NO_PLATE_RESULT
  if (tab === 'alerts') return (ANOMALY_STATUSES as ReadonlyArray<string>).includes(value)
  return value === 'entry' || value === 'exit'
}

export function readFilters(params: URLSearchParams, tab: TraceTab): TraceFilters {
  const rawRange = params.get(TRACE_PARAMS.range)
  const preset = isRangePreset(rawRange) ? rawRange : DEFAULT_RANGE_PRESET
  const from = params.get(TRACE_PARAMS.from) ?? ''
  const to = params.get(TRACE_PARAMS.to) ?? ''
  const result = params.get(TRACE_PARAMS.result) ?? ''
  return {
    range: {
      preset,
      from: preset === 'custom' && DATE_VALUE.test(from) ? from : '',
      to: preset === 'custom' && DATE_VALUE.test(to) ? to : '',
    },
    camera: params.get(TRACE_PARAMS.camera) ?? '',
    result: isValidResult(tab, result) ? result : '',
  }
}

/** Cambios de URL para un filtro; los valores por defecto se quitan para dejar la URL corta. */
export function filterChanges(filters: TraceFilters): Record<string, string | null> {
  const { range } = filters
  return {
    [TRACE_PARAMS.range]: range.preset === DEFAULT_RANGE_PRESET ? null : range.preset,
    [TRACE_PARAMS.from]: range.preset === 'custom' && range.from ? range.from : null,
    [TRACE_PARAMS.to]: range.preset === 'custom' && range.to ? range.to : null,
    [TRACE_PARAMS.camera]: filters.camera || null,
    [TRACE_PARAMS.result]: filters.result || null,
  }
}

/** ¿Hay algún filtro distinto del inicial? (el rango por defecto no cuenta) */
export function hasActiveFilters(filters: TraceFilters): boolean {
  return filters.range.preset !== DEFAULT_RANGE_PRESET || filters.camera !== '' || filters.result !== ''
}
