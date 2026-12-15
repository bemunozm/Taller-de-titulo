import { useEffect, useRef, useState, type RefObject } from 'react'

/** Fuera de pantalla este tiempo antes de soltar la conexión (un scroll rápido no desconecta). */
export const GATE_PAUSE_DELAY_MS = 1200
/** Visible este tiempo antes de reconectar. */
export const GATE_RESUME_DELAY_MS = 250

/**
 * `true` mientras el elemento está en pantalla y la pestaña visible. Con
 * `enabled = false` siempre es `true` (sin pausa automática).
 *
 * La primera lectura del observador se aplica sin demora; los cambios
 * posteriores pasan por una histéresis corta para no conectar/desconectar en
 * cada gesto de scroll.
 */
export function useViewportGate(ref: RefObject<Element | null>, enabled: boolean): boolean {
  const supportsObserver = typeof IntersectionObserver !== 'undefined'
  const [active, setActive] = useState(() => !enabled || !supportsObserver)
  const activeRef = useRef(active)

  useEffect(() => {
    const commit = (next: boolean) => {
      activeRef.current = next
      setActive(next)
    }

    if (!enabled) {
      commit(true)
      return
    }

    const element = ref.current
    if (!element) return

    let intersecting = !supportsObserver
    let observed = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const evaluate = (immediate: boolean) => {
      clearTimeout(timer)
      const wanted = intersecting && document.visibilityState !== 'hidden'
      if (wanted === activeRef.current) return

      if (immediate) {
        commit(wanted)
        return
      }
      timer = setTimeout(() => commit(wanted), wanted ? GATE_RESUME_DELAY_MS : GATE_PAUSE_DELAY_MS)
    }

    let observer: IntersectionObserver | undefined
    if (supportsObserver) {
      observer = new IntersectionObserver((entries) => {
        const latest = entries[entries.length - 1]
        if (!latest) return
        intersecting = latest.isIntersecting
        evaluate(!observed)
        observed = true
      })
      observer.observe(element)
    }

    const handleVisibilityChange = () => evaluate(false)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    if (!supportsObserver) evaluate(false)

    return () => {
      clearTimeout(timer)
      observer?.disconnect()
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [enabled, ref, supportsObserver])

  return active
}
