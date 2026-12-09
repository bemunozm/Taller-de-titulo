import api from '@/lib/axios'
import { toApiError } from '@/helpers/httpErrors'
import type { SystemLogDetail, SystemLogPage, SystemLogQuery, SystemLogRow, SystemLogStats } from '@/types/logs'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
}

function toText(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function toNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function toParams(query: object): Record<string, string | number> {
  const params: Record<string, string | number> = {}
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue
    if (typeof value === 'string' || typeof value === 'number') params[key] = value
  }
  return params
}

function toCountMap(value: unknown): Record<string, number> {
  const result: Record<string, number> = {}
  if (!isRecord(value)) return result
  for (const [key, count] of Object.entries(value)) result[key] = toCount(count)
  return result
}

function toLogRow(raw: unknown): SystemLogRow | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.createdAt !== 'string') return null
  return {
    id: raw.id,
    level: String(raw.level ?? ''),
    type: String(raw.type ?? ''),
    service: String(raw.service ?? ''),
    message: typeof raw.message === 'string' ? raw.message : '',
    method: toText(raw.method),
    url: toText(raw.url),
    statusCode: toNumber(raw.statusCode),
    responseTime: toNumber(raw.responseTime),
    errorMessage: toText(raw.errorMessage),
    correlationId: toText(raw.correlationId),
    ipAddress: toText(raw.ipAddress),
    createdAt: raw.createdAt,
  }
}

function toPage(raw: unknown): SystemLogPage {
  const record = isRecord(raw) ? raw : {}
  const rows = Array.isArray(record.data) ? record.data.map(toLogRow).filter((row): row is SystemLogRow => row !== null) : []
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

/** Registros técnicos (más reciente primero): solo el super administrador. */
export async function getSystemLogs(query: SystemLogQuery): Promise<SystemLogPage> {
  try {
    const { data } = await api.get<unknown>('/logs', { params: toParams(query) })
    return toPage(data)
  } catch (error) {
    throw toApiError(error, LOAD_FAILED, { 403: 'Solo el super administrador puede ver los registros técnicos' })
  }
}

/** Registro completo, con cuerpos y traza (el servidor ya redactó datos personales). */
export async function getSystemLogById(id: string): Promise<SystemLogDetail> {
  try {
    const { data } = await api.get<unknown>(`/logs/${encodeURIComponent(id)}`)
    const row = toLogRow(data)
    if (!row || !isRecord(data)) throw new Error('No se pudo leer el registro')
    return {
      ...row,
      requestData: data.requestData ?? null,
      responseData: data.responseData ?? null,
      metadata: isRecord(data.metadata) ? data.metadata : null,
      stackTrace: toText(data.stackTrace),
      userAgent: toText(data.userAgent),
    }
  } catch (error) {
    throw toApiError(error, 'No se pudo cargar el registro', {
      400: 'El enlace de este registro no es válido',
      404: 'Ese registro ya no existe. Los registros técnicos se limpian con el tiempo.',
    })
  }
}

/** Resumen del período; el rango se aplica a todas las cifras. */
export async function getSystemLogStats(range: { startDate?: string; endDate?: string } = {}): Promise<SystemLogStats> {
  try {
    const { data } = await api.get<unknown>('/logs/stats', { params: toParams(range) })
    const raw = isRecord(data) ? data : {}
    return {
      totalLogs: toCount(raw.totalLogs),
      errorCount: toCount(raw.errorCount),
      medianResponseTime: toCount(raw.medianResponseTime),
      byLevel: toCountMap(raw.byLevel),
      topErrors: Array.isArray(raw.topErrors)
        ? raw.topErrors.flatMap((item: unknown) =>
            isRecord(item) && typeof item.message === 'string'
              ? [{ message: item.message, count: toCount(item.count), lastAt: typeof item.lastAt === 'string' ? item.lastAt : '' }]
              : [],
          )
        : [],
    }
  } catch (error) {
    throw toApiError(error, 'No se pudo cargar el resumen', { 403: 'Solo el super administrador puede ver los registros técnicos' })
  }
}

/** Otros registros con el mismo identificador de seguimiento ("Misma operación"). */
export async function getLogsByCorrelationId(correlationId: string, limit = 50): Promise<SystemLogRow[]> {
  const page = await getSystemLogs({ correlationId, limit })
  return page.data
}

/** Tope de registros que baja una exportación. */
export const EXPORT_LOGS_CAP = 5000
const EXPORT_PAGE_SIZE = 200

export async function listAllSystemLogs(
  query: Omit<SystemLogQuery, 'page' | 'limit'>,
): Promise<{ items: SystemLogRow[]; total: number; truncated: boolean }> {
  const items: SystemLogRow[] = []
  let total = 0
  let page = 1
  while (items.length < EXPORT_LOGS_CAP) {
    const result = await getSystemLogs({ ...query, page, limit: EXPORT_PAGE_SIZE })
    items.push(...result.data)
    total = result.meta.total
    if (result.data.length === 0 || items.length >= total) break
    page += 1
  }
  const kept = items.slice(0, EXPORT_LOGS_CAP)
  return { items: kept, total, truncated: kept.length < total }
}
