import { useCallback, useMemo, useSyncExternalStore } from 'react'
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'
import {
  deleteAllNotifications,
  getAvailableTopics,
  deleteNotification,
  getNotification,
  getNotificationSummary,
  listNotifications,
  markAllNotificationsAsRead,
  markNotificationsAsRead,
  restoreNotification,
} from '@/api/NotificationsAPI'
import {
  applyNotificationPatch,
  clearFresh,
  countKnownUnread,
  listKnownItems,
  mergePendingResponses,
  notificationKeys,
  restoreNotifications,
  setSummary,
  snapshotNotifications,
  type FreshEntry,
  type NotificationListFilters,
  type NotificationsSnapshot,
} from '@/helpers/notificationsCache'
import { isActionable } from '@/helpers/notifications'
import { serverNowIso, serverNowMs } from '@/helpers/serverClock'
import { useAuth } from '@/hooks/useAuth'
import { webSocketService } from '@/services/WebSocketService'
import { NOTIFICATION_TOPICS, type NotificationItem, type NotificationSummary, type NotificationTopic } from '@/types/notifications'

/** Sin conexión en vivo la lista se refresca sola cada tanto (respaldo moderado). */
export const BACKUP_REFRESH_MS = 60_000
const STALE_MS = 30_000

const subscribeToRealtimeStatus = (onChange: () => void) => webSocketService.onStatusChange(onChange)
const getRealtimeStatus = () => webSocketService.getStatus()

/** ¿Está el socket del usuario conectado? */
export function useIsLive(): boolean {
  return useSyncExternalStore(subscribeToRealtimeStatus, getRealtimeStatus) === 'connected'
}

/** Mientras no haya señal en vivo, se vuelve a pedir cada minuto; con señal, solo por eventos y al volver a la pestaña. */
function useBackupRefresh(): number | false {
  return useIsLive() ? false : BACKUP_REFRESH_MS
}

const EMPTY_ITEMS: NotificationItem[] = []
const EMPTY_FRESH: FreshEntry[] = []

/** Contadores reales del servidor: la insignia de la campana. */
export function useNotificationSummary() {
  const { data: user } = useAuth()
  const refetchInterval = useBackupRefresh()
  const query = useQuery<NotificationSummary>({
    queryKey: notificationKeys.summary(user?.id),
    queryFn: getNotificationSummary,
    enabled: !!user?.id,
    staleTime: STALE_MS,
    refetchInterval,
    refetchOnWindowFocus: true,
  })
  return {
    unread: query.data?.unread ?? 0,
    pendingResponses: query.data?.pendingResponses ?? 0,
    isLoading: query.isLoading,
    isError: query.isError,
  }
}

/**
 * Avisos que piden respuesta (vigentes) más los que se resolvieron o vencieron mientras la persona
 * los miraba. La caché la mantienen al día los eventos del socket y la cuenta regresiva.
 */
export function usePendingResponses() {
  const { data: user } = useAuth()
  const queryClient = useQueryClient()
  const refetchInterval = useBackupRefresh()
  const userId = user?.id
  const query = useQuery<NotificationItem[]>({
    queryKey: notificationKeys.pending(userId),
    queryFn: async () => {
      const page = await listNotifications({ needsResponse: true, limit: 20 })
      return mergePendingResponses(
        page.notifications,
        queryClient.getQueryData<NotificationItem[]>(notificationKeys.pending(userId)),
        serverNowMs(),
      )
    },
    enabled: !!userId,
    staleTime: STALE_MS,
    refetchInterval,
    refetchOnWindowFocus: true,
  })
  const items = query.data ?? EMPTY_ITEMS
  return { items, isLoading: query.isLoading, isError: query.isError, refetch: query.refetch }
}

export interface NotificationListResult {
  items: NotificationItem[]
  total: number
  isLoading: boolean
  isError: boolean
  isFetching: boolean
  error: Error | null
  hasMore: boolean
  isFetchingMore: boolean
  loadMore: () => void
  refetch: () => void
}

/** Lista por cursor ("Ver más"). `enabled` la apaga cuando la vista no la muestra. */
export function useNotificationList(filters: NotificationListFilters, enabled = true): NotificationListResult {
  const { data: user } = useAuth()
  const refetchInterval = useBackupRefresh()
  const query = useInfiniteQuery({
    queryKey: notificationKeys.list(user?.id, filters),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      listNotifications({
        unread: filters.filter === 'unread',
        topic: filters.topic ?? undefined,
        q: filters.q,
        cursor: pageParam,
        limit: filters.pageSize,
      }),
    getNextPageParam: (last) => (last.hasMore ? last.nextCursor : undefined),
    enabled: !!user?.id && enabled,
    staleTime: STALE_MS,
    refetchInterval,
    refetchOnWindowFocus: true,
  })

  const items = useMemo(() => {
    const seen = new Set<string>()
    const unique: NotificationItem[] = []
    for (const page of query.data?.pages ?? []) {
      for (const item of page.notifications) {
        if (seen.has(item.id)) continue
        seen.add(item.id)
        unique.push(item)
      }
    }
    return unique
  }, [query.data])

  const { fetchNextPage, refetch } = query
  return {
    items,
    total: query.data?.pages[0]?.total ?? 0,
    isLoading: query.isLoading,
    isError: query.isError,
    isFetching: query.isFetching,
    error: query.error,
    hasMore: query.hasNextPage,
    isFetchingMore: query.isFetchingNextPage,
    loadMore: useCallback(() => void fetchNextPage(), [fetchNextPage]),
    refetch: useCallback(() => void refetch(), [refetch]),
  }
}

/** Avisos que llegaron en vivo y la lista abierta todavía no muestra. */
export function useFreshNotifications(
  shownIds: ReadonlySet<string>,
  topic: NotificationListFilters['topic'],
): { count: number; ids: ReadonlySet<string>; showThem: () => void } {
  const { data: user } = useAuth()
  const queryClient = useQueryClient()
  const userId = user?.id
  const { data } = useQuery<FreshEntry[]>({
    queryKey: notificationKeys.fresh(userId),
    queryFn: () => EMPTY_FRESH,
    enabled: false,
    initialData: undefined,
  })
  const entries = data ?? EMPTY_FRESH
  const ids = useMemo(
    () => new Set(entries.filter((entry) => !shownIds.has(entry.id) && (topic === null || entry.topic === topic)).map((entry) => entry.id)),
    [entries, shownIds, topic],
  )
  const showThem = useCallback(() => {
    clearFresh(queryClient, userId)
    void queryClient.invalidateQueries({ queryKey: notificationKeys.lists(userId) })
  }, [queryClient, userId])
  return { count: ids.size, ids, showThem }
}

/** Temas que la persona puede recibir (para los filtros). Sin respuesta, se ofrecen todos. */
export function useAvailableTopics(): ReadonlyArray<NotificationTopic> {
  const { data: user } = useAuth()
  const { data } = useQuery({
    queryKey: [...notificationKeys.all(user?.id), 'topics'] as const,
    queryFn: getAvailableTopics,
    enabled: !!user?.id,
    staleTime: 5 * 60_000,
  })
  return data && data.length > 0 ? data : NOTIFICATION_TOPICS
}

/** El aviso completo (con "también lo recibieron"). */
export function useNotificationDetail(id: string | null) {
  const { data: user } = useAuth()
  return useQuery({
    queryKey: notificationKeys.detail(user?.id, id ?? ''),
    queryFn: () => getNotification(id ?? ''),
    enabled: !!user?.id && !!id,
    staleTime: STALE_MS,
    retry: false,
  })
}

interface OptimisticContext {
  snapshot: NotificationsSnapshot
}

async function beginOptimistic(queryClient: QueryClient, userId: string | undefined): Promise<OptimisticContext> {
  // El detalle no se cancela: una consulta de "también lo recibieron" en curso no cambia con un cambio optimista.
  await Promise.all([
    queryClient.cancelQueries({ queryKey: notificationKeys.lists(userId) }),
    queryClient.cancelQueries({ queryKey: notificationKeys.pending(userId) }),
    queryClient.cancelQueries({ queryKey: notificationKeys.summary(userId) }),
  ])
  return { snapshot: snapshotNotifications(queryClient, userId) }
}

export interface NotificationActions {
  markAsRead: (ids: string[]) => Promise<void>
  /** Devuelve cuántos avisos cambió el servidor. */
  markAllAsRead: () => Promise<number>
  remove: (id: string) => Promise<void>
  restore: (id: string) => Promise<void>
  /** Devuelve cuántos avisos se eliminaron (los que esperan respuesta no). */
  removeAll: () => Promise<number>
  isMarkingAll: boolean
  isRemovingAll: boolean
}

/**
 * Acciones sobre los avisos con cambio optimista: la lista y la insignia cambian al tocar y, si el
 * servidor falla, vuelven a como estaban.
 */
export function useNotificationActions(): NotificationActions {
  const { data: user } = useAuth()
  const queryClient = useQueryClient()
  const userId = user?.id

  const refreshSummary = useCallback(
    () => void queryClient.invalidateQueries({ queryKey: notificationKeys.summary(userId) }),
    [queryClient, userId],
  )

  const markRead = useMutation({
    mutationFn: (ids: string[]) => markNotificationsAsRead(ids),
    onMutate: async (ids) => {
      const context = await beginOptimistic(queryClient, userId)
      const unread = countKnownUnread(queryClient, userId, ids)
      applyNotificationPatch(queryClient, userId, ids, { read: true, readAt: serverNowIso() })
      if (unread > 0) setSummary(queryClient, userId, (s) => ({ ...s, unread: Math.max(0, s.unread - unread) }))
      return context
    },
    onError: (_error, _ids, context) => {
      if (context) restoreNotifications(queryClient, context.snapshot)
    },
    onSettled: refreshSummary,
  })

  const markAll = useMutation({
    mutationFn: markAllNotificationsAsRead,
    onMutate: async () => {
      const context = await beginOptimistic(queryClient, userId)
      const ids = listKnownItems(queryClient, userId)
        .filter((item) => !item.read)
        .map((item) => item.id)
      applyNotificationPatch(queryClient, userId, ids, { read: true, readAt: serverNowIso() })
      setSummary(queryClient, userId, (s) => ({ ...s, unread: 0 }))
      return context
    },
    onError: (_error, _vars, context) => {
      if (context) restoreNotifications(queryClient, context.snapshot)
    },
    onSettled: refreshSummary,
  })

  const removeOne = useMutation({
    mutationFn: (id: string) => deleteNotification(id),
    onMutate: async (id) => {
      const context = await beginOptimistic(queryClient, userId)
      const unread = countKnownUnread(queryClient, userId, [id])
      applyNotificationPatch(queryClient, userId, [id], { deleted: true })
      if (unread > 0) setSummary(queryClient, userId, (s) => ({ ...s, unread: Math.max(0, s.unread - unread) }))
      return context
    },
    onError: (_error, _id, context) => {
      if (context) restoreNotifications(queryClient, context.snapshot)
    },
    onSettled: refreshSummary,
  })

  const restoreOne = useMutation({
    mutationFn: (id: string) => restoreNotification(id),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: notificationKeys.lists(userId) })
      void queryClient.invalidateQueries({ queryKey: notificationKeys.pending(userId) })
      refreshSummary()
    },
  })

  const removeEvery = useMutation({
    mutationFn: deleteAllNotifications,
    onMutate: async () => {
      const context = await beginOptimistic(queryClient, userId)
      const now = serverNowMs()
      const ids = listKnownItems(queryClient, userId)
        .filter((item) => !isActionable(item, now))
        .map((item) => item.id)
      applyNotificationPatch(queryClient, userId, ids, { deleted: true })
      return context
    },
    onError: (_error, _vars, context) => {
      if (context) restoreNotifications(queryClient, context.snapshot)
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: notificationKeys.lists(userId) })
      refreshSummary()
    },
  })

  const { mutateAsync: markReadAsync } = markRead
  const { mutateAsync: markAllAsync } = markAll
  const { mutateAsync: removeAsync } = removeOne
  const { mutateAsync: restoreAsync } = restoreOne
  const { mutateAsync: removeAllAsync } = removeEvery

  return useMemo(
    () => ({
      markAsRead: async (ids: string[]) => {
        if (ids.length > 0) await markReadAsync(ids.slice(0, 100))
      },
      markAllAsRead: () => markAllAsync(),
      remove: (id: string) => removeAsync(id),
      restore: async (id: string) => {
        await restoreAsync(id)
      },
      removeAll: () => removeAllAsync(),
      isMarkingAll: markAll.isPending,
      isRemovingAll: removeEvery.isPending,
    }),
    [markReadAsync, markAllAsync, removeAsync, restoreAsync, removeAllAsync, markAll.isPending, removeEvery.isPending],
  )
}

/**
 * Resumen para quien solo necesita el contador o marcar un aviso como leído (inicio del residente,
 * solicitudes de llegada).
 */
export function useNotifications() {
  const summary = useNotificationSummary()
  const isConnected = useIsLive()
  const { markAsRead } = useNotificationActions()
  return {
    unreadCount: summary.unread,
    pendingResponseCount: summary.pendingResponses,
    isConnected,
    markAsRead: useCallback(
      (id: string) => {
        markAsRead([id]).catch(() => undefined)
      },
      [markAsRead],
    ),
  }
}
