import type { ReactNode } from 'react'
import { ModuleBreadcrumb, type ModuleBreadcrumbParent } from './ModuleBreadcrumb'

interface ModuleHeaderProps {
  title: string
  subtitle?: string
  /** Texto del último tramo de la ruta; por defecto, el título. */
  crumb?: string
  /** Tramo intermedio (por ejemplo "Roles y permisos" sobre "Nuevo rol"). */
  parent?: ModuleBreadcrumbParent | null
  /** Etiqueta junto al título (p. ej. "En prueba"). */
  badge?: ReactNode
  /** Botones de la vista, a la derecha del título. */
  actions?: ReactNode
  /** En celular las acciones ocupan todo el ancho bajo el título (un selector segmentado, no botones sueltos). */
  fullWidthActions?: boolean
}

/**
 * Cabecera de las vistas bajo Configuración: ruta "Configuración › Módulo",
 * título y acciones. La ruta solo aparece para quien puede abrir la portada; en
 * celular se reduce a un enlace de volver al tramo anterior.
 */
export function ModuleHeader({ title, subtitle, crumb, parent = null, badge, actions, fullWidthActions = false }: ModuleHeaderProps) {
  return (
    <header className="mb-6 flex flex-col gap-1 lg:mb-8">
      <ModuleBreadcrumb current={crumb ?? title} parent={parent} />

      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          {badge ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="text-2xl font-semibold tracking-[-0.02em] text-fg lg:text-[28px]">{title}</h1>
              {badge}
            </div>
          ) : (
            <h1 className="text-2xl font-semibold tracking-[-0.02em] text-fg lg:text-[28px]">{title}</h1>
          )}
          {subtitle ? <p className="text-sm text-fg-muted">{subtitle}</p> : null}
        </div>
        {actions ? <div className={fullWidthActions ? 'flex w-full min-w-0 items-center gap-2 lg:w-auto lg:max-w-full lg:flex-wrap' : 'flex max-w-full min-w-0 flex-wrap items-center gap-2'}>{actions}</div> : null}
      </div>
    </header>
  )
}
