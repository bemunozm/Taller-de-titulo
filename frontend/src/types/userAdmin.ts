/** Contrato de `/users` para la administración de cuentas (vista `detail`, con `users.update`). */

export const USER_STATUSES = ['active', 'pending', 'disabled', 'anonymized'] as const
export type UserStatus = (typeof USER_STATUSES)[number]

/** Valor del filtro de estado de `GET /users`. */
export type UserStatusFilter = 'all' | UserStatus

export interface UserRoleRef {
  id: string
  name: string
}

export interface UserFamilyRef {
  id: string
  name: string
  unit?: { id: string; identifier: string } | null
}

/** Una cuenta tal como la lista `GET /users` (y el detalle `GET /users/:id`). */
export interface UserListItem {
  id: string
  name: string
  email: string
  rut: string | null
  phone: string | null
  age: number | null
  emailVerified: boolean
  status: UserStatus
  hasProfilePicture: boolean
  createdAt: string
  updatedAt: string
  /** Cuándo salió el correo de activación; `null` si nunca salió. */
  activationEmailSentAt: string | null
  /** Cuándo la persona creó su contraseña; `null` en cuentas antiguas. */
  activatedAt: string | null
  deletedAt: string | null
  deletedById: string | null
  deletedBy: { id: string; name: string } | null
  anonymizedAt: string | null
  roles: UserRoleRef[]
  family: UserFamilyRef | null
  /** El titular que originó la cuenta al aprobarse su solicitud; `null` (o ausente) si la creó la administración. */
  invitedBy?: { id: string; name: string } | null
  /** Solo para el super administrador; `null` = cuenta de plataforma. */
  organization?: { id: string; name: string } | null
}

export interface UserCounts {
  all: number
  active: number
  pending: number
  disabled: number
  anonymized: number
}

export interface UserPage {
  items: UserListItem[]
  total: number
  counts: UserCounts
  page: number
  limit: number
  view: 'detail' | 'directory'
}

export interface ListUsersParams {
  search?: string
  status?: UserStatusFilter
  role?: string
  page?: number
  limit?: number
}

export interface CreateUserResult {
  user: UserListItem
  /** `false`: la cuenta se creó pero el correo de activación no salió. */
  activationEmailSent: boolean
}

export interface ResendActivationResult {
  activationEmailSent: boolean
  activationEmailSentAt: string | null
}

/** Opción del selector de familia (`GET /families/options`). */
export interface FamilyOption {
  id: string
  organizationId: string | null
  name: string
  active: boolean
  unit: { id: string; identifier: string } | null
}

export interface ErasureResult {
  criterion: 'userId'
  id: string
  complete: boolean
  imagesPendingDeletion?: number
}
