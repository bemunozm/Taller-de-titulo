import { useCallback, useSyncExternalStore } from 'react'

/**
 * Suscripción a una media query que se conoce al montar (p. ej. el ancho desde el que un diálogo deja de ser
 * hoja inferior). Con `null` no se suscribe y vale `false`; donde `matchMedia` no existe (pruebas, SSR) vale
 * `fallback`. Es aparte de `useMediaQuery` a propósito: las pruebas de las hojas sustituyen ese módulo solo con
 * `useIsDesktop`.
 */
export function useMatchMedia(query: string | null, fallback = true): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (query === null || typeof window.matchMedia !== 'function') return () => undefined
      const list = window.matchMedia(query)
      list.addEventListener('change', onChange)
      return () => list.removeEventListener('change', onChange)
    },
    [query],
  )
  const getSnapshot = useCallback(() => {
    if (query === null) return false
    return typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : fallback
  }, [query, fallback])

  return useSyncExternalStore(subscribe, getSnapshot, () => (query === null ? false : fallback))
}
