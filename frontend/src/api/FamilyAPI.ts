import api from '@/lib/axios'
import { ApiError, RATE_LIMIT_MESSAGE, toApiError } from '@/helpers/httpErrors'
import type {
  AvailableUser,
  AvailableUsersParams,
  CreateFamilyPayload,
  Family,
  FamilyDetail,
  FamilyPage,
  ListFamiliesParams,
  UpdateFamilyPayload,
} from '@/types/index'
import { parseCancelInvitationResult, parseHousehold, parseInviteMemberResult } from '@/types/household'
import type { CancelInvitationResult, Household, InviteMemberPayload, InviteMemberResult } from '@/types/household'

export const INVITE_RATE_LIMIT_MESSAGE = 'Enviaste muchas solicitudes. Inténtalo de nuevo en una hora.'

/** Listado paginado en el servidor: búsqueda, estado y conteos (`GET /families`). */
export async function listFamilies(params: ListFamiliesParams = {}): Promise<FamilyPage> {
  try {
    const { data } = await api.get<FamilyPage>('/families', { params })
    return data
  } catch (error) {
    throw toApiError(error, 'No pudimos cargar las familias.')
  }
}

/** Detalle con miembros, unidades anteriores y desde cuándo vive en la actual. */
export async function getFamilyById(id: string): Promise<FamilyDetail> {
  try {
    const { data } = await api.get<FamilyDetail>(`/families/${id}`)
    return data
  } catch (error) {
    throw toApiError(error, 'No pudimos cargar la familia.')
  }
}

export async function createFamily(payload: CreateFamilyPayload): Promise<Family> {
  try {
    const { data } = await api.post<Family>('/families', payload)
    return data
  } catch (error) {
    throw toApiError(error, 'No pudimos crear la familia.')
  }
}

/**
 * Cuerpo de `PATCH /families/:id` solo con los campos de `UpdateFamilyDto`. Con `forbidNonWhitelisted`
 * cualquier otro (`organizationId`, `members`, `unit`...) responde 400, así que se copian uno a uno.
 * `null` es un valor: `unitId: null` quita la unidad y `description: null` borra la descripción;
 * solo `undefined` se omite.
 */
export function toUpdateFamilyBody(formData: UpdateFamilyPayload): UpdateFamilyPayload {
  const body: UpdateFamilyPayload = {}
  if (formData.name !== undefined) body.name = formData.name
  if (formData.description !== undefined) body.description = formData.description
  if (formData.unitId !== undefined) body.unitId = formData.unitId
  if (formData.active !== undefined) body.active = formData.active
  if (formData.digitalConciergeEnabled !== undefined) body.digitalConciergeEnabled = formData.digitalConciergeEnabled
  return body
}

/** Edita la familia, cambia su unidad, la activa o desactiva y enciende el conserje digital. */
export async function updateFamily({ id, formData }: { id: string; formData: UpdateFamilyPayload }): Promise<Family> {
  try {
    const { data } = await api.patch<Family>(`/families/${id}`, toUpdateFamilyBody(formData))
    return data
  } catch (error) {
    throw toApiError(error, 'No pudimos guardar la familia.')
  }
}

/** Borrado lógico: libera la unidad, deja a las personas sin familia y se puede restaurar. */
export async function deleteFamily(id: string): Promise<void> {
  try {
    await api.delete(`/families/${id}`)
  } catch (error) {
    throw toApiError(error, 'No pudimos eliminar la familia.')
  }
}

/** Vuelve a una familia eliminada, sin unidad y sin miembros. */
export async function restoreFamily(id: string): Promise<Family> {
  try {
    const { data } = await api.post<Family>(`/families/${id}/restore`)
    return data
  } catch (error) {
    throw toApiError(error, 'No pudimos restaurar la familia.')
  }
}

export async function addMemberToFamily({ familyId, userId }: { familyId: string; userId: string }): Promise<Family> {
  try {
    const { data } = await api.post<Family>(`/families/${familyId}/members`, { userId })
    return data
  } catch (error) {
    throw toApiError(error, 'No pudimos agregar a la persona.')
  }
}

/** Agrega a varias personas a la vez; el servidor valida a todas antes de agregar a alguien. */
export async function addMembersToFamily({ familyId, userIds }: { familyId: string; userIds: string[] }): Promise<Family> {
  try {
    const { data } = await api.post<Family>(`/families/${familyId}/members/bulk`, { userIds })
    return data
  } catch (error) {
    throw toApiError(error, 'No pudimos agregar a las personas.')
  }
}

export async function removeMemberFromFamily({ familyId, userId }: { familyId: string; userId: string }): Promise<Family> {
  try {
    const { data } = await api.delete<Family>(`/families/${familyId}/members/${userId}`)
    return data
  } catch (error) {
    throw toApiError(error, 'No pudimos quitar a la persona.')
  }
}

/** Personas del condominio sin familia, buscadas por nombre (con `users.update`, también por correo y RUT). */
export async function getAvailableUsers(params: AvailableUsersParams = {}): Promise<AvailableUser[]> {
  try {
    const { data } = await api.get<AvailableUser[]>('/families/available-users', { params })
    return data
  } catch (error) {
    throw toApiError(error, 'No pudimos buscar personas.')
  }
}

// ---------------------------------------------------------------------------------------------
// Mi hogar: lo que hace el residente sobre su propia familia
// ---------------------------------------------------------------------------------------------

/** El hogar de quien tiene la sesión. `null` si no tiene familia (el servidor responde 404). */
export async function getMyFamily(): Promise<Household | null> {
  try {
    const { data } = await api.get<unknown>('/families/mine')
    return parseHousehold(data)
  } catch (error) {
    const apiError = toApiError(error, 'No pudimos cargar tu hogar.')
    if (apiError.status === 404) return null
    throw apiError
  }
}

/**
 * El titular pide sumar a un familiar: queda una SOLICITUD pendiente que la administración aprueba. Todavía no
 * se crea ninguna cuenta ni sale ningún correo.
 * 400: datos inválidos, RUT con dígito verificador incorrecto u hogar lleno. 403: no es el titular.
 * 409 (`field` = rut o email): ya hay una solicitud pendiente o una persona de su propio hogar con ese dato.
 */
export async function inviteFamilyMember(payload: InviteMemberPayload): Promise<InviteMemberResult> {
  try {
    const { data } = await api.post<unknown>('/families/mine/invitations', payload)
    return parseInviteMemberResult(data)
  } catch (error) {
    const apiError = toApiError(
      error,
      'No pudimos enviar la solicitud. Inténtalo de nuevo.',
      {
        403: 'Solo el titular del hogar puede invitar a otras personas.',
        409: 'Ese RUT o ese correo ya están en tu hogar o en una solicitud pendiente.',
      },
      { keepRateLimitMessage: true },
    )
    // El límite es de 10 solicitudes por hora: si el servidor no dijo nada legible, no se promete "un momento".
    if (apiError.status === 429 && apiError.message === RATE_LIMIT_MESSAGE) {
      throw new ApiError(INVITE_RATE_LIMIT_MESSAGE, 429)
    }
    throw apiError
  }
}

/** El titular cancela una solicitud que sigue pendiente. */
export async function cancelHouseholdInvitation(invitationId: string): Promise<CancelInvitationResult> {
  try {
    const { data } = await api.delete<unknown>(`/families/mine/invitations/${invitationId}`)
    return parseCancelInvitationResult(data, invitationId)
  } catch (error) {
    throw toApiError(error, 'No pudimos cancelar la solicitud. Inténtalo de nuevo.', {
      403: 'Solo el titular del hogar puede cancelar solicitudes.',
      404: 'Esa solicitud ya no existe.',
      409: 'Esa solicitud ya no está pendiente, así que no se puede cancelar.',
    })
  }
}

/**
 * Reenvía el correo de activación a un familiar cuya solicitud ya se aprobó y que aún no creó su contraseña.
 * El 429 trae un mensaje del servidor que dice qué tope se alcanzó (60 s entre envíos, 3 en 24 h, 5 en total):
 * se muestra tal cual.
 */
export async function resendFamilyMemberActivation(userId: string): Promise<void> {
  try {
    await api.post(`/families/mine/members/${userId}/resend-activation`)
  } catch (error) {
    throw toApiError(
      error,
      'No pudimos reenviar el correo.',
      {
        403: 'Solo el titular del hogar puede reenviar invitaciones.',
        404: 'No encontramos a esa persona en tu hogar.',
        409: 'Esa cuenta ya está activa o fue deshabilitada.',
        503: 'No pudimos enviar el correo. Inténtalo de nuevo en unos minutos.',
      },
      { keepRateLimitMessage: true },
    )
  }
}

/** Administración: define quién es el titular del hogar (`null` lo deja sin titular). Exige `families.update`. */
export async function setFamilyHead({ familyId, userId }: { familyId: string; userId: string | null }): Promise<void> {
  try {
    await api.patch(`/families/${familyId}/head`, { userId })
  } catch (error) {
    throw toApiError(error, 'No pudimos cambiar el titular del hogar.', {
      403: 'No tienes permiso para cambiar el titular del hogar.',
    })
  }
}
