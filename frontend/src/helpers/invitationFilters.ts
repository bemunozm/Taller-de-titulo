import { isInvitationStatus, type HouseholdInvitationStatus } from '@/types/household'

/** Parámetros de la URL de la gestión de familias que pertenecen a la sección "Solicitudes". */
export const INVITATION_PARAMS = {
  /** `requests` abre la sección de solicitudes; sin él se ve la lista de familias. */
  section: 'section',
  /** Filtro por estado (`pending` por defecto). */
  status: 'inv',
  /** Solicitud a destacar: el enlace de la notificación "Nueva solicitud para sumar a un familiar". */
  invitation: 'invitation',
} as const

export const REQUESTS_SECTION = 'requests'

export type InvitationStatusFilter = HouseholdInvitationStatus | 'all'

export const DEFAULT_INVITATION_STATUS: InvitationStatusFilter = 'pending'

export const INVITATION_FILTER_OPTIONS: ReadonlyArray<{ value: InvitationStatusFilter; label: string }> = [
  { value: 'pending', label: 'Pendientes' },
  { value: 'approved', label: 'Aprobadas' },
  { value: 'rejected', label: 'Rechazadas' },
  { value: 'cancelled', label: 'Canceladas' },
  { value: 'expired', label: 'Vencidas' },
  { value: 'all', label: 'Todas' },
]

export function readInvitationStatus(params: URLSearchParams): InvitationStatusFilter {
  const raw = params.get(INVITATION_PARAMS.status)
  if (raw === 'all') return 'all'
  return isInvitationStatus(raw) ? raw : DEFAULT_INVITATION_STATUS
}

/** El enlace de una notificación (`?invitation=<id>`) abre la sección de solicitudes aunque no traiga `section`. */
export function isRequestsSection(params: URLSearchParams): boolean {
  return params.get(INVITATION_PARAMS.section) === REQUESTS_SECTION || params.has(INVITATION_PARAMS.invitation)
}

/** Texto del estado vacío según el filtro. */
export const EMPTY_INVITATIONS_TITLE: Readonly<Record<InvitationStatusFilter, string>> = {
  pending: 'No hay solicitudes pendientes',
  approved: 'No hay solicitudes aprobadas',
  rejected: 'No hay solicitudes rechazadas',
  cancelled: 'No hay solicitudes canceladas',
  expired: 'No hay solicitudes vencidas',
  all: 'Aún no hay solicitudes',
}
