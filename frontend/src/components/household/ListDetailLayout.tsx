import type { ReactNode } from 'react'
import { useMatchedHeight } from '@/hooks/useMatchedHeight'

interface ListDetailLayoutProps {
  /** La lista (o su estado: cargando, vacío, error). */
  list: ReactNode
  /** El detalle abierto; `null` si no hay ninguno. */
  detail: ReactNode
  /** Texto del recuadro de PC cuando no hay nada elegido: "Elige una unidad para ver su detalle." */
  placeholder: string
  isDesktop: boolean
}

/**
 * Lista y detalle. PC: el panel va al lado con el alto que cabe en la ventana (o el de la lista, si es más larga) y la lista no se estira por él:
 * si el contenido no cabe, el cuerpo del panel hace scroll y las acciones del pie siguen a la vista. Celular:
 * el detalle es una página completa debajo de la cabecera.
 */
export function ListDetailLayout({ list, detail, placeholder, isDesktop }: ListDetailLayoutProps) {
  const { ref, maxHeight } = useMatchedHeight(isDesktop)

  return (
    <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
      <div ref={ref} className="flex min-w-0 flex-1 flex-col gap-3.5">
        {list}
      </div>
      {isDesktop ? (
        <div style={{ maxHeight }} className="flex w-[440px] shrink-0 flex-col self-start lg:sticky lg:top-6">
          {detail ?? (
            <div className="flex min-h-[220px] items-center justify-center rounded-[22px] border border-dashed border-border p-6 text-center text-sm text-fg-muted">
              {placeholder}
            </div>
          )}
        </div>
      ) : (
        detail
      )}
    </div>
  )
}
