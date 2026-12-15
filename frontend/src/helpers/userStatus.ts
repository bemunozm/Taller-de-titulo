import { RETENTION_DAYS } from '@/helpers/privacyPolicy'
import { DELETED_USER_NAME, getAnonymizationDate } from '@/helpers/userDisplay'
import type { UserListItem, UserStatus } from '@/types/userAdmin'

type StatusSource = Pick<UserListItem, 'status' | 'emailVerified' | 'deletedAt' | 'anonymizedAt'>

/**
 * Estado de la cuenta. Manda el `status` del servidor; si no llegó (un resumen
 * mínimo) se deduce de `anonymizedAt`, `deletedAt` y `emailVerified`, que es el
 * orden en que el servidor los decide.
 */
export function resolveUserStatus(user: Partial<StatusSource>): UserStatus {
  if (user.status) return user.status
  if (user.anonymizedAt) return 'anonymized'
  if (user.deletedAt) return 'disabled'
  return user.emailVerified === false ? 'pending' : 'active'
}

export const USER_STATUS_LABEL: Record<UserStatus, string> = {
  active: 'Activa',
  pending: 'Por activar',
  disabled: 'Deshabilitada',
  anonymized: 'Anonimizada',
}

/** "6 de enero"; con el año solo si no es el actual ("6 de enero de 2027"). */
export function formatDayMonth(date: Date, now: Date = new Date()): string {
  const withYear = date.getFullYear() !== now.getFullYear()
  return date.toLocaleDateString('es-CL', { day: 'numeric', month: 'long', ...(withYear ? { year: 'numeric' } : {}) })
}

/** "14 de marzo de 2024": siempre con año. */
export function formatFullDate(date: Date): string {
  return date.toLocaleDateString('es-CL', { day: 'numeric', month: 'long', year: 'numeric' })
}

function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/** Cuándo se anonimiza una cuenta deshabilitada (la baja más los días de retención), o `null` sin fecha de baja. */
export function getUserAnonymizationDate(user: Pick<UserListItem, 'deletedAt'>): Date | null {
  const disabledAt = parseDate(user.deletedAt)
  return disabledAt ? getAnonymizationDate(disabledAt) : null
}

export type AccountStateTone = 'success' | 'warning' | 'danger' | 'muted'

export interface AccountState {
  status: UserStatus
  tone: AccountStateTone
  title: string
  description: string
}

/** La frase del panel: qué le pasa a la cuenta, con las fechas reales. */
export function describeAccountState(user: StatusSource & Pick<UserListItem, 'activatedAt' | 'activationEmailSentAt'>, now: Date = new Date()): AccountState {
  const status = resolveUserStatus(user)

  if (status === 'anonymized') {
    const at = parseDate(user.anonymizedAt)
    return {
      status,
      tone: 'muted',
      title: 'Cuenta anonimizada',
      description: `${at ? `Sus datos se borraron el ${formatDayMonth(at, now)}.` : 'Sus datos se borraron.'} Sus visitas quedan a nombre de "${DELETED_USER_NAME}".`,
    }
  }

  if (status === 'disabled') {
    const erasedAt = getUserAnonymizationDate(user)
    return {
      status,
      tone: 'danger',
      title: 'Deshabilitada: no puede entrar',
      description: erasedAt
        ? `Si no la habilitas, el ${formatDayMonth(erasedAt, now)} sus datos se borran para siempre y sus vehículos se eliminan.`
        : 'Si no la habilitas, sus datos se borran para siempre y sus vehículos se eliminan.',
    }
  }

  if (status === 'pending') {
    const sentAt = parseDate(user.activationEmailSentAt)
    return {
      status,
      tone: 'warning',
      title: 'Aún no activa su cuenta',
      description: sentAt
        ? `Le enviamos un correo el ${formatDayMonth(sentAt, now)} para que cree su contraseña. Hasta entonces no puede entrar.`
        : 'Todavía no le sale el correo para crear su contraseña. Reenvíalo para que pueda entrar.',
    }
  }

  const activatedAt = parseDate(user.activatedAt)
  return {
    status,
    tone: 'success',
    title: 'Cuenta activa',
    description: activatedAt ? `Activó su cuenta el ${formatFullDate(activatedAt)}.` : 'Ya puede entrar con su contraseña.',
  }
}

/** Frase corta del diálogo de deshabilitar: la fecha exacta en que se anonimiza. */
export function describeDisableWarning(now: Date = new Date()): string {
  const erasedAt = getAnonymizationDate(now)
  return (
    `No podrá entrar. Si no la habilitas antes, en ${RETENTION_DAYS.disabledUsers} días (el ${formatDayMonth(erasedAt, now)}) la cuenta se anonimiza de forma irreversible: ` +
    'se borran su nombre, correo, RUT, teléfono y foto, y ya no se podrá volver a habilitar. ' +
    `Sus vehículos se borran y sus visitas quedan a nombre de "${DELETED_USER_NAME}".`
  )
}
