import { useCallback, useEffect, useRef, useState, type RefCallback } from 'react'

/** Una ventana muy baja no puede dejar el panel sin sitio para sus acciones. */
export const MIN_PANEL_HEIGHT_PX = 420

/** Aire que el panel pegado deja arriba (`top-6`) y abajo de la ventana. */
export const PANEL_VIEWPORT_MARGIN_PX = 48

/** Alto que el panel puede ocupar dentro de la ventana, nunca menos que el mínimo. */
export function viewportPanelHeight(viewportHeight: number, minimum = MIN_PANEL_HEIGHT_PX): number {
  return Math.max(viewportHeight - PANEL_VIEWPORT_MARGIN_PX, minimum)
}

/**
 * Alto máximo del panel: el mayor entre el de la lista y el que cabe en la ventana. Así una lista corta
 * (Familias, Usuarios) no encoge el panel y las tres vistas dan el mismo espacio. `undefined` mientras no se mide.
 */
export function panelMaxHeight(listHeight: number | null, viewportHeight: number, minimum = MIN_PANEL_HEIGHT_PX): number | undefined {
  return listHeight === null ? undefined : Math.max(listHeight, viewportPanelHeight(viewportHeight, minimum))
}

interface MatchedHeight {
  /** Ref del contenedor de la lista. */
  ref: RefCallback<HTMLElement>
  /** Alto máximo (px) del panel lateral; `undefined` hasta que se mide o fuera de escritorio. */
  maxHeight: number | undefined
}

/**
 * Mide la altura real de la lista (con ResizeObserver) y la de la ventana para acotar el panel lateral.
 * Solo se mide en escritorio (`enabled`): en celular el detalle es una página completa.
 */
export function useMatchedHeight(enabled: boolean, minimum = MIN_PANEL_HEIGHT_PX): MatchedHeight {
  const [listHeight, setListHeight] = useState<number | null>(null)
  const [viewportHeight, setViewportHeight] = useState(() => window.innerHeight)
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

  useEffect(() => {
    if (!enabled) return
    const onResize = () => setViewportHeight(window.innerHeight)
    onResize()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [enabled])

  return { ref, maxHeight: enabled ? panelMaxHeight(listHeight, viewportHeight, minimum) : undefined }
}
