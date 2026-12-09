import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { deleteRole, getAvailablePermissions, listDeletedRoles, listRoles, restoreRole, RoleInUseError } from '@/api/RoleAPI'
import { ROLES_QUERY_KEY } from '@/hooks/useUserPermissions'
import type { Permission } from '@/types/index'
import type { DeletedRoleView, RoleView } from '@/types/roles'

export const DELETED_ROLES_QUERY_KEY = [...ROLES_QUERY_KEY, 'deleted'] as const
export const AVAILABLE_PERMISSIONS_QUERY_KEY = ['permissions', 'available'] as const

const NO_ROLES: RoleView[] = []
const NO_DELETED: DeletedRoleView[] = []

/**
 * Crear, editar, eliminar o restaurar un rol cambia la lista que comparten Usuarios, Cámaras y la portada de
 * Configuración (`['roles']`, que incluye la de eliminados) y el dato "N roles" de la portada.
 */
export function invalidateRoles(queryClient: QueryClient): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ROLES_QUERY_KEY }),
    queryClient.invalidateQueries({ queryKey: ['settings-summary', 'roles'] }),
  ])
}

/**
 * Deja el rol guardado en la lista de activos sin esperar al servidor: la pantalla lo elige de inmediato y,
 * con la lista vieja, un rol recién creado se vería como "no encontrado". La invalidación trae la lista real.
 */
export function upsertActiveRole(queryClient: QueryClient, role: RoleView): void {
  queryClient.setQueryData<RoleView[]>(ROLES_QUERY_KEY, (current) => {
    const others = (current ?? []).filter((entry) => entry.id !== role.id)
    return [...others, role].sort((a, b) => a.name.localeCompare(b.name, 'es'))
  })
  queryClient.setQueryData<DeletedRoleView[]>(DELETED_ROLES_QUERY_KEY, (current) => current?.filter((entry) => entry.id !== role.id))
}

/** Roles activos con sus permisos y conteos. */
export function useRoleList() {
  const query = useQuery({ queryKey: ROLES_QUERY_KEY, queryFn: listRoles })
  return {
    roles: query.data ?? NO_ROLES,
    isLoading: query.isPending,
    isError: query.isError,
    error: query.error,
    refetch: () => void query.refetch(),
  }
}

/** Roles eliminados: solo el super administrador los pide. */
export function useDeletedRoleList(enabled: boolean) {
  const query = useQuery({ queryKey: DELETED_ROLES_QUERY_KEY, queryFn: listDeletedRoles, enabled })
  return {
    roles: query.data ?? NO_DELETED,
    /** Todavía no llegó (y se va a pedir). */
    isLoading: enabled && query.isPending,
    isError: query.isError,
    isLoaded: query.data !== undefined,
    refetch: () => void query.refetch(),
  }
}

/** Todos los permisos que existen, para el selector del formulario. Solo se piden con el formulario abierto. */
export function useAvailablePermissions(enabled: boolean) {
  const query = useQuery<Permission[], Error>({ queryKey: AVAILABLE_PERMISSIONS_QUERY_KEY, queryFn: getAvailablePermissions, enabled })
  return {
    permissions: query.data,
    isLoading: enabled && query.isPending,
    isError: query.isError,
    refetch: () => void query.refetch(),
  }
}

interface RoleActionsOptions {
  /** El rol quedó en Eliminados. */
  onDeleted: (role: Pick<RoleView, 'id' | 'name'>) => void
  /** El rol volvió a la lista. */
  onRestored: (role: RoleView) => void
  /** El servidor no dejó eliminar: lo tienen personas o lo usan cámaras (los conteos pueden haber cambiado). */
  onInUse: (error: RoleInUseError) => void
  onError: (message: string) => void
}

/** Eliminar y restaurar un rol; ambos refrescan las listas de roles. */
export function useRoleActions({ onDeleted, onRestored, onInUse, onError }: RoleActionsOptions) {
  const queryClient = useQueryClient()

  const remove = useMutation({
    mutationFn: (role: Pick<RoleView, 'id' | 'name'>) => deleteRole(role.id),
    onSuccess: (_data, role) => onDeleted(role),
    onError: (error) => {
      if (error instanceof RoleInUseError) onInUse(error)
      else onError(error.message)
    },
    onSettled: () => invalidateRoles(queryClient),
  })

  const restore = useMutation({
    mutationFn: (role: Pick<RoleView, 'id'>) => restoreRole(role.id),
    onSuccess: (role) => {
      upsertActiveRole(queryClient, role)
      onRestored(role)
    },
    onError: (error) => onError(error.message),
    onSettled: () => invalidateRoles(queryClient),
  })

  return { remove, restore, busy: remove.isPending || restore.isPending }
}
