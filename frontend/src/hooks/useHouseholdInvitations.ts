import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import { INVITATIONS_PAGE_SIZE, approveHouseholdInvitation, listHouseholdInvitations, rejectHouseholdInvitation } from '@/api/HouseholdInvitationAPI'
import { invalidateHousehold, invitationListKey, PENDING_INVITATIONS_COUNT_KEY } from '@/hooks/householdKeys'
import type { HouseholdInvitationStatus } from '@/types/household'
import type { AdminInvitation } from '@/types/householdInvitations'

interface InvitationListResult {
  invitations: AdminInvitation[]
  total: number
  isLoading: boolean
  isError: boolean
  hasMore: boolean
  isFetchingMore: boolean
  fetchMore: () => void
  refetch: () => void
}

/** Solicitudes del condominio con el estado elegido (`null`: todas), paginadas en el servidor ("Ver más"). */
export function useInvitationList(status: HouseholdInvitationStatus | null): InvitationListResult {
  const query = useInfiniteQuery({
    queryKey: invitationListKey(status),
    initialPageParam: 1,
    queryFn: ({ pageParam }) => listHouseholdInvitations({ status: status ?? undefined, page: pageParam, limit: INVITATIONS_PAGE_SIZE }),
    getNextPageParam: (lastPage, pages) => {
      const loaded = pages.reduce((count, page) => count + page.items.length, 0)
      return lastPage.items.length > 0 && loaded < lastPage.total ? lastPage.page + 1 : undefined
    },
    placeholderData: keepPreviousData,
  })

  const invitations = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data])

  return {
    invitations,
    total: query.data?.pages.at(-1)?.total ?? 0,
    isLoading: query.isPending,
    isError: query.isError,
    hasMore: query.hasNextPage,
    isFetchingMore: query.isFetchingNextPage,
    fetchMore: () => void query.fetchNextPage(),
    refetch: () => void query.refetch(),
  }
}

/** Cuántas solicitudes esperan decisión, para el contador de la pestaña. `undefined` mientras llega o si falla. */
export function usePendingInvitationCount(enabled: boolean): number | undefined {
  const query = useQuery({
    queryKey: PENDING_INVITATIONS_COUNT_KEY,
    queryFn: () => listHouseholdInvitations({ status: 'pending', page: 1, limit: 1 }),
    enabled,
    staleTime: 30_000,
  })
  return query.data?.total
}

/** Aprobar y rechazar; ambas refrescan las listas del hogar, los usuarios y el contador. */
export function useInvitationActions() {
  const queryClient = useQueryClient()
  const refresh = () => invalidateHousehold(queryClient)

  const approve = useMutation({
    mutationFn: (invitationId: string) => approveHouseholdInvitation(invitationId),
    onSettled: refresh,
  })
  const reject = useMutation({
    mutationFn: (input: { invitationId: string; reason?: string }) => rejectHouseholdInvitation(input),
    onSettled: refresh,
  })

  return { approve, reject }
}
