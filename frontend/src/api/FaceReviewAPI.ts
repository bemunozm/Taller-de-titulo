import api from '@/lib/axios'
import { canFilterByReason, canSearchPeople, normalizePeopleSearch } from '@/helpers/faceReview'
import { ApiError, toApiError } from '@/helpers/httpErrors'
import {
  FACE_DUPLICATES_MIN_SIMILARITY,
  FACE_REVIEW_PAGE_SIZE,
  FACE_REVIEW_PEOPLE_DEFAULT_LIMIT,
  FACE_REVIEW_PEOPLE_MAX_LIMIT,
  parseFaceDuplicates,
  parseFaceReviewItem,
  parseFaceReviewMetrics,
  parseFaceReviewPage,
  parseFaceReviewPeople,
  parseFaceReviewProposal,
} from '@/types/faceReview'
import type {
  FaceDuplicates,
  FaceReviewItem,
  FaceReviewListParams,
  FaceReviewMetrics,
  FaceReviewPage,
  FaceReviewPeople,
  FaceReviewProposal,
  FaceReviewRange,
  FaceReviewSubmission,
} from '@/types/faceReview'

/**
 * Revisión de la identificación facial en sombra (`/biometrics/review/*`, permiso `biometrics.review`, solo administración).
 * Ninguna respuesta trae vectores ni imágenes: el rostro y la foto del paso se piden con `faceReviewImagePaths`.
 * El super-administrador debe indicar `organizationId` (query; sin él el servidor responde 400); para un administrador
 * de condominio se ignora.
 *
 * Revisión a ciegas: el listado trae la propuesta del sistema oculta (`identification.proposalHidden`) en los pasos
 * pendientes; `getFaceReviewProposal` la revela y MARCA el paso como visto (efecto del servidor en la primera lectura),
 * así que solo se llama por una acción explícita del revisor.
 */

const UNEXPECTED = 'El servidor entregó una respuesta inesperada. Inténtalo de nuevo.'
const NO_PERMISSION = 'No tienes permiso para revisar estas identificaciones.'
const NO_ORGANIZATION = 'Falta indicar el condominio que quieres revisar.'

/** Solo lo que viene (sin `undefined` ni cadenas vacías): así la petición no manda parámetros vacíos. */
function compact(params: Record<string, string | number | boolean | undefined>): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {}
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '') continue
    out[key] = value
  }
  return out
}

/**
 * Pasos con identificación en sombra, del cruce más nuevo al más antiguo (`GET /biometrics/review/passages`).
 * `reason` solo viaja con `reviewed: true` (el servidor responde 400 si no): aquí se descarta, no se manda.
 */
export async function listFaceReviewPassages(params: FaceReviewListParams = {}, signal?: AbortSignal): Promise<FaceReviewPage> {
  const { page = 1, limit = FACE_REVIEW_PAGE_SIZE, reviewed, reason, cameraId, from, to, organizationId } = params
  try {
    const { data } = await api.get<unknown>('/biometrics/review/passages', {
      params: compact({ page, limit, reviewed, reason: canFilterByReason(reviewed) ? reason : undefined, cameraId, from, to, organizationId }),
      signal,
    })
    return parseFaceReviewPage(data, { page, limit })
  } catch (error) {
    throw toApiError(error, 'No pudimos cargar los pasos para revisar.', { 400: NO_ORGANIZATION, 403: NO_PERMISSION })
  }
}

/**
 * Revela la propuesta del sistema para un paso (`GET /biometrics/review/passages/:passageId/proposal`). La primera lectura
 * de un paso pendiente lo marca como "propuesta vista" (esa revisión ya no contará como a ciegas); repetirla devuelve lo
 * mismo. 404: el paso no tiene identificación.
 */
export async function getFaceReviewProposal(
  passageId: string,
  { organizationId }: { organizationId?: string } = {},
  signal?: AbortSignal,
): Promise<FaceReviewProposal> {
  try {
    const { data } = await api.get<unknown>(`/biometrics/review/passages/${encodeURIComponent(passageId)}/proposal`, {
      params: compact({ organizationId }),
      signal,
    })
    const proposal = parseFaceReviewProposal(data)
    if (!proposal) throw new ApiError(UNEXPECTED, null)
    return proposal
  } catch (error) {
    throw toApiError(error, 'No pudimos mostrar la propuesta del sistema.', {
      400: NO_ORGANIZATION,
      403: NO_PERMISSION,
      404: 'Este paso no tiene una identificación para revisar.',
    })
  }
}

/** Entero del límite del buscador, dentro de 1..20 (cualquier otra cosa cae en el valor por defecto). */
function clampPeopleLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return FACE_REVIEW_PEOPLE_DEFAULT_LIMIT
  return Math.min(FACE_REVIEW_PEOPLE_MAX_LIMIT, Math.max(1, Math.trunc(limit)))
}

/**
 * Personas que se pueden confirmar, por nombre o casa (`GET /biometrics/review/people`). Solo salen quienes tienen su
 * rostro registrado. Con menos de 2 caracteres (ya recortado) NO llama al servidor y devuelve una lista vacía; el término
 * se recorta y se limita a 80 caracteres.
 */
export async function searchFaceReviewPeople(
  { search, limit, organizationId }: { search: string; limit?: number; organizationId?: string },
  signal?: AbortSignal,
): Promise<FaceReviewPeople> {
  if (!canSearchPeople(search)) return { items: [] }
  try {
    const { data } = await api.get<unknown>('/biometrics/review/people', {
      params: compact({ search: normalizePeopleSearch(search), limit: clampPeopleLimit(limit), organizationId }),
      signal,
    })
    const people = parseFaceReviewPeople(data)
    if (!people) throw new ApiError(UNEXPECTED, null)
    return people
  } catch (error) {
    throw toApiError(error, 'No pudimos buscar personas.', { 400: NO_ORGANIZATION, 403: NO_PERMISSION })
  }
}

/**
 * Confirma (`confirmed` + `userId`), descarta (`unknown`) o marca como inutilizable (`unusable`) la identificación de un
 * paso. Idempotente y corregible. Devuelve el elemento ya actualizado y con la propuesta revelada. El cliente NO envía
 * `proposalSeen`: lo decide el servidor. 400: datos inválidos o falta el condominio; 404: el paso no tiene identificación.
 */
export async function reviewFacePassage({ passageId, outcome, userId, organizationId }: FaceReviewSubmission): Promise<FaceReviewItem> {
  try {
    // `userId` solo con `confirmed`: con los otros el servidor lo rechaza.
    const body = outcome === 'confirmed' ? { outcome, userId } : { outcome }
    const { data } = await api.put<unknown>(`/biometrics/review/passages/${encodeURIComponent(passageId)}`, body, {
      ...(organizationId ? { params: { organizationId } } : {}),
    })
    const item = parseFaceReviewItem(data)
    if (!item) throw new ApiError(UNEXPECTED, null)
    return item
  } catch (error) {
    throw toApiError(error, 'No pudimos guardar tu revisión. Inténtalo de nuevo.', {
      // El servidor explica el motivo (p. ej. la persona no tiene su rostro registrado): su mensaje tiene prioridad.
      400: 'No pudimos guardar la revisión: revisa la persona elegida o el condominio.',
      422: 'No pudimos guardar la revisión: la persona elegida no se puede confirmar.',
      403: NO_PERMISSION,
      404: 'Este paso no tiene una identificación para revisar.',
    })
  }
}

/**
 * Resultados de lo ya revisado y barrido de umbral (`GET /biometrics/review/metrics`). `blind: true` cuenta solo las
 * revisiones hechas a ciegas; `false` o sin valor, todas (no se manda).
 */
export async function getFaceReviewMetrics(range: FaceReviewRange = {}, signal?: AbortSignal): Promise<FaceReviewMetrics> {
  try {
    const { data } = await api.get<unknown>('/biometrics/review/metrics', {
      params: compact({ from: range.from, to: range.to, blind: range.blind === true ? true : undefined, organizationId: range.organizationId }),
      signal,
    })
    const metrics = parseFaceReviewMetrics(data)
    if (!metrics) throw new ApiError(UNEXPECTED, null)
    return metrics
  } catch (error) {
    throw toApiError(error, 'No pudimos cargar los resultados.', { 400: NO_ORGANIZATION, 403: NO_PERMISSION })
  }
}

/** Mensaje si la similitud mínima no es válida (0,45 a 1); `null` si lo es. El servidor rechaza lo menor a 0,45. */
export function validateMinSimilarity(value: number): string | null {
  if (!Number.isFinite(value) || value > 1) return 'La similitud mínima debe estar entre 0,45 y 1.'
  if (value < FACE_DUPLICATES_MIN_SIMILARITY) return 'La similitud mínima no puede ser menor a 0,45: con menos aparecerían pares que no se parecen.'
  return null
}

/** Pares de cuentas con un rostro frontal muy parecido (`GET /biometrics/review/duplicates`). `minSimilarity` 0..1. */
export async function getFaceDuplicates(
  { minSimilarity, organizationId }: { minSimilarity?: number; organizationId?: string } = {},
  signal?: AbortSignal,
): Promise<FaceDuplicates> {
  if (minSimilarity !== undefined) {
    const error = validateMinSimilarity(minSimilarity)
    if (error) throw new ApiError(error, 400)
  }
  try {
    const { data } = await api.get<unknown>('/biometrics/review/duplicates', {
      params: compact({ minSimilarity, organizationId }),
      signal,
    })
    const duplicates = parseFaceDuplicates(data)
    if (!duplicates) throw new ApiError(UNEXPECTED, null)
    return duplicates
  } catch (error) {
    throw toApiError(error, 'No pudimos buscar rostros parecidos.', { 400: NO_ORGANIZATION, 403: NO_PERMISSION })
  }
}
