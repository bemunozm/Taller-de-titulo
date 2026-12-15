import type { ComponentType, SVGProps } from 'react'
import {
  BuildingOffice2Icon,
  ChartBarIcon,
  CircleStackIcon,
  DocumentTextIcon,
  HomeModernIcon,
  LockClosedIcon,
  QrCodeIcon,
  QueueListIcon,
  UserIcon,
  VideoCameraIcon,
  ViewfinderCircleIcon,
} from '@heroicons/react/24/outline'
import type { AccessRequirement } from '@/helpers/accessRequirement'
import { FACE_REVIEW_PATH, FACE_REVIEW_PERMISSION } from '@/helpers/faceReviewView'
import { FACE_REVIEW_DESCRIPTION, FACE_REVIEW_TAG, FACE_REVIEW_TITLE } from '@/helpers/faceReviewViewText'
import { ADMIN_DASHBOARD_PERMISSION } from '@/helpers/homePath'
import {
  VIRTUAL_ACCESS_DESCRIPTION,
  VIRTUAL_ACCESS_PATH,
  VIRTUAL_ACCESS_PERMISSION,
  VIRTUAL_ACCESS_TITLE,
} from '@/helpers/virtualAccess'
import { ADMIN_ROLES, TRACEABILITY_ACCESS } from '@/navigation/navItems'

export type SettingsModuleId =
  | 'units'
  | 'families'
  | 'users'
  | 'cameras'
  | 'roles'
  | 'face-recognition'
  | 'virtual-access'
  | 'traceability'
  | 'audit'
  | 'metrics'
  | 'logs'

export type SettingsGroupId = 'condominium' | 'security' | 'records'

export interface SettingsModule {
  id: SettingsModuleId
  group: SettingsGroupId
  title: string
  description: string
  icon: ComponentType<SVGProps<SVGSVGElement>>
  href: string
  /** Etiqueta junto al nombre (p. ej. "En prueba"). */
  tag?: string
  /** Mismo requisito que la ruta a la que apunta: la fila solo aparece si la ruta deja entrar. */
  requires: AccessRequirement
}

export const SETTINGS_GROUPS: ReadonlyArray<{ id: SettingsGroupId; title: string }> = [
  { id: 'condominium', title: 'El condominio' },
  { id: 'security', title: 'Seguridad' },
  { id: 'records', title: 'Registros' },
]

export const SETTINGS_MODULES: ReadonlyArray<SettingsModule> = [
  {
    id: 'units',
    group: 'condominium',
    title: 'Unidades',
    description: 'Casas y departamentos',
    icon: BuildingOffice2Icon,
    href: '/settings/units',
    requires: { permission: 'units.read' },
  },
  {
    id: 'families',
    group: 'condominium',
    title: 'Familias',
    description: 'Quién vive en cada unidad',
    icon: HomeModernIcon,
    href: '/settings/families',
    requires: { permission: 'families.read' },
  },
  {
    id: 'users',
    group: 'condominium',
    title: 'Usuarios',
    description: 'Cuentas de residentes y personal',
    icon: UserIcon,
    href: '/settings/users',
    // El detalle de GET /users solo llega con users.update.
    requires: { allPermissions: ['users.read', 'users.update'] },
  },
  {
    id: 'cameras',
    group: 'security',
    title: 'Cámaras',
    description: 'Video, patentes y alertas',
    icon: VideoCameraIcon,
    href: '/settings/cameras',
    requires: { permission: 'cameras.update' },
  },
  {
    id: 'roles',
    group: 'security',
    title: 'Roles y permisos',
    description: 'Qué puede hacer cada rol',
    icon: LockClosedIcon,
    href: '/settings/roles',
    requires: { permission: 'roles.read' },
  },
  {
    id: 'face-recognition',
    group: 'security',
    title: FACE_REVIEW_TITLE,
    description: FACE_REVIEW_DESCRIPTION,
    tag: FACE_REVIEW_TAG,
    icon: ViewfinderCircleIcon,
    href: FACE_REVIEW_PATH,
    requires: { permission: FACE_REVIEW_PERMISSION },
  },
  {
    id: 'virtual-access',
    group: 'security',
    title: VIRTUAL_ACCESS_TITLE,
    description: VIRTUAL_ACCESS_DESCRIPTION,
    icon: QrCodeIcon,
    href: VIRTUAL_ACCESS_PATH,
    requires: { permission: VIRTUAL_ACCESS_PERMISSION },
  },
  {
    id: 'traceability',
    group: 'records',
    title: 'Trazabilidad',
    description: 'Vehículos, alertas y personas',
    icon: QueueListIcon,
    href: '/traceability',
    requires: TRACEABILITY_ACCESS,
  },
  {
    id: 'audit',
    group: 'records',
    title: 'Auditoría',
    description: 'Quién hizo qué en el sistema',
    icon: DocumentTextIcon,
    href: '/settings/audit',
    requires: { permission: 'audit.read' },
  },
  {
    id: 'metrics',
    group: 'records',
    title: 'Métricas',
    description: 'Tiempos de respuesta y uso',
    icon: ChartBarIcon,
    href: '/metrics',
    requires: { permission: ADMIN_DASHBOARD_PERMISSION, anyRole: ADMIN_ROLES },
  },
  {
    id: 'logs',
    group: 'records',
    title: 'Registros técnicos',
    description: 'Comunicación entre servicios y errores',
    icon: CircleStackIcon,
    href: '/settings/logs',
    requires: { permission: 'logs.read', superAdminOnly: true },
  },
]

