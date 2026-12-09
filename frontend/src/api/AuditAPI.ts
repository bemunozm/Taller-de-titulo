import api from '@/lib/axios'
import { toApiError } from '@/helpers/httpErrors'
import {
  isAuditKind,
  type AuditActor,
  type AuditCatalog,
  type AuditListQuery,
  type AuditLogRow,
  type AuditMetadata,
  type AuditPage,
  type AuditPerson,
  type AuditStats,
  type AuditStatsQuery,
} from '@/types/audit'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
}

function toText(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

/** Parámetros de la URL: lo vacío no se envía y los booleanos van como `true`. */
function toParams(query: object): Record<string, string | number | boolean> {
  const params: Record<string, string | number | boolean> = {}
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '' || value === false) continue
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') params[key] = value
  }
  return params
}

function toActor(value: unknown): AuditActor | null {
  if (!isRecord(value)) return null
  const { id, name, email } = value
  if (typeof id !== 'string') return null
  return { id, name: typeof name === 'string' ? name : '', email: typeof email === 'string' ? email : '' }
}

function toMetadata(value: unknown): AuditMetadata | null {
  if (!isRecord(value)) return null
  const metadata: AuditMetadata = {}
  if (typeof value.ip === 'string') metadata.ip = value.ip
  if (typeof value.userAgent === 'string') metadata.userAgent = value.userAgent
  if (typeof value.requestId === 'string') metadata.requestId = value.requestId
  if (typeof value.endpoint === 'string') metadata.endpoint = value.endpoint
  if (typeof value.method === 'string') metadata.method = value.method
  if (typeof value.statusCode === 'number') metadata.statusCode = value.statusCode
  if (typeof value.duration === 'number') metadata.duration = value.duration
  return metadata
}

/** Una fila del servidor con la forma que la interfaz espera; `null` si no trae ni id ni fecha. */
export function toAuditRow(raw: unknown): AuditLogRow | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.createdAt !== 'string') return null
  const row: AuditLogRow = {
    id: raw.id,
    organizationId: toText(raw.organizationId),
    module: String(raw.module ?? '') as AuditLogRow['module'],
    action: String(raw.action ?? '') as AuditLogRow['action'],
    userId: toText(raw.userId),
    user: toActor(raw.user),
    actorRoles: Array.isArray(raw.actorRoles) ? raw.actorRoles.filter((role): role is string => typeof role === 'string') : [],
    entityId: toText(raw.entityId),
    entityType: toText(raw.entityType),
    entityLabel: toText(raw.entityLabel),
    oldValue: raw.oldValue ?? null,
    newValue: raw.newValue ?? null,
    metadata: toMetadata(raw.metadata),
    description: toText(raw.description),
    createdAt: raw.createdAt,
  }
  if ('organization' in raw) {
    const organization = raw.organization
    row.organization =
      isRecord(organization) && typeof organization.id === 'string' && typeof organization.name === 'string'
        ? { id: organization.id, name: organization.name }
        : null
  }
  return row
}

function toPage(raw: unknown): AuditPage {
  const record = isRecord(raw) ? raw : {}
  const rows = Array.isArray(record.data) ? record.data.map(toAuditRow).filter((row): row is AuditLogRow => row !== null) : []
  const meta = isRecord(record.meta) ? record.meta : {}
  const total = toCount(meta.total)
  return {
    data: rows,
    meta: {
      total: Math.max(total, rows.length),
      page: Math.max(1, toCount(meta.page)),
      limit: toCount(meta.limit) || rows.length,
      totalPages: toCount(meta.totalPages),
    },
  }
}

const LOAD_FAILED = 'No se pudieron cargar los registros'

/** Bitácora del condominio (más reciente primero). Todo filtro y búsqueda los resuelve el servidor. */
export async function getAuditLogs(query: AuditListQuery): Promise<AuditPage> {
  try {
    const { data } = await api.get<unknown>('/audit', { params: toParams(query) })
    return toPage(data)
  } catch (error) {
    throw toApiError(error, LOAD_FAILED, {
      403: 'No tienes permiso para ver la auditoría',
    })
  }
}

/** Un registro por id; `null` si no existe o está fuera de tu alcance (el servidor responde 200 sin cuerpo). */
export async function getAuditLogById(id: string): Promise<AuditLogRow | null> {
  try {
    const { data } = await api.get<unknown>(`/audit/${encodeURIComponent(id)}`)
    return toAuditRow(data)
  } catch (error) {
    throw toApiError(error, 'No se pudo cargar el registro', {
      400: 'El enlace de este registro no es válido',
      403: 'No tienes permiso para ver este registro',
    })
  }
}

/** Totales del período con los mismos filtros de la lista. */
export async function getAuditStats(query: AuditStatsQuery = {}): Promise<AuditStats> {
  try {
    const { data } = await api.get<unknown>('/audit/stats', { params: toParams(query) })
    const raw = isRecord(data) ? data : {}
    return {
      totalLogs: toCount(raw.totalLogs),
      people: toCount(raw.people),
      manualOpenings: toCount(raw.manualOpenings),
      failedLogins: typeof raw.failedLogins === 'number' ? toCount(raw.failedLogins) : null,
      moduleStats: Array.isArray(raw.moduleStats)
        ? raw.moduleStats.flatMap((item: unknown) =>
            isRecord(item) && typeof item.module === 'string' ? [{ module: item.module, count: toCount(item.count) }] : [],
          )
        : [],
      topUsers: Array.isArray(raw.topUsers)
        ? raw.topUsers.flatMap((item: unknown) =>
            isRecord(item) && typeof item.userId === 'string'
              ? [{ userId: item.userId, name: toText(item.name), email: toText(item.email), count: toCount(item.count) }]
              : [],
          )
        : [],
    }
  } catch (error) {
    throw toApiError(error, 'No se pudieron cargar los totales', {
      403: 'No tienes permiso para ver los totales',
    })
  }
}

/** Personas con actividad en el rango (solo id y nombre), para el filtro "Persona". */
export async function getAuditPeople(range: { startDate?: string; endDate?: string; organizationId?: string } = {}): Promise<AuditPerson[]> {
  try {
    const { data } = await api.get<unknown>('/audit/people', { params: toParams(range) })
    return Array.isArray(data)
      ? data.flatMap((item: unknown) =>
          isRecord(item) && typeof item.id === 'string' ? [{ id: item.id, name: typeof item.name === 'string' ? item.name : '' }] : [],
        )
      : []
  } catch (error) {
    throw toApiError(error, 'No se pudo cargar la lista de personas')
  }
}

/** Qué ofrecer en los filtros: solo lo que tiene emisor. */
export async function getAuditCatalog(): Promise<AuditCatalog> {
  try {
    const { data } = await api.get<unknown>('/audit/catalog')
    const raw = isRecord(data) ? data : {}
    return {
      kinds: Array.isArray(raw.kinds) ? raw.kinds.filter(isAuditKind) : [],
      modules: Array.isArray(raw.modules)
        ? raw.modules.flatMap((item: unknown) =>
            isRecord(item) && typeof item.module === 'string' ? [{ module: item.module, emitted: item.emitted === true }] : [],
          )
        : [],
      actions: Array.isArray(raw.actions)
        ? raw.actions.flatMap((item: unknown) =>
            isRecord(item) && typeof item.action === 'string' ? [{ action: item.action, emitted: item.emitted === true }] : [],
          )
        : [],
      entityTypes: Array.isArray(raw.entityTypes) ? raw.entityTypes.filter((value): value is string => typeof value === 'string') : [],
    }
  } catch (error) {
    throw toApiError(error, 'No se pudo cargar el catálogo')
  }
}

/** Tope de registros que baja una exportación: más allá, conviene acotar el período. */
export const EXPORT_AUDIT_CAP = 5000
const EXPORT_PAGE_SIZE = 200

/**
 * Todo lo que coincide con los filtros (de 200 en 200, hasta `EXPORT_AUDIT_CAP`),
 * para exportarlo. `truncated` avisa si hubo más.
 */
export async function listAllAuditLogs(
  query: Omit<AuditListQuery, 'page' | 'limit'>,
): Promise<{ items: AuditLogRow[]; total: number; truncated: boolean }> {
  const items: AuditLogRow[] = []
  let total = 0
  let page = 1
  while (items.length < EXPORT_AUDIT_CAP) {
    const result = await getAuditLogs({ ...query, page, limit: EXPORT_PAGE_SIZE })
    items.push(...result.data)
    total = result.meta.total
    if (result.data.length === 0 || items.length >= total) break
    page += 1
  }
  const kept = items.slice(0, EXPORT_AUDIT_CAP)
  return { items: kept, total, truncated: kept.length < total }
}
