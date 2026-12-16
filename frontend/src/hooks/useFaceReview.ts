import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import {
  getFaceDuplicates,
  getFaceReviewMetrics,
  getFaceReviewProposal,
  listFaceReviewPassages,
  reviewFacePassage,
  searchFaceReviewPeople,
} from '@/api/FaceReviewAPI'
import { canFilterByReason, canSearchPeople, normalizePeopleSearch } from '@/helpers/faceReview'
import { ApiError } from '@/helpers/httpErrors'
import { FACE_REVIEW_PAGE_SIZE } from '@/types/faceReview'
import type {
  FaceReviewItem,
  FaceReviewListParams,
  FaceReviewPage,
  FaceReviewProposal,
  FaceReviewRange,
  FaceReviewSubmission,
} from '@/types/faceReview'

/** Raíz de la caché de la revisión (propia: no cuelga de `['biometrics']` ni de `['pedestrian-passages']`). */
export const FACE_REVIEW_KEY = ['face-review'] as const
export const FACE_REVIEW_PASSAGES_KEY = [...FACE_REVIEW_KEY, 'passages'] as const
export const FACE_REVIEW_METRICS_KEY = [...FACE_REVIEW_KEY, 'metrics'] as const
export const FACE_REVIEW_DUPLICATES_KEY = [...FACE_REVIEW_KEY, 'duplicates'] as const
export const FACE_REVIEW_PEOPLE_KEY = [...FACE_REVIEW_KEY, 'people'] as const
export const FACE_REVIEW_PROPOSAL_KEY = [...FACE_REVIEW_KEY, 'proposal'] as const
/** Cada lectura de la propuesta queda en la auditoría: una propuesta ya visible no se vuelve a pedir en 5 minutos. */
const FACE_REVIEW_PROPOSAL_STALE_MS = 5 * 60_000

/**
 * Cada lectura de la revisión deja un `READ` en la auditoría y los duplicados tienen tope de 6 por minuto: ni el foco de la
 * ventana ni un remonte inmediato deben repetir la consulta. Listado y métricas se consideran frescas 30 s; los duplicados
 * (coste cuadrático) 5 min.
 */
export const FACE_REVIEW_STALE_MS = 30_000
export const FACE_DUPLICATES_STALE_MS = 5 * 60_000

/** Lo que la vista puede ajustar de una consulta de la revisión. */
export interface FaceReviewQueryOptions {
  /** Default `true`. */
  enabled?: boolean
  /** Sobrescribe la frescura por defecto de esa consulta. */
  staleTime?: number
  /** Default `false`. */
  refetchOnWindowFocus?: boolean
}

/** Compatibilidad: el segundo argumento histórico era solo `enabled` (boolean). */
function resolveQueryOptions(options: boolean | FaceReviewQueryOptions, defaultStaleTime: number) {
  const resolved: FaceReviewQueryOptions = typeof options === 'boolean' ? { enabled: options } : options
  return {
    enabled: resolved.enabled ?? true,
    staleTime: resolved.staleTime ?? defaultStaleTime,
    refetchOnWindowFocus: resolved.refetchOnWindowFocus ?? false,
  }
}

/** Sin `undefined`: dos llamadas con los mismos filtros comparten caché aunque pasen claves vacías. */
function definedOnly<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined && entry !== '')) as Partial<T>
}

/** `reason` no cuenta sin `reviewed: true` (el cliente no lo manda): así comparten caché los listados que piden lo mismo. */
export const faceReviewPassagesKey = (params: FaceReviewListParams = {}) =>
  [
    ...FACE_REVIEW_PASSAGES_KEY,
    definedOnly({
      ...params,
      reason: canFilterByReason(params.reviewed) ? params.reason : undefined,
      page: params.page ?? 1,
      limit: params.limit ?? FACE_REVIEW_PAGE_SIZE,
    }),
  ] as const
/** `blind: false` es lo mismo que no pedirlo (todas las revisiones): comparten caché. */
export const faceReviewMetricsKey = (range: FaceReviewRange = {}) =>
  [...FACE_REVIEW_METRICS_KEY, definedOnly({ ...range, blind: range.blind === true ? true : undefined })] as const
export const faceReviewPeopleKey = (search: string, limit?: number, organizationId?: string) =>
  [...FACE_REVIEW_PEOPLE_KEY, definedOnly({ search, limit, organizationId })] as const
export const faceDuplicatesKey = (minSimilarity?: number, organizationId?: string) =>
  [...FACE_REVIEW_DUPLICATES_KEY, definedOnly({ minSimilarity, organizationId })] as const

/** Listado paginado en el servidor (`biometrics.review`). Conserva la página anterior mientras llega la nueva. */
export function useFaceReviewPassages(params: FaceReviewListParams = {}, options: boolean | FaceReviewQueryOptions = true) {
  return useQuery({
    queryKey: faceReviewPassagesKey(params),
    queryFn: ({ signal }) => listFaceReviewPassages(params, signal),
    ...resolveQueryOptions(options, FACE_REVIEW_STALE_MS),
    retry: false,
    placeholderData: keepPreviousData,
  })
}

/**
 * Propuesta de un paso cuya propuesta YA no está oculta (revisado, o ya visto), para leer el resultado por recorte
 * (`crops`) y la combinación usada. NUNCA se habilita para un paso con la propuesta oculta: esa primera lectura marca el
 * paso como visto y solo la hace `useRevealFaceProposal`, por una acción explícita del revisor.
 */
export function useFaceReviewProposalDetail(passageId: string, organizationId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: [...FACE_REVIEW_PROPOSAL_KEY, definedOnly({ passageId, organizationId })] as const,
    queryFn: ({ signal }) => getFaceReviewProposal(passageId, { organizationId }, signal),
    enabled,
    retry: false,
    staleTime: FACE_REVIEW_PROPOSAL_STALE_MS,
    refetchOnWindowFocus: false,
  })
}

/** Resultados de lo ya revisado y barrido de umbral (`blind: true`: solo revisiones a ciegas). */
export function useFaceReviewMetrics(range: FaceReviewRange = {}, options: boolean | FaceReviewQueryOptions = true) {
  return useQuery({
    queryKey: faceReviewMetricsKey(range),
    queryFn: ({ signal }) => getFaceReviewMetrics(range, signal),
    ...resolveQueryOptions(options, FACE_REVIEW_STALE_MS),
    retry: false,
  })
}

/** Cuentas distintas con un rostro frontal muy parecido. */
export function useFaceDuplicates(
  options: { minSimilarity?: number; organizationId?: string } = {},
  queryOptions: boolean | FaceReviewQueryOptions = true,
) {
  return useQuery({
    queryKey: faceDuplicatesKey(options.minSimilarity, options.organizationId),
    queryFn: ({ signal }) => getFaceDuplicates(options, signal),
    ...resolveQueryOptions(queryOptions, FACE_DUPLICATES_STALE_MS),
    retry: false,
  })
}

/**
 * Personas que se pueden confirmar, por nombre o casa. Solo consulta con 2 o más caracteres (tras recortar); con menos
 * queda deshabilitada y sin datos. Mientras se escribe conserva la lista anterior (sin parpadeo) siempre que el término
 * siga siendo buscable.
 */
export function useFaceReviewPeople(search: string, options: { limit?: number; organizationId?: string; enabled?: boolean } = {}) {
  const { limit, organizationId, enabled = true } = options
  const term = normalizePeopleSearch(search)
  const ready = enabled && canSearchPeople(search)
  return useQuery({
    queryKey: faceReviewPeopleKey(term, limit, organizationId),
    queryFn: ({ signal }) => searchFaceReviewPeople({ search: term, limit, organizationId }, signal),
    enabled: ready,
    retry: false,
    staleTime: 30_000,
    placeholderData: (previous) => (ready ? previous : undefined),
  })
}

interface CachedListParams {
  reviewed?: boolean
}

function listParamsOf(queryKey: readonly unknown[]): CachedListParams {
  const params = queryKey[2]
  return typeof params === 'object' && params !== null ? (params as CachedListParams) : {}
}

/**
 * Pone el elemento revisado en cada página ya cargada:
 *  - la reemplaza en su lugar (listado sin filtro o de revisados);
 *  - en el listado de pendientes la quita (y baja el total);
 *  - si un listado de revisados no la tenía, lo marca para volver a leer (no se puede insertar en la posición correcta);
 *  - si el paso estaba pendiente, baja `pendingCount` en todos los listados cargados (corregir uno ya revisado no lo toca).
 */
function applyReviewedItem(queryClient: QueryClient, item: FaceReviewItem) {
  const cached = queryClient.getQueriesData<FaceReviewPage>({ queryKey: FACE_REVIEW_PASSAGES_KEY })
  const wasPending = cached.some(([, page]) => page?.items.some((entry) => entry.passageId === item.passageId && entry.review === null))
  let staleReviewedList = false
  for (const [key, page] of cached) {
    if (!page) continue
    const { reviewed } = listParamsOf(key)
    const present = page.items.some((entry) => entry.passageId === item.passageId)
    let next = page
    if (reviewed === false) {
      if (present) next = { ...page, items: page.items.filter((entry) => entry.passageId !== item.passageId), total: Math.max(0, page.total - 1) }
    } else if (present) {
      next = { ...page, items: page.items.map((entry) => (entry.passageId === item.passageId ? item : entry)) }
    } else if (reviewed === true) {
      staleReviewedList = true
    }
    if (wasPending && next.pendingCount !== null) next = { ...next, pendingCount: Math.max(0, next.pendingCount - 1) }
    if (next !== page) queryClient.setQueryData<FaceReviewPage>(key, next)
  }
  if (staleReviewedList) {
    void queryClient.invalidateQueries({ queryKey: FACE_REVIEW_PASSAGES_KEY, predicate: (query) => listParamsOf(query.queryKey).reviewed === true })
  }
}

/** Muestra la propuesta (ya revelada por el servidor) en cada listado cargado donde ese paso seguía oculto. */
function applyRevealedProposal(queryClient: QueryClient, proposal: FaceReviewProposal) {
  for (const [key, page] of queryClient.getQueriesData<FaceReviewPage>({ queryKey: FACE_REVIEW_PASSAGES_KEY })) {
    if (!page?.items.some((entry) => entry.passageId === proposal.passageId && entry.identification.proposalHidden)) continue
    queryClient.setQueryData<FaceReviewPage>(key, {
      ...page,
      items: page.items.map((entry) =>
        entry.passageId === proposal.passageId && entry.identification.proposalHidden
          ? {
              ...entry,
              identification: {
                ...entry.identification,
                matched: proposal.matched,
                score: proposal.score,
                margin: proposal.margin,
                votes: proposal.votes,
                frames: proposal.frames,
                reason: proposal.reason,
                proposalHidden: false,
              },
            }
          : entry,
      ),
    })
  }
}

/**
 * Ver la propuesta del sistema para un paso ANTES de decidir (revisión a ciegas). Es una MUTACIÓN a propósito, no una
 * query: la primera lectura de un paso pendiente tiene un efecto en el servidor (lo marca "propuesta vista" y esa revisión
 * ya no cuenta como a ciegas), y una query se puede volver a pedir sola (al montar, al volver el foco o la red, al
 * invalidar la raíz `face-review`). Una mutación solo corre cuando se llama a `mutate`: nunca por montaje, foco ni
 * invalidación. Al terminar deja la propuesta visible (`proposalHidden: false`) en los listados cargados y la devuelve.
 * Un 404 (el paso ya no tiene identificación) vuelve a leer el listado.
 */
export function useRevealFaceProposal() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ passageId, organizationId }: { passageId: string; organizationId?: string }) => getFaceReviewProposal(passageId, { organizationId }),
    onSuccess: (proposal) => applyRevealedProposal(queryClient, proposal),
    onError: (error) => {
      if (error instanceof ApiError && error.status === 404) void queryClient.invalidateQueries({ queryKey: FACE_REVIEW_PASSAGES_KEY })
    },
  })
}

/**
 * Revisar un paso: actualiza el listado ya cargado con lo que devuelve el servidor (propuesta revelada, `proposalSeen`),
 * baja `pendingCount` si estaba pendiente y vuelve a leer las métricas (cada revisión las cambia). Un 404 (el paso ya no
 * tiene identificación) vuelve a leer el listado.
 */
export function useReviewFacePassage() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: FaceReviewSubmission) => reviewFacePassage(input),
    onSuccess: (item) => {
      applyReviewedItem(queryClient, item)
      void queryClient.invalidateQueries({ queryKey: FACE_REVIEW_METRICS_KEY })
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: FACE_REVIEW_PASSAGES_KEY }),
  })
}
