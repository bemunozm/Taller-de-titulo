import { useQuery } from '@tanstack/react-query'
import { getAuditCatalog, getAuditLogById, getAuditLogs, getAuditPeople, getAuditStats } from '@/api/AuditAPI'
import { EMITTED_AUDIT_ACTIONS, EMITTED_AUDIT_MODULES, type AuditLogRow, type AuditPerson, type AuditStats, type AuditStatsQuery } from '@/types/audit'
import { useTraceFeed, type TraceFeed } from './useTraceFeed'

/** Registros por página ("Ver más" pide otra igual). */
export const AUDIT_PAGE_SIZE = 40
/** Cada cuánto se revisa si hay registros nuevos (moderado: la bitácora no es un monitor en vivo). */
export const AUDIT_REFRESH_MS = 30_000

const getRowId = (row: AuditLogRow) => row.id
const getRowTime = (row: AuditLogRow) => row.createdAt

interface UseAuditFeedOptions {
  query: AuditStatsQuery
  enabled: boolean
  /** El período llega hasta hoy: se revisa si hay registros nuevos sin mover la lista. */
  watch: boolean
}

/** Bitácora paginada en el servidor (filtros, búsqueda y período), con aviso de registros nuevos. */
export function useAuditFeed({ query, enabled, watch }: UseAuditFeedOptions): TraceFeed<AuditLogRow> {
  return useTraceFeed<AuditLogRow>({
    queryKey: ['audit', 'list', query],
    // El servidor pagina por número de página; el hook, por posición.
    fetchPage: async (offset, limit) => {
      const page = await getAuditLogs({ ...query, page: Math.floor(offset / limit) + 1, limit })
      return { items: page.data, total: page.meta.total }
    },
    getId: getRowId,
    getTime: getRowTime,
    enabled,
    pageSize: AUDIT_PAGE_SIZE,
    probeInterval: watch ? AUDIT_REFRESH_MS : false,
  })
}

/** Totales del período con los mismos filtros de la lista. */
export function useAuditStats(query: AuditStatsQuery, enabled: boolean) {
  return useQuery<AuditStats>({
    queryKey: ['audit', 'stats', query],
    queryFn: () => getAuditStats(query),
    enabled,
    retry: false,
  })
}

export function useAuditPeople(range: { startDate?: string; endDate?: string; organizationId?: string } | null) {
  return useQuery<AuditPerson[]>({
    queryKey: ['audit', 'people', range],
    queryFn: () => getAuditPeople(range ?? {}),
    enabled: range !== null,
    staleTime: 60_000,
    retry: false,
  })
}

function useAuditCatalog() {
  return useQuery({ queryKey: ['audit', 'catalog'], queryFn: getAuditCatalog, staleTime: 60 * 60_000, retry: false })
}

/** Áreas que ofrecer en el filtro: las que tienen emisor (el catálogo del servidor; sin él, la lista conocida). */
export function useAuditAreas(): ReadonlyArray<string> {
  const emitted = useAuditCatalog().data?.modules.filter((module) => module.emitted).map((module) => module.module)
  return emitted && emitted.length > 0 ? emitted : EMITTED_AUDIT_MODULES
}

/** Acciones que ofrecer en el filtro: las que tienen emisor, con la misma regla que las áreas. */
export function useAuditActions(): ReadonlyArray<string> {
  const emitted = useAuditCatalog().data?.actions.filter((action) => action.emitted).map((action) => action.action)
  return emitted && emitted.length > 0 ? emitted : EMITTED_AUDIT_ACTIONS
}

/** Un registro por id cuando la lista aún no lo trae (enlace directo, otra página). `null` = no existe o no es tuyo. */
export function useAuditEntry(id: string | null, initial: AuditLogRow | undefined) {
  return useQuery<AuditLogRow | null>({
    queryKey: ['audit', 'entry', id],
    queryFn: () => getAuditLogById(id ?? ''),
    enabled: id !== null && initial === undefined,
    retry: false,
  })
}
