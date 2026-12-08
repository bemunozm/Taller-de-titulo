import type { ComponentType, SVGProps } from 'react'
import {
  ChartBarIcon,
  Cog6ToothIcon,
  HomeIcon,
  HomeModernIcon,
  QrCodeIcon,
  QueueListIcon,
  TruckIcon,
  UserGroupIcon,
  VideoCameraIcon,
} from '@heroicons/react/24/outline'
import { meetsAccessRequirement, type AccessRequirement, type AccessUser } from '@/helpers/accessRequirement'
import { SETTINGS_ENTRY_PERMISSIONS } from '@/helpers/settingsAccess'
import { CAMERAS_PATH, CAMERA_PERMISSIONS, ADMIN_DASHBOARD_PERMISSION, homePathFor } from '@/helpers/homePath'

export type NavIcon = ComponentType<SVGProps<SVGSVGElement>>

export type NavItemId =
  | 'home'
  | 'cameras'
  | 'visits'
  | 'vehicles'
  | 'qr'
  | 'traceability'
  | 'families'
  | 'metrics'
  | 'settings'

/**
 * `primary`: va en la barra superior de escritorio. `secondary`: en escritorio
 * vive en el menú del avatar (la barra no da para tantas entradas); en celular
 * ambas aparecen en "Más" si no están en la barra inferior.
 */
export type NavPlacement = 'primary' | 'secondary'

export interface NavItem {
  id: NavItemId
  label: string
  to: string
  icon: NavIcon
  placement: NavPlacement
}

interface NavItemDefinition {
  id: Exclude<NavItemId, 'home'>
  label: string
  to: string
  icon: NavIcon
  placement: NavPlacement
  requires: AccessRequirement
}

export const ADMIN_ROLES = ['Administrador', 'Super Administrador'] as const
const STAFF_ROLES = [...ADMIN_ROLES, 'Conserje'] as const

/** Quién puede abrir Trazabilidad: el mismo requisito que su ruta y su entrada de navegación. */
export const TRACEABILITY_ACCESS: AccessRequirement = { permission: 'detections.read', anyRole: STAFF_ROLES }

/**
 * Única definición de navegación (escritorio y celular). Cada `requires` es el
 * mismo requisito que la `ProtectedRoute` de la ruta en `router.tsx`.
 */
const NAV_DEFINITIONS: ReadonlyArray<NavItemDefinition> = [
  {
    id: 'cameras',
    label: 'Cámaras',
    to: CAMERAS_PATH,
    icon: VideoCameraIcon,
    placement: 'primary',
    requires: { anyPermission: CAMERA_PERMISSIONS },
  },
  {
    id: 'visits',
    label: 'Visitas',
    to: '/visits',
    icon: UserGroupIcon,
    placement: 'primary',
    requires: { permission: 'visits.read' },
  },
  {
    id: 'vehicles',
    label: 'Vehículos',
    to: '/vehicles',
    icon: TruckIcon,
    placement: 'primary',
    requires: { permission: 'vehicles.read' },
  },
  {
    id: 'qr',
    label: 'Escanear QR',
    to: '/qr-scanner',
    icon: QrCodeIcon,
    placement: 'primary',
    requires: { permission: 'visits.validate-qr' },
  },
  {
    id: 'traceability',
    label: 'Trazabilidad',
    to: '/traceability',
    icon: QueueListIcon,
    placement: 'secondary',
    requires: TRACEABILITY_ACCESS,
  },
  {
    id: 'families',
    label: 'Familias',
    to: '/settings/families',
    icon: HomeModernIcon,
    placement: 'secondary',
    requires: { permission: 'families.read', anyRole: STAFF_ROLES },
  },
  {
    id: 'metrics',
    label: 'Métricas',
    to: '/metrics',
    icon: ChartBarIcon,
    placement: 'secondary',
    requires: { permission: ADMIN_DASHBOARD_PERMISSION, anyRole: ADMIN_ROLES },
  },
  {
    id: 'settings',
    label: 'Configuración',
    to: '/settings',
    icon: Cog6ToothIcon,
    placement: 'primary',
    requires: { anyPermission: SETTINGS_ENTRY_PERMISSIONS },
  },
]

function homeItemFor(user: AccessUser): NavItem {
  const to = homePathFor(user)
  // Quien tiene Cámaras como inicio (Conserje, Seguridad) ve "Cámaras", no "Inicio".
  if (to === CAMERAS_PATH) {
    return { id: 'home', label: 'Cámaras', to, icon: VideoCameraIcon, placement: 'primary' }
  }
  return { id: 'home', label: 'Inicio', to, icon: HomeIcon, placement: 'primary' }
}

/**
 * Entradas de navegación que la persona puede abrir, en orden de aparición.
 * La primera siempre es su inicio; una entrada con el mismo destino que el
 * inicio no se repite. Sin sesión, ninguna.
 */
export function visibleNavItems(user: AccessUser | null | undefined): NavItem[] {
  if (!user) return []

  const home = homeItemFor(user)
  const rest = NAV_DEFINITIONS.filter(
    (definition) => definition.to !== home.to && meetsAccessRequirement(user, definition.requires),
  ).map(({ id, label, to, icon, placement }): NavItem => ({ id, label, to, icon, placement }))

  return [home, ...rest]
}

function isInsideSection(to: string, pathname: string): boolean {
  return pathname === to || pathname.startsWith(`${to}/`)
}

/**
 * ¿`pathname` está dentro de la sección `to`? (`/settings/users` cuenta para `/settings`). `siblings` son los
 * destinos de las demás entradas que se muestran junto a esta: si alguna coincide con una ruta más específica
 * (`/settings/families` frente a `/settings`), gana la más larga y solo esa queda activa.
 */
export function isNavItemActive(to: string, pathname: string, siblings: ReadonlyArray<string> = []): boolean {
  if (!isInsideSection(to, pathname)) return false
  return !siblings.some((other) => other.length > to.length && isInsideSection(other, pathname))
}
