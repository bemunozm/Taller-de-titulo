import type { Permission } from '@/types/index'

/** Rol tal como lo devuelven `GET /roles`, `POST`, `PATCH` y `restore` (contrato de roles). */
export interface RoleView {
  id: string
  name: string
  description: string | null
  permissions: Permission[]
  /** Rol que viene con Vigilia: no se edita, no se elimina. */
  isSystem: boolean
  /** Personas con el rol (en el alcance de quien mira; incluye cuentas deshabilitadas). */
  userCount: number
  /** Cámaras que ese rol puede ver. */
  cameraCount: number
  /** Total de cámaras del alcance; igual en todos los roles de la respuesta. */
  cameraTotal: number
  deletedAt: string | null
  deletedById: string | null
}

/** Solo en `GET /roles?deleted=only`. */
export interface DeletedRoleView extends RoleView {
  deletedAt: string
  deletedBy: { id: string; name: string } | null
}

/** Cuerpo de `POST /roles` y `PATCH /roles/:id`. `permissionIds` ausente = no tocar los permisos. */
export interface RolePayload {
  name: string
  description?: string
  permissionIds?: string[]
}

/** Tipo de rol que filtra la lista. */
export type RoleTypeFilter = 'all' | 'system' | 'custom' | 'deleted'
