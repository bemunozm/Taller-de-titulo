import { useCallback, useSyncExternalStore } from 'react'

/** Desde aquí el shell usa la barra superior y las cámaras se muestran en layout de escritorio. */
export const DESKTOP_MEDIA_QUERY = '(min-width: 1024px)'

/**
 * Suscripción a una media query. `fallback` es lo que se asume donde
 * `matchMedia` no existe (pruebas, SSR).
 */
export function useMediaQuery(query: string, fallback: boolean): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof window.matchMedia !== 'function') return () => undefined
      const list = window.matchMedia(query)
      list.addEventListener('change', onChange)
      return () => list.removeEventListener('change', onChange)
    },
    [query],
  )

  const getSnapshot = useCallback(
    () => (typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : fallback),
    [query, fallback],
  )

  return useSyncExternalStore(subscribe, getSnapshot, () => fallback)
}

export function useIsDesktop(): boolean {
  return useMediaQuery(DESKTOP_MEDIA_QUERY, true)
}
