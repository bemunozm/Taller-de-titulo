import api from '@/lib/axios'
import { isAxiosError } from 'axios'
import { ApiError, toApiError } from '@/helpers/httpErrors'
import type { CreateUserByAdminPayload, UserSummary, UserUpdateData } from '@/types/index'
import type {
  CreateUserResult,
  ErasureResult,
  FamilyOption,
  ListUsersParams,
  ResendActivationResult,
  UserListItem,
  UserPage,
} from '@/types/userAdmin'

const FORBIDDEN_MESSAGE = 'No tienes permiso para realizar esta acción'

/** 403 al escribir sobre otro usuario cuyos permisos el actor no tiene. */
export const FORBIDDEN_TARGET_USER_MESSAGE =
  'No puedes modificar a este usuario: tiene permisos que tú no tienes'

/**
 * 409 de un correo, RUT o teléfono ya usado por otro usuario. El backend nombra
 * el campo en su `message`/`field`, que tiene prioridad sobre este respaldo.
 */
export const DUPLICATE_USER_MESSAGE = 'Ya existe un usuario con ese correo, RUT o teléfono'

/**
 * 409 al habilitar: la cuenta ya se anonimizó (pasaron los días de retención
 * desde la baja) y no se puede recuperar.
 */
export const ANONYMIZED_USER_ENABLE_MESSAGE =
  'Esta cuenta ya fue anonimizada (Ley 21.719): sus datos se borraron y no se puede volver a habilitar. Si la persona vuelve, crea una cuenta nueva.'

/** Un 429 al reenviar el correo: el servidor deja un envío cada 60 s por cuenta. */
export const RESEND_COOLDOWN_MESSAGE = 'Ya reenviamos el correo hace un momento. Espera un minuto antes de volver a intentarlo.'

/** Listado paginado en el servidor: búsqueda, estado y rol, con los totales para los filtros. */
export async function getUsers(params: ListUsersParams = {}): Promise<UserPage> {
  try {
    const { data } = await api.get<UserPage>('/users', { params })
    return data
  } catch (error) {
    throw toApiError(error, 'Error al obtener los usuarios', { 403: FORBIDDEN_MESSAGE })
  }
}

/**
 * Usuarios para selectores (anfitrión, propietario). Quien no tiene
 * `users.update` recibe la proyección mínima `{ id, name, family }`.
 */
export async function getUserOptions(): Promise<UserSummary[]> {
  try {
    const { data } = await api.get<UserSummary[]>('/users/options')
    // Con el detalle llegan también las cuentas deshabilitadas (y anonimizadas):
    // no son elegibles como anfitrión o propietario.
    return Array.isArray(data) ? data.filter((user) => !user.deletedAt) : []
  } catch (error) {
    throw toApiError(error, 'Error al obtener los usuarios', { 403: FORBIDDEN_MESSAGE })
  }
}

export async function getUserById(id: string): Promise<UserListItem> {
  try {
    const { data } = await api.get<UserListItem>(`/users/${id}`)
    return data
  } catch (error) {
    throw toApiError(error, 'Error al obtener el usuario', { 403: FORBIDDEN_MESSAGE })
  }
}

/** Familias para el selector del formulario (sin paginar, ya acotadas al alcance). */
export async function getFamilyOptions(): Promise<FamilyOption[]> {
  try {
    const { data } = await api.get<FamilyOption[]>('/families/options')
    return Array.isArray(data) ? data : []
  } catch (error) {
    throw toApiError(error, 'Error al obtener las familias', { 403: FORBIDDEN_MESSAGE })
  }
}

/**
 * Crear una cuenta (por administrador). `organizationId` solo lo envía el
 * super-admin: a cualquier otro actor el backend le responde 403.
 */
export async function createUser(payload: CreateUserByAdminPayload): Promise<CreateUserResult> {
  try {
    const { data } = await api.post<{ message: string; activationEmailSent?: boolean; user: UserListItem }>(
      '/users/create-by-admin',
      payload,
    )
    return { user: data.user, activationEmailSent: data.activationEmailSent !== false }
  } catch (error) {
    throw toApiError(error, 'Error al crear el usuario', {
      403: 'No puedes crear este usuario con esos roles o en ese condominio',
      409: DUPLICATE_USER_MESSAGE,
    })
  }
}

export async function updateUser({ id, formData }: { id: string; formData: UserUpdateData }) {
  try {
    const { data } = await api.patch<{ affected: number }>(`/users/${id}`, formData)
    return data
  } catch (error) {
    throw toApiError(error, 'Error al actualizar el usuario', {
      403: 'No puedes editar este usuario, cambiar su correo ni asignarle esos roles',
      409: DUPLICATE_USER_MESSAGE,
    })
  }
}

/** Baja lógica (restaurable hasta que se anonimiza). 403 sobre uno mismo. */
export async function disableUser(id: string) {
  try {
    const { data } = await api.patch<{ message: string; affected: number }>(`/users/${id}/disable`)
    return data
  } catch (error) {
    throw toApiError(error, 'Error al deshabilitar el usuario', { 403: FORBIDDEN_TARGET_USER_MESSAGE })
  }
}

/** Habilitar una cuenta deshabilitada (409 si ya se anonimizó). */
export async function enableUser(id: string) {
  try {
    const { data } = await api.patch<{ message: string; affected: number }>(`/users/${id}/enable`)
    return data
  } catch (error) {
    if (isAxiosError(error) && error.response?.status === 409) {
      throw new ApiError(ANONYMIZED_USER_ENABLE_MESSAGE, 409)
    }
    throw toApiError(error, 'Error al habilitar el usuario', { 403: FORBIDDEN_TARGET_USER_MESSAGE })
  }
}

/** Reenvía el correo de activación de una cuenta por activar (429 dentro de los 60 s siguientes al último envío). */
export async function resendActivation(id: string): Promise<ResendActivationResult> {
  try {
    const { data } = await api.post<ResendActivationResult>(`/users/${id}/resend-activation`)
    return data
  } catch (error) {
    if (isAxiosError(error) && error.response?.status === 429) {
      throw new ApiError(RESEND_COOLDOWN_MESSAGE, 429)
    }
    throw toApiError(error, 'No pudimos reenviar el correo', {
      403: FORBIDDEN_TARGET_USER_MESSAGE,
      503: 'No pudimos enviar el correo. Inténtalo de nuevo en unos minutos.',
    })
  }
}

/** Borra los datos personales de una cuenta deshabilitada ahora mismo (irreversible). */
export async function eraseUserData(userId: string): Promise<ErasureResult> {
  try {
    const { data } = await api.post<ErasureResult>('/privacy/erasure', { userId })
    return data
  } catch (error) {
    throw toApiError(error, 'No pudimos borrar los datos de esta cuenta', { 403: FORBIDDEN_MESSAGE })
  }
}
