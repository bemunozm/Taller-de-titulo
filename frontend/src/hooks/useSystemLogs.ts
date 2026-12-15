import { useQuery } from '@tanstack/react-query'
import { getLogsByCorrelationId, getSystemLogById, getSystemLogs, getSystemLogStats } from '@/api/LogsAPI'
import type { SystemLogDetail, SystemLogQuery, SystemLogRow, SystemLogStats } from '@/types/logs'
import { useTraceFeed, type TraceFeed } from './useTraceFeed'

export const LOGS_PAGE_SIZE = 50
export const LOGS_REFRESH_MS = 30_000

const getRowId = (row: SystemLogRow) => row.id
const getRowTime = (row: SystemLogRow) => row.createdAt

interface UseSystemLogFeedOptions {
  query: Omit<SystemLogQuery, 'page' | 'limit'>
  enabled: boolean
  watch: boolean
}

export function useSystemLogFeed({ query, enabled, watch }: UseSystemLogFeedOptions): TraceFeed<SystemLogRow> {
  return useTraceFeed<SystemLogRow>({
    queryKey: ['system-logs', 'list', query],
    fetchPage: async (offset, limit) => {
      const page = await getSystemLogs({ ...query, page: Math.floor(offset / limit) + 1, limit })
      return { items: page.data, total: page.meta.total }
    },
    getId: getRowId,
    getTime: getRowTime,
    enabled,
    pageSize: LOGS_PAGE_SIZE,
    probeInterval: watch ? LOGS_REFRESH_MS : false,
  })
}

export function useSystemLogStats(range: { startDate?: string; endDate?: string }, enabled: boolean) {
  return useQuery<SystemLogStats>({
    queryKey: ['system-logs', 'stats', range],
    queryFn: () => getSystemLogStats(range),
    enabled,
    retry: false,
  })
}

/** Registro completo (cuerpos, traza y datos técnicos) del que está abierto. */
export function useSystemLogDetail(id: string | null) {
  return useQuery<SystemLogDetail>({
    queryKey: ['system-logs', 'detail', id],
    queryFn: () => getSystemLogById(id ?? ''),
    enabled: id !== null,
    retry: false,
  })
}

/** Otros registros con el mismo identificador de seguimiento. */
export function useSameOperation(correlationId: string | null) {
  return useQuery<SystemLogRow[]>({
    queryKey: ['system-logs', 'same-operation', correlationId],
    queryFn: () => getLogsByCorrelationId(correlationId ?? ''),
    enabled: correlationId !== null && correlationId !== '',
    retry: false,
  })
}
