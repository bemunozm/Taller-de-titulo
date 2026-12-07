import type { ReactNode } from 'react'
import clsx from 'clsx'
import { Link } from 'react-router-dom'
import { ChevronLeftIcon, ChevronRightIcon } from '@heroicons/react/20/solid'
import { usePermissions } from '@/hooks/usePermissions'
import { SETTINGS_ENTRY_PERMISSIONS, SETTINGS_PATH } from '@/helpers/settingsAccess'

interface ModuleHeaderCrumb {
  label: string
  to: string
}

interface ModuleHeaderProps {
  title: string
  subtitle?: string
  /** Texto del último tramo de la ruta; por defecto, el título. */
  crumb?: string
  /** Tramo intermedio (por ejemplo "Roles y permisos" sobre "Nuevo rol"). */
  parent?: ModuleHeaderCrumb | null
  /** Botones de la vista, a la derecha del título. */
  actions?: ReactNode
}

const CRUMB_LINK =
  'inline-flex min-h-11 items-center gap-0.5 rounded-md text-sm font-medium text-fg-muted transition-colors duration-150 ease-(--ease-out) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none sm:min-h-8 pointer-fine:hover:text-fg'

/**
 * Cabecera de las vistas bajo Configuración: ruta "Configuración › Módulo",
 * título y acciones. La ruta solo aparece para quien puede abrir la portada; en
 * celular se reduce a un enlace de volver al tramo anterior.
 */
export function ModuleHeader({ title, subtitle, crumb, parent = null, actions }: ModuleHeaderProps) {
  const { hasAnyPermission } = usePermissions()
  const canOpenSettings = hasAnyPermission(...SETTINGS_ENTRY_PERMISSIONS)

  const ancestors: ModuleHeaderCrumb[] = canOpenSettings
    ? [{ label: 'Configuración', to: SETTINGS_PATH }, ...(parent ? [parent] : [])]
    : []

  return (
    <header className="mb-6 flex flex-col gap-1 lg:mb-8">
      {ancestors.length > 0 && (
        <nav aria-label="Ruta">
          <ol className="flex flex-wrap items-center gap-x-1">
            {ancestors.map((ancestor, index) => {
              const isNearest = index === ancestors.length - 1
              return (
                <li key={ancestor.to} className={clsx('items-center gap-1', isNearest ? 'flex' : 'hidden sm:flex')}>
                  <Link to={ancestor.to} className={CRUMB_LINK}>
                    {isNearest && <ChevronLeftIcon aria-hidden="true" className="-ml-1 size-4 sm:hidden" />}
                    {ancestor.label}
                  </Link>
                  <ChevronRightIcon aria-hidden="true" className="hidden size-4 text-fg-muted sm:block" />
                </li>
              )
            })}
            <li aria-current="page" className="hidden text-sm font-medium text-fg sm:block">
              {crumb ?? title}
            </li>
          </ol>
        </nav>
      )}

      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-fg lg:text-[28px]">{title}</h1>
          {subtitle ? <p className="text-sm text-fg-muted">{subtitle}</p> : null}
        </div>
        {actions ? <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
    </header>
  )
}
