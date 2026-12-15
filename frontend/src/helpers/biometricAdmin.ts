import { householdUnitLabel } from '@/types/household'
import { BIOMETRIC_POSES, type BiometricUserRow } from '@/types/biometrics'

/** Permiso que abre la lista "Registro de rostro" de Usuarios y deja revocar a pedido de la persona. */
export const BIOMETRICS_MANAGE_PERMISSION = 'biometrics.manage'

/** Parámetros de la URL de Usuarios: `?view=face`, `?page=` y `?person=` (la persona abierta). */
export const USERS_VIEW_PARAM = 'view'
export const FACE_VIEW_VALUE = 'face'
export const FACE_PAGE_PARAM = 'page'
export const FACE_PERSON_PARAM = 'person'

/** Largo máximo del motivo de una revocación (`DELETE /biometrics/users/:id/consent`, contrato). */
export const REVOKE_REASON_MAX_LENGTH = 300

export type UsersViewMode = 'accounts' | 'face'

/** La vista de rostro solo existe con el permiso: sin él, un enlace directo cae en "Cuentas". */
export function readUsersView(params: URLSearchParams, canManageFace: boolean): UsersViewMode {
  return canManageFace && params.get(USERS_VIEW_PARAM) === FACE_VIEW_VALUE ? 'face' : 'accounts'
}

/** Página de la lista (1 si falta o no es un entero positivo). */
export function readFacePage(params: URLSearchParams): number {
  const parsed = Number(params.get(FACE_PAGE_PARAM))
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1
}

/** Total de posiciones que se pueden tomar ("3 de 5"). */
export const FACE_POSE_COUNT = BIOMETRIC_POSES.length

const SHORT_DATE = new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'America/Santiago' })

/** "10 dic 2026" (hora de Chile), o "Sin fecha" si no se puede leer. */
export function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return 'Sin fecha'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return 'Sin fecha'
  return SHORT_DATE.format(date).replace(/\./g, '')
}

/** "3 de 5" */
export function describeTakes(activePoses: number): string {
  return `${activePoses} de ${FACE_POSE_COUNT}`
}

const DAY_MONTH = new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'short', timeZone: 'America/Santiago' })

/** "8 dic" (hora de Chile), sin año: para filas angostas. "Sin fecha" si no se puede leer. */
export function formatDayMonth(iso: string | null | undefined): string {
  if (!iso) return 'Sin fecha'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return 'Sin fecha'
  return DAY_MONTH.format(date).replace(/\./g, '')
}

/** "3/5": las tomas activas sobre el total, corto para la segunda línea de una fila. */
export function describeTakesShort(activePoses: number): string {
  return `${activePoses}/${FACE_POSE_COUNT}`
}

/** Lo que pasa al revocar: "Se borran sus 3 tomas y su autorización queda revocada." */
export function describeRevokeEffect(activePoses: number): string {
  if (activePoses <= 0) return 'Su autorización queda revocada.'
  if (activePoses === 1) return 'Se borra su toma y su autorización queda revocada.'
  return `Se borran sus ${activePoses} tomas y su autorización queda revocada.`
}

/** Confirmación tras revocar: "Revocaste el registro de Ana. Se borraron sus 3 tomas y su autorización quedó revocada." */
export function describeRevokedNotice(name: string, purgedEnrollments: number): string {
  const effect =
    purgedEnrollments <= 0
      ? 'Su autorización quedó revocada.'
      : purgedEnrollments === 1
        ? 'Se borró su toma y su autorización quedó revocada.'
        : `Se borraron sus ${purgedEnrollments} tomas y su autorización quedó revocada.`
  return `Revocaste el registro de ${name}. ${effect}`
}

/** Ayuda bajo el campo del motivo de una revocación. */
export const REVOKE_REASON_HELP = 'No escribas datos de salud ni otros datos sensibles.'

/** Lo que dice la fila de una persona que no está en ninguna casa o familia. */
export const NO_HOUSEHOLD_TEXT = 'Sin hogar asignado'

/**
 * "Casa 22 · Familia Díaz Soto". Si solo hay una de las dos, esa; si no hay ninguna, "Sin hogar asignado".
 * El nombre de la familia se muestra tal como está guardado (ya suele empezar con "Familia").
 */
export function describeHousehold(row: Pick<BiometricUserRow, 'unit' | 'family'>): string {
  const unit = householdUnitLabel(row.unit?.identifier ?? null)
  const family = row.family?.name.trim() ?? ''
  const parts = [unit, family].filter((part): part is string => part !== null && part !== '')
  return parts.length > 0 ? parts.join(' · ') : NO_HOUSEHOLD_TEXT
}

/** Nombre del condominio de la fila, o `null` si el servidor no lo informó (backend anterior). */
export function organizationNameOf(row: Pick<BiometricUserRow, 'organization'>): string | null {
  const name = row.organization?.name.trim() ?? ''
  return name === '' ? null : name
}

/**
 * Cuándo la lista nombra el condominio: el super administrador siempre, y quien administra uno solo
 * únicamente si la página trae personas de más de un condominio (no aporta nada si todos son el mismo).
 */
export function showsOrganization(rows: readonly Pick<BiometricUserRow, 'organization'>[], isSuperAdmin: boolean): boolean {
  if (isSuperAdmin) return true
  const ids = new Set<string>()
  for (const row of rows) if (row.organization) ids.add(row.organization.id)
  return ids.size > 1
}

/** Una misma cuenta puede aparecer en dos condominios: la fila se identifica por persona y condominio. */
export function rowKey(row: Pick<BiometricUserRow, 'userId' | 'organization'>): string {
  return row.organization ? `${row.userId}.${row.organization.id}` : row.userId
}


/** Pregunta de la confirmación: nombra el condominio cuando la lista lo muestra. */
export function describeRevokeQuestion(name: string, organization: string | null): string {
  return organization === null ? `¿Revocar el registro de ${name}?` : `¿Revocar el registro de ${name} en ${organization}?`
}
