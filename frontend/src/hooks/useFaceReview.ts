import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { getFaceDuplicates, getFaceReviewMetrics, listFaceReviewPassages, reviewFacePassage } from '@/api/FaceReviewAPI'
import { FACE_REVIEW_PAGE_SIZE } from '@/types/faceReview'
import type { FaceReviewItem, FaceReviewListParams, FaceReviewPage, FaceReviewRange, FaceReviewSubmission } from '@/types/faceReview'

/** Raíz de la caché de la revisión (propia: no cuelga de `['biometrics']` ni de `['pedestrian-passages']`). */
export const FACE_REVIEW_KEY = ['face-review'] as const
export const FACE_REVIEW_PASSAGES_KEY = [...FACE_REVIEW_KEY, 'passages'] as const
export const FACE_REVIEW_METRICS_KEY = [...FACE_REVIEW_KEY, 'metrics'] as const
export const FACE_REVIEW_DUPLICATES_KEY = [...FACE_REVIEW_KEY, 'duplicates'] as const

/** Sin `undefined`: dos llamadas con los mismos filtros comparten caché aunque pasen claves vacías. */
function definedOnly<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined && entry !== '')) as Partial<T>
}

export const faceReviewPassagesKey = (params: FaceReviewListParams = {}) =>
  [...FACE_REVIEW_PASSAGES_KEY, definedOnly({ ...params, page: params.page ?? 1, limit: params.limit ?? FACE_REVIEW_PAGE_SIZE })] as const
export const faceReviewMetricsKey = (range: FaceReviewRange = {}) => [...FACE_REVIEW_METRICS_KEY, definedOnly(range)] as const
export const faceDuplicatesKey = (minSimilarity?: number, organizationId?: string) =>
  [...FACE_REVIEW_DUPLICATES_KEY, definedOnly({ minSimilarity, organizationId })] as const

/** Listado paginado en el servidor (`biometrics.review`). Conserva la página anterior mientras llega la nueva. */
export function useFaceReviewPassages(params: FaceReviewListParams = {}, enabled = true) {
  return useQuery({
    queryKey: faceReviewPassagesKey(params),
    queryFn: ({ signal }) => listFaceReviewPassages(params, signal),
    enabled,
    retry: false,
    placeholderData: keepPreviousData,
  })
}

/** Resultados de lo ya revisado y barrido de umbral. */
export function useFaceReviewMetrics(range: FaceReviewRange = {}, enabled = true) {
  return useQuery({
    queryKey: faceReviewMetricsKey(range),
    queryFn: ({ signal }) => getFaceReviewMetrics(range, signal),
    enabled,
    retry: false,
  })
}

/** Cuentas distintas con un rostro frontal muy parecido. */
export function useFaceDuplicates(options: { minSimilarity?: number; organizationId?: string } = {}, enabled = true) {
  return useQuery({
    queryKey: faceDuplicatesKey(options.minSimilarity, options.organizationId),
    queryFn: ({ signal }) => getFaceDuplicates(options, signal),
    enabled,
    retry: false,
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
 *  - si un listado de revisados no la tenía, lo marca para volver a leer (no se puede insertar en la posición correcta).
 */
function applyReviewedItem(queryClient: QueryClient, item: FaceReviewItem) {
  let staleReviewedList = false
  for (const [key, page] of queryClient.getQueriesData<FaceReviewPage>({ queryKey: FACE_REVIEW_PASSAGES_KEY })) {
    if (!page) continue
    const { reviewed } = listParamsOf(key)
    const present = page.items.some((entry) => entry.passageId === item.passageId)
    if (reviewed === false) {
      if (present) {
        queryClient.setQueryData<FaceReviewPage>(key, {
          ...page,
          items: page.items.filter((entry) => entry.passageId !== item.passageId),
          total: Math.max(0, page.total - 1),
        })
      }
      continue
    }
    if (present) {
      queryClient.setQueryData<FaceReviewPage>(key, { ...page, items: page.items.map((entry) => (entry.passageId === item.passageId ? item : entry)) })
    } else if (reviewed === true) {
      staleReviewedList = true
    }
  }
  if (staleReviewedList) {
    void queryClient.invalidateQueries({ queryKey: FACE_REVIEW_PASSAGES_KEY, predicate: (query) => listParamsOf(query.queryKey).reviewed === true })
  }
}

/**
 * Revisar un paso: actualiza el listado ya cargado con lo que devuelve el servidor y vuelve a leer las métricas
 * (cada revisión las cambia). Un 404 (el paso ya no tiene identificación) vuelve a leer el listado.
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
