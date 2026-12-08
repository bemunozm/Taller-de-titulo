import { useCallback, useRef, useState, type RefCallback } from 'react'

/** Una lista de una o dos filas no puede dejar el panel sin sitio para sus acciones. */
export const MIN_PANEL_HEIGHT_PX = 420

/** Alto máximo del panel: el de la lista, pero nunca menos que el mínimo. `undefined` mientras no se mide. */
export function panelMaxHeight(listHeight: number | null, minimum = MIN_PANEL_HEIGHT_PX): number | undefined {
  return listHeight === null ? undefined : Math.max(listHeight, minimum)
}

interface MatchedHeight {
  /** Ref del contenedor de la lista. */
  ref: RefCallback<HTMLElement>
  /** Alto máximo (px) del panel lateral; `undefined` hasta que se mide o fuera de escritorio. */
  maxHeight: number | undefined
}

/**
 * Mide la altura real de la lista (con ResizeObserver) para que el panel lateral nunca sea más alto que ella.
 * Solo se mide en escritorio (`enabled`): en celular el detalle es una página completa.
 */
export function useMatchedHeight(enabled: boolean, minimum = MIN_PANEL_HEIGHT_PX): MatchedHeight {
  const [listHeight, setListHeight] = useState<number | null>(null)
  const observerRef = useRef<ResizeObserver | null>(null)

  const ref = useCallback<RefCallback<HTMLElement>>(
    (node) => {
      observerRef.current?.disconnect()
      observerRef.current = null
      if (!node || !enabled) return
      const measure = () => setListHeight(Math.ceil(node.getBoundingClientRect().height))
      measure()
      const observer = new ResizeObserver(measure)
      observer.observe(node)
      observerRef.current = observer
    },
    [enabled],
  )

  return { ref, maxHeight: enabled ? panelMaxHeight(listHeight, minimum) : undefined }
}
