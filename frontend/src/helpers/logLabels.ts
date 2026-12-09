import type { TraceTone } from './traceTone'

/** Nombres llanos de los servicios, tipos y niveles de los registros técnicos. */

export const SERVICE_LABELS: Record<string, string> = {
  BACKEND: 'Servidor',
  MEDIAMTX: 'Video',
  WORKER_PYTHON: 'Lector de patentes',
  OPENAI: 'Asistente de voz',
  DATABASE: 'Base de datos',
  REDIS: 'Memoria rápida',
  FRONTEND: 'Aplicación',
}

export const TYPE_LABELS: Record<string, string> = {
  HTTP_REQUEST: 'Petición recibida',
  HTTP_RESPONSE: 'Respuesta enviada',
  MEDIAMTX_API: 'Servidor de video',
  WORKER_API: 'Lector de patentes',
  OPENAI_API: 'Asistente de voz',
  DATABASE: 'Base de datos',
  WEBSOCKET: 'Conexión en vivo',
  STREAM: 'Transmisión de video',
  DETECTION: 'Detección',
  NOTIFICATION: 'Notificación',
  SYSTEM: 'Sistema',
  EXCEPTION: 'Falla inesperada',
  AGENT_TOOL_CALL: 'Acción del asistente',
}

function fallback(value: string): string {
  const text = value.replace(/_/g, ' ').toLowerCase()
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export function serviceLabel(value: string): string {
  return SERVICE_LABELS[value] ?? fallback(value)
}

export function typeLabel(value: string): string {
  return TYPE_LABELS[value] ?? fallback(value)
}

export interface LevelMeta {
  label: string
  tone: TraceTone
}

/** El nivel se dice con palabras además del color. */
export function levelMeta(level: string): LevelMeta {
  switch (level) {
    case 'FATAL':
      return { label: 'Error grave', tone: 'danger' }
    case 'ERROR':
      return { label: 'Error', tone: 'danger' }
    case 'WARN':
      return { label: 'Aviso', tone: 'warning' }
    case 'INFO':
      return { label: 'Información', tone: 'muted' }
    case 'DEBUG':
      return { label: 'Depuración', tone: 'muted' }
    default:
      return { label: fallback(level), tone: 'muted' }
  }
}

export function isErrorLevel(level: string): boolean {
  return level === 'ERROR' || level === 'FATAL'
}

/**
 * Filtro "Nivel" de la pantalla. "Errores y fatales" junta ERROR y FATAL: un error grave nunca queda
 * fuera de la vista de errores ni de su resumen.
 */
export const LOG_LEVEL_FILTERS = ['all', 'error', 'warn', 'info', 'debug'] as const
export type LogLevelFilter = (typeof LOG_LEVEL_FILTERS)[number]

export const LOG_LEVEL_FILTER_LABELS: Record<LogLevelFilter, string> = {
  all: 'Todos',
  error: 'Errores y fatales',
  warn: 'Avisos',
  info: 'Información',
  debug: 'Depuración',
}

export function isLogLevelFilter(value: unknown): value is LogLevelFilter {
  return typeof value === 'string' && (LOG_LEVEL_FILTERS as ReadonlyArray<string>).includes(value)
}

/** Valor de `level` que entiende el servidor: uno o varios niveles separados por coma. */
export function levelQuery(filter: LogLevelFilter): string | undefined {
  switch (filter) {
    case 'error':
      return 'ERROR,FATAL'
    case 'warn':
      return 'WARN'
    case 'info':
      return 'INFO'
    case 'debug':
      return 'DEBUG'
    default:
      return undefined
  }
}

/** Niveles de mayor a menor gravedad: el orden de la barra y de la leyenda. */
export const LEVELS_BY_SEVERITY = ['FATAL', 'ERROR', 'WARN', 'INFO', 'DEBUG'] as const

/** "84 ms", "1,8 s"; `—` si el registro no trae tiempo. */
export function formatDuration(value: number | null): string {
  if (value === null) return '—'
  if (value < 1000) return `${Math.round(value)} ms`
  return `${(value / 1000).toFixed(1).replace('.', ',')} s`
}

/** Línea de resumen: "3 errores hoy · 1.204 registros · respuesta típica 84 ms". */
export function describeLogSummary(stats: { totalLogs: number; errorCount: number; medianResponseTime: number }, whenLabel: string): string[] {
  const errors = stats.errorCount === 0 ? `Sin errores ${whenLabel}` : `${stats.errorCount.toLocaleString('es-CL')} ${stats.errorCount === 1 ? 'error' : 'errores'} ${whenLabel}`
  const parts = [errors, `${stats.totalLogs.toLocaleString('es-CL')} ${stats.totalLogs === 1 ? 'registro' : 'registros'}`]
  if (stats.medianResponseTime > 0) parts.push(`respuesta típica ${formatDuration(stats.medianResponseTime)}`)
  return parts
}

/** Código de respuesta con su tono: 5xx rojo, 4xx ámbar. */
export function statusTone(code: number | null): TraceTone {
  if (code === null) return 'muted'
  if (code >= 500) return 'danger'
  if (code >= 400) return 'warning'
  return 'muted'
}
