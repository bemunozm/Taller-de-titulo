import { ApiError } from '@/helpers/httpErrors'
import type { HouseholdInvitation, HouseholdInvitationStatus } from '@/types/household'

/**
 * Ocupación del hogar en el detalle de una solicitud. El servidor cuenta `currentMembers` = miembros vigentes +
 * solicitudes pendientes; aquí siempre se dicen las personas reales (sin las pendientes) y las pendientes aparte.
 */
export function describeOccupancy(
  household: { currentMembers: number; maxMembers: number; pendingInvitations: number },
  status: HouseholdInvitationStatus,
): string {
  const pending = Math.max(household.pendingInvitations, 0)
  const people = Math.max(household.currentMembers - pending, 0)
  const base = `${people} de ${household.maxMembers} personas`
  if (status === 'pending') {
    return pending <= 1 ? `${base}, más esta solicitud` : `${base}, más ${pending} solicitudes pendientes (incluida esta)`
  }
  if (pending === 0) return base
  return `${base}, más ${pending === 1 ? '1 solicitud pendiente' : `${pending} solicitudes pendientes`}`
}

/** Cuántas solicitudes ya resueltas se muestran sin pedirlo; el resto queda tras "Ver anteriores". */
export const RECENT_RESOLVED_VISIBLE = 3

export const INVITATION_STATUS_LABEL: Readonly<Record<HouseholdInvitationStatus, string>> = {
  pending: 'Pendiente',
  approved: 'Aprobada',
  rejected: 'Rechazada',
  cancelled: 'Cancelada',
  expired: 'Vencida',
}

export type InvitationTone = 'warning' | 'success' | 'danger' | 'muted'

export interface InvitationStatusText {
  /** Etiqueta corta, para el distintivo. */
  label: string
  /** La frase completa que lee quien pidió la invitación. */
  detail: string
  tone: InvitationTone
}

/** Cómo le cuenta la interfaz al titular en qué quedó cada solicitud suya. */
export function describeOwnInvitation(invitation: Pick<HouseholdInvitation, 'status' | 'rejectionReason'>): InvitationStatusText {
  switch (invitation.status) {
    case 'pending':
      return { label: 'Pendiente', detail: 'Esperando aprobación de la administración', tone: 'warning' }
    case 'approved':
      return { label: 'Aprobada', detail: 'Aprobada: le enviamos un correo para activar su cuenta', tone: 'success' }
    case 'rejected': {
      const reason = invitation.rejectionReason?.trim()
      return { label: 'Rechazada', detail: reason ? `Rechazada: ${reason}` : 'Rechazada por la administración', tone: 'danger' }
    }
    case 'cancelled':
      return { label: 'Cancelada', detail: 'Cancelada por ti', tone: 'muted' }
    case 'expired':
      return { label: 'Vencida', detail: 'Venció sin respuesta. Puedes enviar una solicitud nueva', tone: 'muted' }
  }
}

function timeOf(iso: string): number {
  const time = Date.parse(iso)
  return Number.isNaN(time) ? 0 : time
}

/** Las pendientes (las más antiguas primero: son las que esperan hace más) y, aparte, las ya resueltas (las más recientes primero). */
export function splitOwnInvitations(invitations: ReadonlyArray<HouseholdInvitation>): {
  pending: HouseholdInvitation[]
  resolved: HouseholdInvitation[]
} {
  const pending = invitations.filter((invitation) => invitation.status === 'pending').sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt))
  const resolved = invitations
    .filter((invitation) => invitation.status !== 'pending')
    .sort((a, b) => timeOf(b.decidedAt ?? b.createdAt) - timeOf(a.decidedAt ?? a.createdAt))
  return { pending, resolved }
}

/** "9 dic 2026" en hora de Chile; `null` si la fecha no se puede leer. */
export function formatInvitationDate(iso: string | null | undefined): string | null {
  if (!iso) return null
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'America/Santiago' })
    .format(date)
    .replace(/\./g, '')
}

const FIELD_NAME: Readonly<Record<string, string>> = { rut: 'RUT', email: 'correo', phone: 'teléfono' }

/**
 * Por qué no se pudo aprobar, en palabras de quien administra. El 409 trae el campo real (`rut`, `email` o
 * `phone`) porque la administración sí puede saber que ya existe; el 400 es el hogar que se llenó; el 403, la
 * política de roles. El resto usa el mensaje del servidor.
 */
export function describeApproveError(error: unknown): string {
  if (!(error instanceof ApiError)) return 'No pudimos aprobar la solicitud. Inténtalo de nuevo.'
  if (error.status === 409 && error.field !== null && error.field in FIELD_NAME) {
    return `Ya existe una cuenta con ese ${FIELD_NAME[error.field]}. La solicitud sigue pendiente: puedes rechazarla, sin indicar en el motivo que la persona ya tiene cuenta.`
  }
  // 409 sin campo: la solicitud cambió (p. ej. quien la pidió ya no es titular de ese hogar). Se dice lo que el
  // servidor explica y se recuerda que, si sigue en la lista, se puede rechazar.
  if (error.status === 409) {
    return `${error.message || 'La solicitud cambió y ya no se puede aprobar.'} Si sigue en la lista, puedes rechazarla.`
  }
  if (error.status === 400) return error.message || 'El hogar ya no tiene espacio para otra persona.'
  if (error.status === 403) return error.message || 'No puedes crear cuentas con el rol de Residente desde tu cuenta.'
  return error.message || 'No pudimos aprobar la solicitud. Inténtalo de nuevo.'
}

/** ¿Hay que volver a leer la lista tras este error? La solicitud cambió por otro lado o ya no existe. */
export function invitationErrorMeansStale(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || (error.status === 409 && error.field === null))
}
