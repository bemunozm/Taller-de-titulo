import type { ReactNode } from 'react'
import clsx from 'clsx'

interface PageContainerProps {
  children: ReactNode
  className?: string
}

/** Padding vertical del contenido en escritorio (px): `lg:py-8` en `AppShell`. */
export const PAGE_PADDING_Y_DESKTOP_PX = 32

/**
 * Único contenedor de página del shell: centrado, con `--layout-max` de tope y
 * `--layout-gutter` a los lados (ambos en `index.css`). Lo usan el contenido de
 * todas las vistas, la barra superior y la cabecera móvil, para que sus bordes
 * calcen.
 */
export function PageContainer({ children, className }: PageContainerProps) {
  return <div className={clsx('page-container', className)}>{children}</div>
}
