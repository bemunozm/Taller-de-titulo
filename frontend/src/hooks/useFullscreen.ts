import { useCallback, useEffect, useState, type RefObject } from 'react'

/** Safari de iPhone no ofrece `requestFullscreen` en elementos; solo en `<video>`. */
type WebkitVideoElement = HTMLVideoElement & { webkitEnterFullscreen?: () => void }

export function supportsFullscreen(): boolean {
  if (typeof document === 'undefined') return false
  return (
    typeof document.documentElement.requestFullscreen === 'function' ||
    typeof (document.createElement('video') as WebkitVideoElement).webkitEnterFullscreen === 'function'
  )
}

interface FullscreenControls {
  isFullscreen: boolean
  canFullscreen: boolean
  toggle: () => void
}

/**
 * Pantalla completa del contenedor (no solo del `<video>`, para conservar
 * nuestros controles). Donde no existe esa API, cae al modo nativo del video.
 */
export function useFullscreen(
  containerRef: RefObject<HTMLElement | null>,
  videoRef: RefObject<HTMLVideoElement | null>,
): FullscreenControls {
  const [isFullscreen, setIsFullscreen] = useState(false)

  useEffect(() => {
    const sync = () => {
      const container = containerRef.current
      setIsFullscreen(container !== null && document.fullscreenElement === container)
    }
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [containerRef])

  const toggle = useCallback(() => {
    const container = containerRef.current
    if (!container) return

    if (document.fullscreenElement === container) {
      void document.exitFullscreen?.()
      return
    }

    if (typeof container.requestFullscreen === 'function') {
      // El navegador puede negarla (sin gesto del usuario, política del iframe): no hay nada que hacer.
      Promise.resolve(container.requestFullscreen()).catch(() => undefined)
      return
    }

    ;(videoRef.current as WebkitVideoElement | null)?.webkitEnterFullscreen?.()
  }, [containerRef, videoRef])

  return { isFullscreen, canFullscreen: supportsFullscreen(), toggle }
}
