import { Link, useLocation } from 'react-router-dom'
import clsx from 'clsx'
import { Bars3Icon, LockOpenIcon, PlusIcon } from '@heroicons/react/24/outline'
import { useAuth } from '@/hooks/useAuth'
import { isNavItemActive, type NavItem } from '@/navigation/navItems'
import { selectTabBar } from '@/navigation/tabBar'

export const MORE_PATH = '/more'

interface MobileTabBarProps {
  onOpenAccess: () => void
}

const TAB_CLASS =
  'flex min-h-11 flex-col items-center justify-center gap-1 text-[11px] transition-colors duration-150 ease-(--ease-out) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none'

interface TabLinkProps {
  item: Pick<NavItem, 'label' | 'to' | 'icon'>
  pathname: string
  /** Destinos de las demás pestañas de la barra: la ruta más específica es la única activa. */
  siblings: ReadonlyArray<string>
}

function TabLink({ item, pathname, siblings }: TabLinkProps) {
  const active = isNavItemActive(item.to, pathname, siblings)
  return (
    <Link
      to={item.to}
      aria-current={active ? 'page' : undefined}
      className={clsx(TAB_CLASS, 'h-full', active ? 'font-semibold text-accent' : 'font-medium text-fg-muted')}
    >
      <item.icon aria-hidden="true" className="size-[22px]" />
      {item.label}
    </Link>
  )
}

const CENTER_CIRCLE_CLASS =
  'flex size-[52px] -mt-[22px] items-center justify-center rounded-full bg-brand text-brand-fg shadow-[0_0_0_5px_var(--c-surface),0_6px_14px_rgba(4,10,18,0.25)] transition-[scale,background-color] duration-150 ease-(--ease-out) group-active:scale-[0.97] pointer-fine:group-hover:bg-brand-hover motion-reduce:transition-none motion-reduce:group-active:scale-100'

/** Barra inferior de celular (hasta `lg`): 5 posiciones fijas con el botón central elevado. */
export function MobileTabBar({ onOpenAccess }: MobileTabBarProps) {
  const { data: user } = useAuth()
  const { pathname } = useLocation()
  const { home, sides, center } = selectTabBar(user)
  const tabPaths = [home?.to, sides[0]?.to, sides[1]?.to, MORE_PATH].filter((path): path is string => path !== undefined)

  return (
    <nav
      aria-label="Navegación principal"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden"
    >
      <div className="grid h-[76px] grid-cols-5 items-center">
        {home ? <TabLink item={home} pathname={pathname} siblings={tabPaths} /> : <span aria-hidden="true" />}
        {sides[0] ? <TabLink item={sides[0]} pathname={pathname} siblings={tabPaths} /> : <span aria-hidden="true" />}

        {center.kind === 'open' ? (
          <button
            type="button"
            onClick={onOpenAccess}
            aria-haspopup="dialog"
            className={clsx(TAB_CLASS, 'group h-full font-semibold text-fg')}
          >
            <span className={CENTER_CIRCLE_CLASS}>
              <LockOpenIcon aria-hidden="true" className="size-6" />
            </span>
            Abrir
          </button>
        ) : (
          <Link to={center.to} className={clsx(TAB_CLASS, 'group h-full font-semibold text-fg')}>
            <span className={CENTER_CIRCLE_CLASS}>
              <PlusIcon aria-hidden="true" className="size-6" />
            </span>
            Nueva visita
          </Link>
        )}

        {sides[1] ? <TabLink item={sides[1]} pathname={pathname} siblings={tabPaths} /> : <span aria-hidden="true" />}
        <TabLink item={{ label: 'Más', to: MORE_PATH, icon: Bars3Icon }} pathname={pathname} siblings={tabPaths} />
      </div>
    </nav>
  )
}
