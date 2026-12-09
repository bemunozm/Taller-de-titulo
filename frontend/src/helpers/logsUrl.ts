import type { SystemLogQuery, SystemLogRow } from '@/types/logs'
import { formatDuration, isLogLevelFilter, levelMeta, levelQuery, serviceLabel, typeLabel, type LogLevelFilter } from './logLabels'
import { isRecordsPreset, type RecordsPreset, type RecordsRangeInput } from './recordsRange'
import { formatChileDateTime } from './chileTime'
import { escapeCsvCell } from './traceCsv'

/** Estado de Registros técnicos en la URL: `?range=&from=&to=&level=warn|error&service=&type=&q=&item=`. */

export const LOG_PARAMS = {
  range: 'range',
  from: 'from',
  to: 'to',
  level: 'level',
  service: 'service',
  type: 'type',
  query: 'q',
  item: 'item',
} as const

/** Lo de hoy: lo que se mira al abrir una pantalla de diagnóstico. */
export const LOGS_DEFAULT_PRESET: RecordsPreset = 'today'
export const LOGS_QUERY_MAX_LENGTH = 100

const DATE_VALUE = /^\d{4}-\d{2}-\d{2}$/
const TOKEN_VALUE = /^[A-Z_]{1,40}$/

export interface LogFilters {
  range: RecordsRangeInput
  level: LogLevelFilter
  service: string
  type: string
  query: string
}

export const DEFAULT_LOG_FILTERS: LogFilters = {
  range: { preset: LOGS_DEFAULT_PRESET, from: '', to: '' },
  level: 'all',
  service: '',
  type: '',
  query: '',
}

export function readLogFilters(params: URLSearchParams): LogFilters {
  const rawRange = params.get(LOG_PARAMS.range)
  const preset = isRecordsPreset(rawRange) ? rawRange : LOGS_DEFAULT_PRESET
  const from = params.get(LOG_PARAMS.from) ?? ''
  const to = params.get(LOG_PARAMS.to) ?? ''
  const level = params.get(LOG_PARAMS.level)
  const service = params.get(LOG_PARAMS.service) ?? ''
  const type = params.get(LOG_PARAMS.type) ?? ''
  return {
    range: {
      preset,
      from: preset === 'custom' && DATE_VALUE.test(from) ? from : '',
      to: preset === 'custom' && DATE_VALUE.test(to) ? to : '',
    },
    level: isLogLevelFilter(level) ? level : 'all',
    service: TOKEN_VALUE.test(service) ? service : '',
    type: TOKEN_VALUE.test(type) ? type : '',
    query: (params.get(LOG_PARAMS.query) ?? '').trim().slice(0, LOGS_QUERY_MAX_LENGTH),
  }
}

export function logFilterChanges(filters: LogFilters): Record<string, string | null> {
  const { range } = filters
  return {
    [LOG_PARAMS.range]: range.preset === LOGS_DEFAULT_PRESET ? null : range.preset,
    [LOG_PARAMS.from]: range.preset === 'custom' && range.from ? range.from : null,
    [LOG_PARAMS.to]: range.preset === 'custom' && range.to ? range.to : null,
    [LOG_PARAMS.level]: filters.level === 'all' ? null : filters.level,
    [LOG_PARAMS.service]: filters.service || null,
    [LOG_PARAMS.type]: filters.type || null,
    [LOG_PARAMS.query]: filters.query || null,
  }
}

export function hasActiveLogFilters(filters: LogFilters): boolean {
  return filters.range.preset !== LOGS_DEFAULT_PRESET || filters.level !== 'all' || filters.service !== '' || filters.type !== ''
}

export function buildLogQuery(filters: LogFilters, range: { from: string; to: string } | null): Omit<SystemLogQuery, 'page' | 'limit'> {
  return {
    level: levelQuery(filters.level),
    service: filters.service || undefined,
    type: filters.type || undefined,
    search: filters.query || undefined,
    startDate: range?.from,
    endDate: range?.to,
  }
}

const BOM = '﻿'
export const LOG_CSV_HEADERS = [
  'Fecha (hora de Chile)',
  'Nivel',
  'Servicio',
  'Tipo',
  'Mensaje',
  'Método',
  'Dirección (URL)',
  'Tardó',
  'Código de respuesta',
  'Error',
  'IP',
] as const

/** CSV de los registros técnicos filtrados (fecha en hora de Chile, comillas escapadas, BOM UTF-8). */
export function buildLogCsv(rows: ReadonlyArray<SystemLogRow>): string {
  const lines = [
    LOG_CSV_HEADERS as ReadonlyArray<string>,
    ...rows.map((row) => [
      formatChileDateTime(row.createdAt),
      levelMeta(row.level).label,
      serviceLabel(row.service),
      typeLabel(row.type),
      row.message,
      row.method ?? '',
      row.url ?? '',
      row.responseTime === null ? '' : formatDuration(row.responseTime),
      row.statusCode === null ? '' : String(row.statusCode),
      row.errorMessage ?? '',
      row.ipAddress ?? '',
    ]),
  ].map((row) => row.map(escapeCsvCell).join(','))
  return `${BOM}${lines.join('\r\n')}\r\n`
}
