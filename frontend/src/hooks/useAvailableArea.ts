import { useLayoutEffect, useState, type RefObject } from 'react'

export interface AvailableArea {
  /** Ancho del contenedor (px); 0 si aún no se pudo medir. */
  width: number
  /** Alto desde el inicio del contenedor hasta el borde inferior útil de la ventana (px). */
  height: number
}

interface UseAvailableAreaOptions {
  enabled: boolean
  /** Espacio fijo bajo el contenedor: separaciones y padding inferior del shell (px). */
  bottomReserve: number
  /** Elemento bajo el contenedor (p. ej. el pie) cuyo alto real también se descuenta. */
  reserveRef?: RefObject<HTMLElement | null>
  remeasureKey?: unknown
}

const UNMEASURED: AvailableArea = { width: 0, height: 0 }

/** Holgura (px) para no rozar el borde: evita el ciclo aparece/desaparece del scrollbar. */
export const AVAILABLE_HEIGHT_SLACK_PX = 2

/**
 * Mide el área que el contenedor puede ocupar: su ancho y el alto visible
 * desde su borde superior hasta el borde inferior de la ventana, descontando
 * `bottomReserve` y el alto real de `reserveRef`. Se recalcula con
 * ResizeObserver, al redimensionar la ventana y cuando cambia `remeasureKey`.
 * Mide antes de pintar (sin saltos).
 */
export function useAvailableArea(
  ref: RefObject<HTMLElement | null>,
  { enabled, bottomReserve, reserveRef, remeasureKey }: UseAvailableAreaOptions,
): AvailableArea {
  const [area, setArea] = useState<AvailableArea>(UNMEASURED)

  useLayoutEffect(() => {
    const element = ref.current
    if (!enabled || !element) return undefined

    const measure = () => {
      const width = element.clientWidth
      // Posición dentro del documento: no depende de cuánto se haya desplazado la página.
      const top = element.getBoundingClientRect().top + window.scrollY
      const reserve = bottomReserve + (reserveRef?.current?.offsetHeight ?? 0)
      const height = Math.max(0, Math.floor(window.innerHeight - top - reserve - AVAILABLE_HEIGHT_SLACK_PX))
      setArea((previous) => (previous.width === width && previous.height === height ? previous : { width, height }))
    }

    measure()
    window.addEventListener('resize', measure)
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
    observer?.observe(element)
    if (reserveRef?.current) observer?.observe(reserveRef.current)
    return () => {
      window.removeEventListener('resize', measure)
      observer?.disconnect()
    }
  }, [ref, reserveRef, enabled, bottomReserve, remeasureKey])

  return enabled ? area : UNMEASURED
}
