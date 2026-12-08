import api from '@/lib/axios'
import { toApiError } from '@/helpers/httpErrors'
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
