import { z } from 'zod'

/**
 * Registro del rostro del residente (`contracts/biometrics.json`, `docs/modulos/biometria.md`). Parseo tolerante:
 * una pose o un motivo que este cliente no conoce se descarta o cae en `unknown`, nunca se inventa un estado.
 */

export const BIOMETRIC_POSES = ['front', 'left', 'right', 'down', 'up'] as const
export type BiometricPose = (typeof BIOMETRIC_POSES)[number]

export const FACE_REJECTION_REASONS = ['no_face', 'multiple_faces', 'face_too_small', 'blurry', 'wrong_pose', 'low_quality', 'different_person'] as const
export type KnownFaceRejectionReason = (typeof FACE_REJECTION_REASONS)[number]
/** `unknown`: el servidor rechazó la foto con un motivo que este cliente no conoce. */
export type FaceRejectionReason = KnownFaceRejectionReason | 'unknown'

/** Valores del contrato (`constants`); sirven de respaldo si el servidor no manda el campo. */
export const DEFAULT_REQUIRED_POSES: readonly BiometricPose[] = ['front']
export const DEFAULT_MIN_POSES = 3
export const DEFAULT_MAX_ENROLLMENTS = 8

/** Límite del archivo que acepta el servidor (2 MB). */
export const FACE_UPLOAD_MAX_BYTES = 2 * 1024 * 1024

/** Topes de la foto que acepta el servidor de visión (`managerImageLimits`): más grande y el envío se rechaza con 400. */
export const FACE_SERVER_MAX_SIDE_PX = 4096
export const FACE_SERVER_MAX_PIXELS = 8_000_000

export function isBiometricPose(value: unknown): value is BiometricPose {
  return typeof value === 'string' && (BIOMETRIC_POSES as readonly string[]).includes(value)
}

export function toFaceRejectionReason(value: unknown): FaceRejectionReason {
  return typeof value === 'string' && (FACE_REJECTION_REASONS as readonly string[]).includes(value) ? (value as KnownFaceRejectionReason) : 'unknown'
}

export interface BiometricEnrollment {
  id: string
  pose: BiometricPose
  quality: number
  createdAt: string
}

export interface BiometricConsent {
  grantedAt: string
  textVersion: string
  /** `false`: aceptó una versión anterior del texto y debe aceptar de nuevo. */
  current: boolean
}

export interface BiometricState {
  enabled: boolean
  eligible: boolean
  /** `unknown`: el servidor dio un motivo que este cliente no conoce (no se puede avanzar igual). */
  ineligibleReason: 'underage' | 'unknown' | null
  adultDeclarationRequired: boolean
  consentTextVersion: string
  /** Texto EXACTO que la persona acepta (la pantalla lo muestra tal cual). `null` si el servidor no lo mandó: no se puede pedir el consentimiento. */
  consentText: string | null
  consent: BiometricConsent | null
  enrollments: BiometricEnrollment[]
  poses: BiometricPose[]
  requiredPoses: BiometricPose[]
  minPoses: number
  maxEnrollments: number
  enrolled: boolean
}

const enrollmentSchema = z.object({
  id: z.string().min(1),
  pose: z.string().refine(isBiometricPose),
  quality: z.number().finite().catch(0),
  createdAt: z.string().catch(''),
})

const consentSchema = z.object({
  grantedAt: z.string().catch(''),
  textVersion: z.string().min(1),
  current: z.boolean(),
})

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function knownPoses(value: unknown): BiometricPose[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<BiometricPose>()
  for (const entry of value) if (isBiometricPose(entry)) seen.add(entry)
  return [...seen]
}

function positiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback
}

/**
 * Estado de `GET /biometrics/me` (y de las mutaciones). `null` si la respuesta no es un estado reconocible
 * (no es un objeto, o trae un consentimiento ilegible): quien llama lo trata como un error, no como "sin consentimiento".
 * Las poses desconocidas se descartan; lo que falta cae en el valor más cerrado (`enabled`/`eligible`/`enrolled` en `false`).
 */
export function parseBiometricState(data: unknown): BiometricState | null {
  const record = asRecord(data)
  if (!record) return null

  let consent: BiometricConsent | null = null
  if (record.consent !== null && record.consent !== undefined) {
    const parsed = consentSchema.safeParse(record.consent)
    if (!parsed.success) return null
    consent = parsed.data
  }

  const enrollments = (Array.isArray(record.enrollments) ? record.enrollments : []).flatMap((entry) => {
    const parsed = enrollmentSchema.safeParse(entry)
    return parsed.success ? [{ ...parsed.data, pose: parsed.data.pose as BiometricPose }] : []
  })

  const poses = knownPoses(record.poses)
  const required = knownPoses(record.requiredPoses)
  const reason = record.ineligibleReason

  return {
    enabled: record.enabled === true,
    eligible: record.eligible === true,
    ineligibleReason: reason === 'underage' ? 'underage' : typeof reason === 'string' ? 'unknown' : null,
    adultDeclarationRequired: record.adultDeclarationRequired === true,
    consentTextVersion: typeof record.consentTextVersion === 'string' ? record.consentTextVersion : '',
    consentText: typeof record.consentText === 'string' && record.consentText.trim() !== '' ? record.consentText : null,
    consent,
    enrollments,
    poses: poses.length > 0 ? poses : [...BIOMETRIC_POSES],
    requiredPoses: Array.isArray(record.requiredPoses) ? required : [...DEFAULT_REQUIRED_POSES],
    minPoses: positiveInt(record.minPoses, DEFAULT_MIN_POSES),
    maxEnrollments: positiveInt(record.maxEnrollments, DEFAULT_MAX_ENROLLMENTS),
    enrolled: record.enrolled === true,
  }
}

export function parseBiometricEnrollment(data: unknown): BiometricEnrollment | null {
  const parsed = enrollmentSchema.safeParse(data)
  return parsed.success ? { ...parsed.data, pose: parsed.data.pose as BiometricPose } : null
}

// ---------------------------------------------------------------------------------------------
// Subida de una pose
// ---------------------------------------------------------------------------------------------

/** Por qué no se pudo registrar una pose (no es un rechazo de la foto: es el intento mismo el que falló). */
export type EnrollmentErrorCode =
  | 'consent_required'
  | 'limit'
  | 'conflict'
  /** Se subió otra pose sin tener la de frente (409 `FRONT_REQUIRED`). */
  | 'front_required'
  /** El servicio de rostro está saturado (429 `FACE_BUSY`): reintentable. */
  | 'busy'
  /** Esa persona ya tiene una foto en análisis (429 `FACE_IN_PROGRESS`): reintentable. */
  | 'in_progress'
  | 'unavailable'
  | 'underage'
  | 'rate_limited'
  | 'invalid'
  | 'network'

export type EnrollmentUploadResult =
  /** El servidor registró la pose. `state` es `null` solo si su respuesta no se pudo leer: hay que volver a pedir el estado. */
  | { kind: 'accepted'; enrollment: BiometricEnrollment | null; state: BiometricState | null }
  /** El análisis rechazó la foto (422): resultado esperado, se pide otra toma. */
  /** `yaw`/`pitch`: lo que midió el servidor (misma fórmula que `helpers/facePose.ts`); `null` si no los informó. */
  | { kind: 'rejected'; reason: FaceRejectionReason; detectedPose: BiometricPose | null; yaw: number | null; pitch: number | null }
  /** `retryAfterSeconds`: lo que el servidor sugiere esperar (429 de rostro); `null` si no lo informó. */
  | { kind: 'error'; code: EnrollmentErrorCode; status: number | null; retryAfterSeconds: number | null }

/** Códigos de error que vale la pena reintentar sin que la persona cambie nada. */
export function isRetryableEnrollmentError(code: EnrollmentErrorCode | null): code is 'busy' | 'in_progress' {
  return code === 'busy' || code === 'in_progress'
}

export function parseRetryAfterSeconds(body: unknown): number | null {
  const value = asRecord(body)?.retryAfterSeconds
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

export function parseAcceptedUpload(data: unknown): Extract<EnrollmentUploadResult, { kind: 'accepted' }> {
  const record = asRecord(data)
  return { kind: 'accepted', enrollment: parseBiometricEnrollment(record?.enrollment), state: parseBiometricState(record?.state) }
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function parseRejectedUpload(data: unknown): Extract<EnrollmentUploadResult, { kind: 'rejected' }> {
  const record = asRecord(data)
  return {
    kind: 'rejected',
    reason: toFaceRejectionReason(record?.reason),
    detectedPose: isBiometricPose(record?.detectedPose) ? record.detectedPose : null,
    yaw: finiteOrNull(record?.yaw),
    pitch: finiteOrNull(record?.pitch),
  }
}

// ---------------------------------------------------------------------------------------------
// Administración
// ---------------------------------------------------------------------------------------------

/** Condominio de la fila. Para el super-administrador (que ve todos) dice a cuál pertenece la persona. */
export interface BiometricUserOrganization {
  id: string
  name: string
}

/** Casa de la persona en ese condominio. */
export interface BiometricUserUnit {
  id: string
  identifier: string
}

/** Hogar (familia) de la persona en ese condominio. */
export interface BiometricUserFamily {
  id: string
  name: string
}

export interface BiometricUserRow {
  userId: string
  name: string
  /** `null` si el servidor no la mandó o llegó ilegible (backend anterior): no se puede identificar el condominio. */
  organization: BiometricUserOrganization | null
  /** `null`: sin familia, o su familia no tiene unidad (o el dato no vino bien formado). */
  unit: BiometricUserUnit | null
  /** `null`: sin familia (o el dato no vino bien formado). */
  family: BiometricUserFamily | null
  consentGrantedAt: string
  activePoses: number
  enrolled: boolean
}

export interface BiometricUserPage {
  items: BiometricUserRow[]
  total: number
  page: number
  limit: number
}

const organizationSchema = z.object({ id: z.string().min(1), name: z.string().catch('') })
const unitSchema = z.object({ id: z.string().min(1), identifier: z.string().catch('') })
const familySchema = z.object({ id: z.string().min(1), name: z.string().catch('') })

const userRowSchema = z.object({
  userId: z.string().min(1),
  name: z.string().catch(''),
  organization: organizationSchema.nullable().catch(null),
  unit: unitSchema.nullable().catch(null),
  family: familySchema.nullable().catch(null),
  consentGrantedAt: z.string().catch(''),
  activePoses: z.number().int().nonnegative().catch(0),
  enrolled: z.boolean().catch(false),
})

const nonNegative = z.number().int().nonnegative()

export function parseBiometricUserPage(data: unknown, fallback: { page: number; limit: number }): BiometricUserPage {
  const record = asRecord(data) ?? {}
  const items = (Array.isArray(record.items) ? record.items : []).flatMap((entry) => {
    const parsed = userRowSchema.safeParse(entry)
    return parsed.success ? [parsed.data] : []
  })
  const total = nonNegative.safeParse(record.total)
  const page = nonNegative.safeParse(record.page)
  const limit = nonNegative.safeParse(record.limit)
  return {
    items,
    total: total.success ? total.data : items.length,
    page: page.success && page.data > 0 ? page.data : fallback.page,
    limit: limit.success && limit.data > 0 ? limit.data : fallback.limit,
  }
}

export interface AdminRevokeResult {
  userId: string
  revoked: boolean
  purgedEnrollments: number
}

export function parseAdminRevokeResult(data: unknown, userId: string): AdminRevokeResult {
  const record = asRecord(data) ?? {}
  return {
    userId: typeof record.userId === 'string' ? record.userId : userId,
    revoked: record.revoked === true,
    purgedEnrollments: typeof record.purgedEnrollments === 'number' && record.purgedEnrollments >= 0 ? record.purgedEnrollments : 0,
  }
}

export interface RevokeBiometricForUserInput {
  userId: string
  /** Hasta 300 caracteres; queda en la auditoría. */
  reason?: string
  /** UUID del condominio. Obligatorio para el super-administrador; el servidor lo ignora para un administrador de condominio. */
  organizationId?: string
}

export interface ListBiometricUsersParams {
  page?: number
  limit?: number
  /** UUID: deja solo a esa persona (misma forma y paginación; lista vacía si no tiene consentimiento vigente en el alcance). */
  userId?: string
}

export interface GrantConsentPayload {
  textVersion: string
  /** El servidor exige `true` SIEMPRE, también si la cuenta registra edad >= 18. */
  adultDeclared: true
}
