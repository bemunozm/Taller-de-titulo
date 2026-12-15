import clsx from 'clsx'
import { Link, NavLink } from 'react-router-dom'
import { ChevronLeftIcon, ChevronRightIcon } from '@heroicons/react/20/solid'
import { DEVICES_ROUTE, PREFERENCES_ROUTE } from '@/helpers/notificationSettingsRoutes'
import type { ReactNode } from 'react'

const PROFILE_ROUTE = '/my-profile'

const CRUMB_LINK =
  'inline-flex min-h-11 items-center gap-0.5 rounded-md text-sm font-medium text-fg-muted transition-colors duration-150 ease-(--ease-out) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none sm:min-h-8 pointer-fine:hover:text-fg'

const TAB_BASE =
  'inline-flex min-h-11 items-center rounded-[10px] px-3.5 text-sm font-semibold transition-colors duration-150 ease-(--ease-out) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none'

interface NotificationSettingsHeaderProps {
  title: string
  subtitle: string
  /** Texto del último tramo de la ruta "Mi perfil › …". */
  crumb: string
  /** A la derecha del título (p. ej. el indicador de guardado). */
  aside?: ReactNode
}

/** Ruta "Mi perfil › Pantalla", título y el cambio entre "Qué me avisan" y "Dónde recibo avisos". */
export function NotificationSettingsHeader({ title, subtitle, crumb, aside }: NotificationSettingsHeaderProps) {
  return (
    <header className="flex flex-col gap-1">
      <nav aria-label="Ruta">
        <ol className="flex flex-wrap items-center gap-x-1">
          <li className="flex items-center gap-1">
            <Link to={PROFILE_ROUTE} className={CRUMB_LINK}>
              <ChevronLeftIcon aria-hidden="true" className="-ml-1 size-4 sm:hidden" />
              Mi perfil
            </Link>
            <ChevronRightIcon aria-hidden="true" className="hidden size-4 text-fg-muted sm:block" />
          </li>
          <li aria-current="page" className="hidden text-sm font-medium text-fg sm:block">
            {crumb}
          </li>
        </ol>
      </nav>

      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-fg lg:text-[28px]">{title}</h1>
          <p className="text-sm text-fg-muted">{subtitle}</p>
        </div>
        {aside ? <div className="min-w-0">{aside}</div> : null}
      </div>

      <nav aria-label="Avisos" className="mt-3 inline-flex w-fit gap-0.5 rounded-xl bg-surface-2 p-[3px]">
        {[
          { to: PREFERENCES_ROUTE, label: 'Qué me avisan' },
          { to: DEVICES_ROUTE, label: 'Dónde recibo avisos' },
        ].map((tab) => (
          <NavLink
            key={tab.to}
            to={tab.to}
            end
            className={({ isActive }) =>
              clsx(TAB_BASE, isActive ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted pointer-fine:hover:text-fg')
            }
          >
            {tab.label}
          </NavLink>
        ))}
      </nav>
    </header>
  )
}
