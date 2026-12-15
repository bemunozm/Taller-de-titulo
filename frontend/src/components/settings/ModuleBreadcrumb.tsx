import clsx from 'clsx'
import { Link } from 'react-router-dom'
import { ChevronLeftIcon, ChevronRightIcon } from '@heroicons/react/20/solid'
import { usePermissions } from '@/hooks/usePermissions'
import { SETTINGS_ENTRY_PERMISSIONS, SETTINGS_PATH } from '@/helpers/settingsAccess'

export interface ModuleBreadcrumbParent {
  label: string
  to: string
}

interface ModuleBreadcrumbProps {
  /** Texto del último tramo de la ruta (la vista actual). */
  current: string
  /** Tramo intermedio (por ejemplo "Roles y permisos" sobre "Nuevo rol"). */
  parent?: ModuleBreadcrumbParent | null
}

const CRUMB_LINK =
  'inline-flex min-h-11 items-center gap-0.5 rounded-md text-sm font-medium text-fg-muted transition-colors duration-150 ease-(--ease-out) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none sm:min-h-8 pointer-fine:hover:text-fg'

/**
 * Ruta "Configuración › Módulo" de las vistas que se abren desde la portada de
 * Configuración. Solo aparece para quien puede abrir esa portada; en celular se
 * reduce a un enlace de volver al tramo anterior.
 */
export function ModuleBreadcrumb({ current, parent = null }: ModuleBreadcrumbProps) {
  const { hasAnyPermission } = usePermissions()
  const canOpenSettings = hasAnyPermission(...SETTINGS_ENTRY_PERMISSIONS)
  if (!canOpenSettings) return null

  const ancestors: ModuleBreadcrumbParent[] = [{ label: 'Configuración', to: SETTINGS_PATH }, ...(parent ? [parent] : [])]

  return (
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
          {current}
        </li>
      </ol>
    </nav>
  )
}
