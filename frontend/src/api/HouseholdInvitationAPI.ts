import api from '@/lib/axios'
import { toApiError } from '@/helpers/httpErrors'
import {
  parseAdminInvitation,
  parseAdminInvitationPage,
  parseApproveInvitationResult,
} from '@/types/householdInvitations'
import type {
  AdminInvitation,
  AdminInvitationPage,
  ApproveInvitationResult,
  ListInvitationsParams,
} from '@/types/householdInvitations'

export const INVITATIONS_PAGE_SIZE = 25

/** Solicitudes de invitación del condominio (`users.create`). Con estado `pending` salen las más antiguas primero. */
export async function listHouseholdInvitations(params: ListInvitationsParams = {}): Promise<AdminInvitationPage> {
  const { page = 1, limit = INVITATIONS_PAGE_SIZE, status, familyId } = params
  try {
    const { data } = await api.get<unknown>('/families/invitations', {
      params: { page, limit, ...(status ? { status } : {}), ...(familyId ? { familyId } : {}) },
    })
    return parseAdminInvitationPage(data, { page, limit })
  } catch (error) {
    throw toApiError(error, 'No pudimos cargar las solicitudes.', {
      403: 'No tienes permiso para revisar solicitudes.',
    })
  }
}

/**
 * Aprueba una solicitud: crea la cuenta y envía el correo de activación.
 * 400: el hogar se llenó entre tanto. 403: la política de roles no deja asignar el rol Residente.
 * 409: la solicitud ya no está pendiente, o el RUT, correo o teléfono ya existen (`field` dice cuál).
 */
export async function approveHouseholdInvitation(invitationId: string): Promise<ApproveInvitationResult> {
  try {
    const { data } = await api.post<unknown>(`/families/invitations/${invitationId}/approve`)
    return parseApproveInvitationResult(data)
  } catch (error) {
    throw toApiError(error, 'No pudimos aprobar la solicitud. Inténtalo de nuevo.', {
      400: 'El hogar ya no tiene espacio para otra persona.',
      403: 'No puedes crear cuentas con el rol de Residente desde tu cuenta.',
      404: 'Esa solicitud ya no existe.',
      409: 'Esa solicitud ya no está pendiente.',
    })
  }
}

/** Rechaza una solicitud pendiente; el motivo (opcional, hasta 300 caracteres) lo ve el titular. */
export async function rejectHouseholdInvitation({
  invitationId,
  reason,
}: {
  invitationId: string
  reason?: string
}): Promise<AdminInvitation | null> {
  try {
    const trimmed = reason?.trim()
    const { data } = await api.post<unknown>(`/families/invitations/${invitationId}/reject`, trimmed ? { reason: trimmed } : {})
    return parseAdminInvitation(data)
  } catch (error) {
    throw toApiError(error, 'No pudimos rechazar la solicitud. Inténtalo de nuevo.', {
      404: 'Esa solicitud ya no existe.',
      409: 'Esa solicitud ya no está pendiente.',
    })
  }
}
