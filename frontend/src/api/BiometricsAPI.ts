import { isAxiosError, isCancel } from 'axios'
import api from '@/lib/axios'
import { ApiError, toApiError } from '@/helpers/httpErrors'
import {
  parseAcceptedUpload,
  parseAdminRevokeResult,
  parseBiometricState,
  parseBiometricUserPage,
  parseRejectedUpload,
  parseRetryAfterSeconds,
} from '@/types/biometrics'
import type {
  AdminRevokeResult,
  BiometricPose,
  BiometricState,
  BiometricUserPage,
  EnrollmentErrorCode,
  EnrollmentUploadResult,
  GrantConsentPayload,
  ListBiometricUsersParams,
  RevokeBiometricForUserInput,
} from '@/types/biometrics'

export const BIOMETRIC_USERS_PAGE_SIZE = 25

const UNEXPECTED = 'El servidor entregó una respuesta inesperada. Inténtalo de nuevo.'

function requireState(data: unknown): BiometricState {
  const state = parseBiometricState(data)
  if (!state) throw new ApiError(UNEXPECTED, null)
  return state
}

/** Estado del registro del rostro de quien tiene la sesión (`GET /biometrics/me`). */
export async function getBiometricState(signal?: AbortSignal): Promise<BiometricState> {
  try {
    const { data } = await api.get<unknown>('/biometrics/me', { signal })
    return requireState(data)
  } catch (error) {
    throw toApiError(error, 'No pudimos cargar el estado de tu registro.', {
      403: 'Tu cuenta no puede usar el reconocimiento en el acceso.',
    })
  }
}

/**
 * Otorga el consentimiento (la declaración de mayoría de edad va SIEMPRE). 400: la versión del texto ya no es
 * la vigente, o la declaración no es verdadera. 403: la cuenta declara ser menor. 503: el reconocimiento no está disponible.
 */
export async function grantBiometricConsent(payload: GrantConsentPayload): Promise<BiometricState> {
  try {
    const body: GrantConsentPayload = { textVersion: payload.textVersion, adultDeclared: payload.adultDeclared }
    const { data } = await api.post<unknown>('/biometrics/me/consent', body)
    return requireState(data)
  } catch (error) {
    throw toApiError(error, 'No pudimos guardar tu autorización. Inténtalo de nuevo.', {
      400: 'No pudimos registrar tu autorización. Recarga la pantalla e inténtalo de nuevo.',
      403: 'Tu cuenta no puede usar el reconocimiento en el acceso.',
      503: 'El reconocimiento en el acceso no está disponible por ahora.',
    })
  }
}

/** Revoca el consentimiento y borra todas las poses. Idempotente. */
export async function revokeBiometricConsent(): Promise<BiometricState> {
  try {
    const { data } = await api.delete<unknown>('/biometrics/me/consent')
    return requireState(data)
  } catch (error) {
    throw toApiError(error, 'No pudimos revocar tu autorización. Inténtalo de nuevo.')
  }
}

/** Borra una pose (vector y recorte). Devuelve el estado ya actualizado. */
export async function deleteBiometricEnrollment(enrollmentId: string): Promise<BiometricState> {
  try {
    const { data } = await api.delete<unknown>(`/biometrics/me/enrollments/${encodeURIComponent(enrollmentId)}`)
    return requireState(data)
  } catch (error) {
    throw toApiError(error, 'No pudimos borrar esa toma. Inténtalo de nuevo.', {
      404: 'Esa toma ya no existe.',
    })
  }
}

function errorCodeFor(status: number, body: unknown): EnrollmentErrorCode {
  const code = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).code : undefined
  switch (status) {
    case 400:
      return 'invalid'
    case 403:
      return 'underage'
    case 409:
      if (code === 'CONSENT_REQUIRED') return 'consent_required'
      if (code === 'ENROLLMENT_LIMIT') return 'limit'
      if (code === 'FRONT_REQUIRED') return 'front_required'
      return 'conflict'
    case 429:
      // Sin código reconocido es el límite de peticiones por usuario, no el servicio de rostro.
      if (code === 'FACE_BUSY') return 'busy'
      if (code === 'FACE_IN_PROGRESS') return 'in_progress'
      return 'rate_limited'
    default:
      // 503 FACE_UNAVAILABLE, 401 y cualquier otro: el intento no se pudo atender.
      return 'unavailable'
  }
}

/**
 * Sube una toma (`POST /biometrics/me/enrollments`, multipart: `file` y `pose`, más `clientYaw` y `clientPitch` opcionales: el último
 * ángulo suavizado que midió el teléfono, con 4 decimales, para calibrar la guía; no se envía nada más). Un rechazo del análisis (422) NO
 * lanza: es un resultado esperado (`kind: 'rejected'`). Los demás fallos salen como `kind: 'error'` con un código.
 * Si se cancela con `signal`, la cancelación sí se relanza (quien cancela no espera un resultado).
 */
export async function uploadFaceEnrollment(
  { file, pose, clientYaw, clientPitch }: { file: Blob; pose: BiometricPose; clientYaw?: number | null; clientPitch?: number | null },
  signal?: AbortSignal,
): Promise<EnrollmentUploadResult> {
  const form = new FormData()
  form.append('file', file, 'face.jpg')
  form.append('pose', pose)
  if (typeof clientYaw === 'number' && Number.isFinite(clientYaw) && typeof clientPitch === 'number' && Number.isFinite(clientPitch)) {
    form.append('clientYaw', clientYaw.toFixed(4))
    form.append('clientPitch', clientPitch.toFixed(4))
  }
  try {
    const { data } = await api.post<unknown>('/biometrics/me/enrollments', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
      signal,
    })
    return parseAcceptedUpload(data)
  } catch (error) {
    if (isCancel(error)) throw error
    if (isAxiosError(error) && error.response) {
      const { status, data } = error.response
      if (status === 422) return parseRejectedUpload(data)
      const code = errorCodeFor(status, data)
      return { kind: 'error', code, status, retryAfterSeconds: code === 'busy' || code === 'in_progress' ? parseRetryAfterSeconds(data) : null }
    }
    return { kind: 'error', code: 'network', status: null, retryAfterSeconds: null }
  }
}

// ---------------------------------------------------------------------------------------------
// Administración (`biometrics.manage`)
// ---------------------------------------------------------------------------------------------

/** Personas con consentimiento vigente en el condominio (sin imágenes ni vectores). */
export async function listBiometricUsers(params: ListBiometricUsersParams = {}): Promise<BiometricUserPage> {
  const { page = 1, limit = BIOMETRIC_USERS_PAGE_SIZE, userId } = params
  try {
    const { data } = await api.get<unknown>('/biometrics/users', { params: userId ? { page, limit, userId } : { page, limit } })
    return parseBiometricUserPage(data, { page, limit })
  } catch (error) {
    throw toApiError(error, 'No pudimos cargar la lista.', {
      403: 'No tienes permiso para ver los registros de rostro.',
    })
  }
}

/**
 * Revoca y borra a pedido de la persona; `reason` (hasta 300 caracteres) queda en la auditoría.
 * `organizationId` va por query (no en el cuerpo) y solo si viene: el super-administrador debe indicarlo
 * (sin él el servidor responde 400); para un administrador de condominio se ignora.
 */
export async function revokeBiometricConsentForUser({ userId, reason, organizationId }: RevokeBiometricForUserInput): Promise<AdminRevokeResult> {
  try {
    const trimmed = reason?.trim()
    const { data } = await api.delete<unknown>(`/biometrics/users/${encodeURIComponent(userId)}/consent`, {
      data: trimmed ? { reason: trimmed.slice(0, 300) } : {},
      ...(organizationId ? { params: { organizationId } } : {}),
    })
    return parseAdminRevokeResult(data, userId)
  } catch (error) {
    throw toApiError(error, 'No pudimos revocar el registro. Inténtalo de nuevo.', {
      400: 'Falta indicar el condominio del registro que quieres revocar.',
      404: 'Esa persona no tiene un registro de rostro en este condominio.',
      403: 'No tienes permiso para revocar registros de rostro.',
    })
  }
}
