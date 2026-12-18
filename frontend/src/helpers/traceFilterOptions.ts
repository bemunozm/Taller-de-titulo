import { ANOMALY_STATUSES } from '@/types/anomaly'
import { getAccessDecisionMeta } from './accessDecision'
import { alertStatusLabel } from './alertLabels'
import { NO_PLATE_RESULT, type TraceTab } from './traceUrl'

export interface FilterOption {
  value: string
  label: string
}

const VEHICLE_RESULTS = ['Permitido', 'Denegado', 'Pendiente', 'Expirado', 'Registrado', 'Duplicado'] as const

export const NO_PLATE_LABEL = 'Sin patente leída'

/**
 * Opciones del filtro "resultado" de cada pestaña (la primera es "todos"). `withNoPlate` agrega
 * "Sin patente leída" a vehículos: solo para quien ve toda la trazabilidad.
 */
export function getResultOptions(tab: TraceTab, withNoPlate = false): FilterOption[] {
  if (tab === 'vehicles') {
    return [
      { value: '', label: 'Todos los resultados' },
      ...VEHICLE_RESULTS.map((decision) => ({ value: decision, label: getAccessDecisionMeta(decision).label })),
      ...(withNoPlate ? [{ value: NO_PLATE_RESULT, label: NO_PLATE_LABEL }] : []),
    ]
  }
  if (tab === 'alerts') {
    return [
      { value: '', label: 'Todos los estados' },
      ...ANOMALY_STATUSES.map((status) => ({ value: status, label: alertStatusLabel(status).label })),
    ]
  }
  return [
    { value: '', label: 'Entradas y salidas' },
    { value: 'entry', label: 'Solo entradas' },
    { value: 'exit', label: 'Solo salidas' },
  ]
}

/** Nombre del filtro "resultado" en cada pestaña. */
export const RESULT_FILTER_LABEL: Record<TraceTab, string> = {
  vehicles: 'Resultado',
  alerts: 'Estado',
  people: 'Dirección',
}

/** "1 registro nuevo" / "3 registros nuevos". */
export function describePending(count: number): string {
  return count === 1 ? '1 registro nuevo' : `${count} registros nuevos`
}
