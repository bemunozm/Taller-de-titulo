import { MANUAL_OPEN_PERMISSION, userHasPermission, type AccessUser } from '@/helpers/accessRequirement'
import { visibleNavItems, type NavItem, type NavItemId } from './navItems'

/** Destino del flujo de crear visita (el botón "Nueva Visita" de la vista de visitas). */
export const NEW_VISIT_PATH = '/visits?new=1'

/** Prioridad de las posiciones 2 y 4 de la barra inferior. */
const SIDE_PRIORITY: ReadonlyArray<NavItemId> = ['cameras', 'visits', 'qr', 'vehicles']

export type TabBarCenter = { kind: 'open' } | { kind: 'new-visit'; to: string }

export interface TabBarSelection {
  /** Posición 1: el inicio de la persona (puede ser "Cámaras"). */
  home: NavItem | null
  /** Posiciones 2 y 4; `null` si la persona no tiene suficientes secciones. */
  sides: readonly [NavItem | null, NavItem | null]
  /** Posición 3: Abrir si puede abrir accesos; si no, Nueva visita. */
  center: TabBarCenter
  /** Entradas visibles que no caben en la barra: van en "Más". */
  more: NavItem[]
}

export function selectTabBar(user: AccessUser | null | undefined): TabBarSelection {
  const items = visibleNavItems(user)
  const home = items[0] ?? null
  const rest = items.slice(1)

  const sides = SIDE_PRIORITY.map((id) => rest.find((item) => item.id === id)).filter(
    (item): item is NavItem => item !== undefined,
  )
  const left = sides[0] ?? null
  const right = sides[1] ?? null

  const inBar = new Set<NavItem>([left, right].filter((item): item is NavItem => item !== null))
  if (home) inBar.add(home)

  return {
    home,
    sides: [left, right],
    center: userHasPermission(user, MANUAL_OPEN_PERMISSION)
      ? { kind: 'open' }
      : { kind: 'new-visit', to: NEW_VISIT_PATH },
    more: items.filter((item) => !inBar.has(item)),
  }
}
