import { useCallback, useSyncExternalStore } from 'react'

export interface VisualViewportBox {
  /** Distancia (px) entre el borde superior de la ventana y el de la zona visible. */
  top: number
  /** Alto (px) de la zona visible: la ventana menos el teclado en pantalla. */
  height: number
}

/** Diferencia (px) mínima con la ventana para considerar que hay un teclado abierto. */
const KEYBOARD_THRESHOLD_PX = 80

function readBox(): string {
  const viewport = window.visualViewport
  if (!viewport) return ''
  // Con zoom de pellizco la zona visible también se achica: eso no es un teclado.
  if (viewport.scale > 1.01) return ''
  const covered = window.innerHeight - viewport.height - viewport.offsetTop
  if (covered < KEYBOARD_THRESHOLD_PX && viewport.offsetTop < 1) return ''
  return `${Math.round(viewport.offsetTop)},${Math.round(viewport.height)}`
}

function parseBox(snapshot: string): VisualViewportBox | null {
  if (snapshot === '') return null
  const [top, height] = snapshot.split(',').map(Number)
  return { top, height }
}

/**
 * Zona visible de la ventana cuando un teclado en pantalla la achica; `null` si no hay teclado.
 *
 * En celular el teclado tapa la parte baja SIN cambiar el alto del layout (ni `dvh`): un panel
 * fijo abajo queda detrás. Con esto una hoja se acota a lo que se ve y su pie sigue a mano.
 * `enabled` evita suscribirse mientras la hoja está cerrada.
 */
export function useVisualViewportBox(enabled: boolean): VisualViewportBox | null {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const viewport = window.visualViewport
      if (!enabled || !viewport) return () => undefined
      viewport.addEventListener('resize', onChange)
      viewport.addEventListener('scroll', onChange)
      return () => {
        viewport.removeEventListener('resize', onChange)
        viewport.removeEventListener('scroll', onChange)
      }
    },
    [enabled],
  )
  const getSnapshot = useCallback(() => (enabled ? readBox() : ''), [enabled])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, () => '')
  return parseBox(snapshot)
}
