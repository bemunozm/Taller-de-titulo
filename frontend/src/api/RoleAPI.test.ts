import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { ASSIGN_PERMISSIONS_MESSAGE, createRole, deleteRole, getAvailablePermissions, listDeletedRoles, listRoles, restoreRole, RoleInUseError, updateRole } from './RoleAPI'

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: http }))

function httpError(status: number, data: unknown): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() }
  const response: AxiosResponse = { status, statusText: '', headers: {}, config, data }
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response)
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('RoleAPI', () => {
  it('lista los roles activos y los eliminados (?deleted=only)', async () => {
    http.get.mockResolvedValueOnce({ data: [{ id: 'r1' }] }).mockResolvedValueOnce({ data: [{ id: 'r2' }] })
    expect(await listRoles()).toEqual([{ id: 'r1' }])
    expect(http.get).toHaveBeenLastCalledWith('/roles')
    expect(await listDeletedRoles()).toEqual([{ id: 'r2' }])
    expect(http.get).toHaveBeenLastCalledWith('/roles', { params: { deleted: 'only' } })
  })

  it('pide todos los permisos que existen', async () => {
    http.get.mockResolvedValue({ data: [{ id: 'p1' }] })
    expect(await getAvailablePermissions()).toEqual([{ id: 'p1' }])
    expect(http.get).toHaveBeenCalledWith('/roles/permissions/available')
  })

  it('crear y editar mandan el nombre, la descripción y los permisos en una sola llamada', async () => {
    http.post.mockResolvedValue({ data: { id: 'r1' } })
    http.patch.mockResolvedValue({ data: { id: 'r1' } })
    await createRole({ name: 'Bodega', permissionIds: ['p1'] })
    expect(http.post).toHaveBeenCalledWith('/roles', { name: 'Bodega', permissionIds: ['p1'] })
    await updateRole('r1', { name: 'Bodega', description: '', permissionIds: ['p1'] })
    expect(http.patch).toHaveBeenCalledWith('/roles/r1', { name: 'Bodega', description: '', permissionIds: ['p1'] })
  })

  it('un error de validación llega como mensaje legible, con el código HTTP', async () => {
    http.post.mockRejectedValue(httpError(400, { statusCode: 400, message: ['El nombre del rol es obligatorio', 'Los permisos deben ser un array de IDs'] }))
    await expect(createRole({ name: '' })).rejects.toMatchObject({
      name: 'ApiError',
      status: 400,
      message: 'El nombre del rol es obligatorio. Los permisos deben ser un array de IDs',
    })
  })

  it('el nombre repetido llega como 400 con el mensaje del servidor', async () => {
    http.post.mockRejectedValue(httpError(400, { message: 'Ya existe un rol con ese nombre.' }))
    const error = await createRole({ name: 'Conserje' }).catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 400, message: 'Ya existe un rol con ese nombre.' })
  })

  it('un fallo sin respuesta del servidor usa un mensaje propio', async () => {
    http.get.mockRejectedValue(new Error('Network Error'))
    await expect(listRoles()).rejects.toMatchObject({ message: 'Network Error' })
  })

  it('eliminar con 409 trae el motivo y los conteos', async () => {
    http.delete.mockRejectedValue(
      httpError(409, {
        statusCode: 409,
        error: 'Conflict',
        message: 'Lo tienen 3 personas y lo usan 2 cámaras. Cámbiales el rol y quítalo de esas cámaras antes de eliminarlo.',
        userCount: 3,
        cameraCount: 2,
      }),
    )
    const error = await deleteRole('r1').catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(RoleInUseError)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({
      status: 409,
      userCount: 3,
      cameraCount: 2,
      message: 'Lo tienen 3 personas y lo usan 2 cámaras. Cámbiales el rol y quítalo de esas cámaras antes de eliminarlo.',
    })
  })

  it('eliminar con 409 sin conteos válidos no inventa números', async () => {
    http.delete.mockRejectedValue(httpError(409, { message: 'En uso', userCount: 'muchos' }))
    const error = await deleteRole('r1').catch((reason: unknown) => reason)
    expect(error).toMatchObject({ userCount: 0, cameraCount: 0, message: 'En uso' })
  })

  it('otros errores al eliminar son errores normales (403 de rol de sistema)', async () => {
    http.delete.mockRejectedValue(httpError(403, { message: 'No se puede eliminar el rol de sistema "Conserje"' }))
    const error = await deleteRole('r1').catch((reason: unknown) => reason)
    expect(error).not.toBeInstanceOf(RoleInUseError)
    expect(error).toMatchObject({ status: 403, message: 'No se puede eliminar el rol de sistema "Conserje"' })
  })

  it('restaurar devuelve el rol; el 409 de nombre repetido trae el mensaje claro', async () => {
    http.post.mockResolvedValueOnce({ data: { id: 'r1', deletedAt: null } })
    expect(await restoreRole('r1')).toEqual({ id: 'r1', deletedAt: null })
    expect(http.post).toHaveBeenLastCalledWith('/roles/r1/restore')

    http.post.mockRejectedValueOnce(httpError(409, { message: 'Ya existe un rol con ese nombre. Cámbiale el nombre al otro rol antes de restaurar este.' }))
    await expect(restoreRole('r1')).rejects.toMatchObject({
      status: 409,
      message: 'Ya existe un rol con ese nombre. Cámbiale el nombre al otro rol antes de restaurar este.',
    })
  })

  it('el 409 de nombre repetido al restaurar NO es un rol en uso (no trae conteos)', async () => {
    http.post.mockRejectedValueOnce(httpError(409, { message: 'Ya existe un rol con ese nombre. Cámbiale el nombre al otro rol antes de restaurar este.' }))
    const error = await restoreRole('r1').catch((reason: unknown) => reason)
    expect(error).not.toBeInstanceOf(RoleInUseError)
  })

  it('restaurar un rol que quedó con personas o cámaras trae el motivo y los conteos', async () => {
    http.post.mockRejectedValueOnce(
      httpError(409, {
        statusCode: 409,
        error: 'Conflict',
        message: 'No se puede restaurar el rol: aún lo tienen 2 personas y lo usa 1 cámara. Quita esas asignaciones antes de restaurarlo.',
        userCount: 2,
        cameraCount: 1,
      }),
    )
    const error = await restoreRole('r1').catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(RoleInUseError)
    expect(error).toMatchObject({
      status: 409,
      userCount: 2,
      cameraCount: 1,
      message: 'No se puede restaurar el rol: aún lo tienen 2 personas y lo usa 1 cámara. Quita esas asignaciones antes de restaurarlo.',
    })
  })

  it('editar los permisos sin el permiso para asignarlos explica qué falta, sin nombres técnicos', async () => {
    http.patch.mockRejectedValueOnce(
      httpError(403, { statusCode: 403, message: 'Para cambiar los permisos de un rol necesitas el permiso "roles.assign-permissions"' }),
    )
    const error = await updateRole('r1', { name: 'Bodega', permissionIds: ['p1'] }).catch((reason: unknown) => reason)
    expect(error).toMatchObject({ status: 403, message: ASSIGN_PERMISSIONS_MESSAGE })
    expect((error as Error).message).not.toContain('roles.assign-permissions')
  })

  it('otro 403 al editar (no es super administrador) conserva el mensaje del servidor', async () => {
    http.patch.mockRejectedValueOnce(httpError(403, { message: 'Solo la plataforma (super-admin) puede editar roles' }))
    await expect(updateRole('r1', { name: 'Bodega' })).rejects.toMatchObject({ status: 403, message: 'Solo la plataforma (super-admin) puede editar roles' })
  })
})
