import { Link, useLocation } from 'react-router-dom'
import clsx from 'clsx'
import { LockOpenIcon } from '@heroicons/react/24/outline'
import { NotificationBell } from '@/components/NotificationBell'
import { Button } from '@/components/ui/Button'
import { ThemeToggleButton } from '@/components/ui/ThemeSelector'
import { useAuth } from '@/hooks/useAuth'
import { usePermissions } from '@/hooks/usePermissions'
import { MANUAL_OPEN_PERMISSION } from '@/helpers/accessRequirement'
import { isNavItemActive, visibleNavItems } from '@/navigation/navItems'
import { UserMenu } from './UserMenu'
import { Wordmark } from './Wordmark'
import { PageContainer } from './PageContainer'

interface DesktopTopBarProps {
  onOpenAccess: () => void
}

/** Barra superior de escritorio (desde `lg`): logo, secciones, Abrir, tema, notificaciones y cuenta. */
export function DesktopTopBar({ onOpenAccess }: DesktopTopBarProps) {
  const { data: user } = useAuth()
  const { hasPermission } = usePermissions()
  const { pathname } = useLocation()

  const items = visibleNavItems(user)
  const primary = items.filter((item) => item.placement === 'primary')
  const secondary = items.filter((item) => item.placement === 'secondary')
  const home = items[0]?.to ?? '/'
  const primaryPaths = primary.map((item) => item.to)

  return (
    <header className="hidden shrink-0 border-b border-border bg-surface lg:block">
      <PageContainer className="flex min-h-[60px] items-center gap-7">
        <Wordmark to={home} />

        <nav aria-label="Navegación principal" className="flex flex-1 items-center gap-1">
          {primary.map((item) => {
            const active = isNavItemActive(item.to, pathname, primaryPaths)
            return (
              <Link
                key={item.id}
                to={item.to}
                aria-current={active ? 'page' : undefined}
                className={clsx(
                  'rounded-lg px-3 py-2.5 text-sm transition-[background-color,color] duration-150 ease-(--ease-out) motion-reduce:transition-none',
                  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
                  active
                    ? 'bg-selected font-semibold text-fg'
                    : 'font-medium text-fg-muted pointer-fine:hover:text-fg',
                )}
              >
                {item.label}
              </Link>
            )
          })}
        </nav>

        <div className="flex items-center gap-1">
          {hasPermission(MANUAL_OPEN_PERMISSION) && (
            <Button color="brand" onClick={onOpenAccess} className="mr-1 min-h-10 px-4">
              <LockOpenIcon data-slot="icon" />
              Abrir
            </Button>
          )}
          <ThemeToggleButton />
          <NotificationBell />
          <UserMenu extraItems={secondary} />
        </div>
      </PageContainer>
    </header>
  )
}
