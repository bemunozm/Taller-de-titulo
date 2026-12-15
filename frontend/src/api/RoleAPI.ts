import { isAxiosError } from 'axios'
import api from '@/lib/axios'
import { ApiError, toApiError } from '@/helpers/httpErrors'
import type { Permission } from '@/types/index'
import type { DeletedRoleView, RolePayload, RoleView } from '@/types/roles'

/**
 * 409 al eliminar o al restaurar: el rol lo tienen personas o lo usan cámaras. Trae el mensaje del servidor y
 * los conteos (globales: solo el super administrador gestiona roles) para que la pantalla explique el motivo.
 */
export class RoleInUseError extends ApiError {
  readonly userCount: number
  readonly cameraCount: number

  constructor(message: string, userCount: number, cameraCount: number) {
    super(message, 409)
    this.name = 'RoleInUseError'
    this.userCount = userCount
    this.cameraCount = cameraCount
  }
}

function asCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/** Roles activos, con permisos y conteos (`GET /roles`). Los comparten Usuarios, Cámaras y la portada de Configuración. */
export async function listRoles(): Promise<RoleView[]> {
  try {
    const { data } = await api.get<RoleView[]>('/roles')
    return data ?? []
  } catch (error) {
    throw toApiError(error, 'No pudimos cargar los roles.')
  }
}

/** Roles eliminados (`GET /roles?deleted=only`): solo el super administrador. */
export async function listDeletedRoles(): Promise<DeletedRoleView[]> {
  try {
    const { data } = await api.get<DeletedRoleView[]>('/roles', { params: { deleted: 'only' } })
    return data ?? []
  } catch (error) {
    throw toApiError(error, 'No pudimos cargar los roles eliminados.')
  }
}

/** Todos los permisos que existen (`GET /roles/permissions/available`), con los de plataforma incluidos. */
export async function getAvailablePermissions(): Promise<Permission[]> {
  try {
    const { data } = await api.get<Permission[]>('/roles/permissions/available')
    return data ?? []
  } catch (error) {
    throw toApiError(error, 'No pudimos cargar los permisos.')
  }
}

/** Crea el rol con sus permisos en una sola llamada. 400 si el nombre ya existe. */
export async function createRole(payload: RolePayload): Promise<RoleView> {
  try {
    const { data } = await api.post<RoleView>('/roles', payload)
    return data
  } catch (error) {
    throw toApiError(error, 'No pudimos crear el rol.')
  }
}

const ASSIGN_PERMISSIONS = 'roles.assign-permissions'
export const ASSIGN_PERMISSIONS_MESSAGE =
  'No tienes el permiso para cambiar los permisos de un rol, así que no se guardó nada. Pídeselo a quien administra la plataforma.'

/**
 * Cambia nombre, descripción y permisos juntos; sin `permissionIds` los permisos no se tocan. 403 si se
 * envían permisos sin el permiso para asignarlos (nada se guarda): se explica sin el nombre técnico.
 */
export async function updateRole(id: string, payload: RolePayload): Promise<RoleView> {
  try {
    const { data } = await api.patch<RoleView>(`/roles/${id}`, payload)
    return data
  } catch (error) {
    const apiError = toApiError(error, 'No pudimos guardar el rol.')
    if (apiError.status === 403 && apiError.message.includes(ASSIGN_PERMISSIONS)) {
      throw new ApiError(ASSIGN_PERMISSIONS_MESSAGE, 403)
    }
    throw apiError
  }
}

/** Elimina el rol (borrado lógico). 409 con `RoleInUseError` si lo tienen personas o lo usan cámaras. */
export async function deleteRole(id: string): Promise<void> {
  try {
    await api.delete(`/roles/${id}`)
  } catch (error) {
    if (isAxiosError(error) && error.response?.status === 409) {
      const data: unknown = error.response.data
      const body = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {}
      const apiError = toApiError(error, 'No se puede eliminar el rol todavía.')
      throw new RoleInUseError(apiError.message, asCount(body.userCount), asCount(body.cameraCount))
    }
    throw toApiError(error, 'No pudimos eliminar el rol.')
  }
}

/**
 * Devuelve un rol eliminado a la lista. Hay dos 409: el nombre ya lo tiene otro rol activo (sin conteos) y
 * el rol quedó con personas o cámaras ligadas (con `userCount`/`cameraCount`: `RoleInUseError`).
 */
export async function restoreRole(id: string): Promise<RoleView> {
  try {
    const { data } = await api.post<RoleView>(`/roles/${id}/restore`)
    return data
  } catch (error) {
    if (isAxiosError(error) && error.response?.status === 409) {
      const data: unknown = error.response.data
      const body = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {}
      if ('userCount' in body || 'cameraCount' in body) {
        const apiError = toApiError(error, 'No se puede restaurar el rol todavía.')
        throw new RoleInUseError(apiError.message, asCount(body.userCount), asCount(body.cameraCount))
      }
    }
    throw toApiError(error, 'No pudimos restaurar el rol.')
  }
}
