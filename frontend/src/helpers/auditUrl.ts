import { isAuditKind, type AuditKind, type AuditStatsQuery } from '@/types/audit'
import { isRecordsPreset, type RecordsPreset, type RecordsRangeInput } from './recordsRange'

/**
 * Estado de Auditoría en la URL: un enlace (o recargar) deja la vista como estaba.
 *
 * `?range=today|yesterday|7d|30d|custom&from=&to=&person=<id>&area=<MÓDULO>&action=<ACCIÓN>&kind=changes|gate|sessions|privacy
 *  &reads=1&q=<texto>&item=<id>&org=<id>&entityType=&entityId=`
 */

export const AUDIT_PARAMS = {
  range: 'range',
  from: 'from',
  to: 'to',
  person: 'person',
  area: 'area',
  action: 'action',
  kind: 'kind',
  reads: 'reads',
  query: 'q',
  item: 'item',
  org: 'org',
  entityType: 'entityType',
  entityId: 'entityId',
} as const

/** Los últimos 7 días: lo que más se mira al llegar. */
export const AUDIT_DEFAULT_PRESET: RecordsPreset = '7d'
export const AUDIT_DEFAULT_KIND: AuditKind = 'all'

/** Largo máximo de la búsqueda: el mismo que acepta el servidor. */
export const AUDIT_QUERY_MAX_LENGTH = 100

const DATE_VALUE = /^\d{4}-\d{2}-\d{2}$/
const UUID_VALUE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const AREA_VALUE = /^[A-Z_]{1,40}$/

export interface AuditFilters {
  range: RecordsRangeInput
  /** Id de la persona; vacío = todas. */
  person: string
  /** Módulo (`AuditModule`); vacío = todas las áreas. */
  area: string
  /** Acción (`AuditAction`); vacío = todas. */
  action: string
  kind: AuditKind
  includeReads: boolean
  /** Condominio (solo super administrador); vacío = todos. */
  org: string
  /** Solo lo que pasó con una cosa concreta (una cámara, un rol…). */
  entityType: string
  entityId: string
  query: string
}

export const DEFAULT_AUDIT_FILTERS: AuditFilters = {
  range: { preset: AUDIT_DEFAULT_PRESET, from: '', to: '' },
  person: '',
  area: '',
  action: '',
  kind: AUDIT_DEFAULT_KIND,
  includeReads: false,
  org: '',
  entityType: '',
  entityId: '',
  query: '',
}

export function readAuditFilters(params: URLSearchParams): AuditFilters {
  const rawRange = params.get(AUDIT_PARAMS.range)
  const preset = isRecordsPreset(rawRange) ? rawRange : AUDIT_DEFAULT_PRESET
  const from = params.get(AUDIT_PARAMS.from) ?? ''
  const to = params.get(AUDIT_PARAMS.to) ?? ''
  const kind = params.get(AUDIT_PARAMS.kind)
  const org = params.get(AUDIT_PARAMS.org) ?? ''
  const area = params.get(AUDIT_PARAMS.area) ?? ''
  const action = params.get(AUDIT_PARAMS.action) ?? ''
  const person = (params.get(AUDIT_PARAMS.person) ?? '').slice(0, 64)
  const entityType = (params.get(AUDIT_PARAMS.entityType) ?? '').slice(0, 100)
  const entityId = (params.get(AUDIT_PARAMS.entityId) ?? '').slice(0, 100)
  const hasEntity = entityType !== '' && entityId !== ''
  return {
    range: {
      preset,
      from: preset === 'custom' && DATE_VALUE.test(from) ? from : '',
      to: preset === 'custom' && DATE_VALUE.test(to) ? to : '',
    },
    person,
    area: AREA_VALUE.test(area) ? area : '',
    action: AREA_VALUE.test(action) ? action : '',
    kind: isAuditKind(kind) ? kind : AUDIT_DEFAULT_KIND,
    includeReads: params.get(AUDIT_PARAMS.reads) === '1',
    org: UUID_VALUE.test(org) ? org : '',
    entityType: hasEntity ? entityType : '',
    entityId: hasEntity ? entityId : '',
    query: (params.get(AUDIT_PARAMS.query) ?? '').trim().slice(0, AUDIT_QUERY_MAX_LENGTH),
  }
}

/** Cambios de URL para un filtro; los valores por defecto se quitan para dejar la URL corta. */
export function auditFilterChanges(filters: AuditFilters): Record<string, string | null> {
  const { range } = filters
  const hasEntity = filters.entityType !== '' && filters.entityId !== ''
  return {
    [AUDIT_PARAMS.range]: range.preset === AUDIT_DEFAULT_PRESET ? null : range.preset,
    [AUDIT_PARAMS.from]: range.preset === 'custom' && range.from ? range.from : null,
    [AUDIT_PARAMS.to]: range.preset === 'custom' && range.to ? range.to : null,
    [AUDIT_PARAMS.person]: filters.person || null,
    [AUDIT_PARAMS.area]: filters.area || null,
    [AUDIT_PARAMS.action]: filters.action || null,
    [AUDIT_PARAMS.kind]: filters.kind === AUDIT_DEFAULT_KIND ? null : filters.kind,
    [AUDIT_PARAMS.reads]: filters.includeReads ? '1' : null,
    [AUDIT_PARAMS.org]: filters.org || null,
    [AUDIT_PARAMS.entityType]: hasEntity ? filters.entityType : null,
    [AUDIT_PARAMS.entityId]: hasEntity ? filters.entityId : null,
    [AUDIT_PARAMS.query]: filters.query || null,
  }
}

/** ¿Hay algún filtro distinto del inicial? (la búsqueda tiene su propio recuadro y no cuenta) */
export function hasActiveAuditFilters(filters: AuditFilters): boolean {
  return (
    filters.range.preset !== AUDIT_DEFAULT_PRESET ||
    filters.person !== '' ||
    filters.area !== '' ||
    filters.action !== '' ||
    filters.kind !== AUDIT_DEFAULT_KIND ||
    filters.includeReads ||
    filters.org !== '' ||
    filters.entityType !== ''
  )
}

/** Cuántos filtros se salen de lo inicial (para el punto del botón "Filtros"). */
export function countActiveAuditFilters(filters: AuditFilters): number {
  return [
    filters.range.preset !== AUDIT_DEFAULT_PRESET,
    filters.person !== '',
    filters.area !== '',
    filters.action !== '',
    filters.kind !== AUDIT_DEFAULT_KIND,
    filters.includeReads,
    filters.org !== '',
    filters.entityType !== '',
  ].filter(Boolean).length
}

/**
 * Los totales del período no cambian al elegir "Cambios" o "Sesiones": se piden sin el tipo, pero con
 * el resto de los filtros (período, persona, área, acción, condominio, consultas, búsqueda).
 */
export function buildAuditTotalsQuery(query: AuditStatsQuery): AuditStatsQuery {
  return { ...query, kind: undefined }
}

/**
 * Parámetros de `GET /audit` y `GET /audit/stats` para estos filtros. El condominio solo lo
 * entiende el super administrador: a los demás no se les envía.
 */
export function buildAuditQuery(
  filters: AuditFilters,
  range: { from: string; to: string } | null,
  options: { isSuperAdmin: boolean },
): AuditStatsQuery {
  return {
    kind: filters.kind === 'all' ? undefined : filters.kind,
    includeReads: filters.includeReads || undefined,
    module: filters.area || undefined,
    action: filters.action || undefined,
    userId: filters.person || undefined,
    organizationId: options.isSuperAdmin && filters.org ? filters.org : undefined,
    entityType: filters.entityType || undefined,
    entityId: filters.entityId || undefined,
    startDate: range?.from,
    endDate: range?.to,
    search: filters.query || undefined,
  }
}
