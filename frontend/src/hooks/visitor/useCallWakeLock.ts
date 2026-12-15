import { useEffect } from 'react'

interface WakeLockSentinelLike {
  released: boolean
  release: () => Promise<void>
  addEventListener: (type: 'release', listener: () => void) => void
}

interface WakeLockLike {
  request: (type: 'screen') => Promise<WakeLockSentinelLike>
}

function getWakeLock(): WakeLockLike | null {
  if (typeof navigator === 'undefined') return null
  const candidate = (navigator as Navigator & { wakeLock?: WakeLockLike }).wakeLock
  return candidate && typeof candidate.request === 'function' ? candidate : null
}

/**
 * Mantiene encendida la pantalla del celular SOLO mientras `active` (la llamada): si se apaga, el navegador puede
 * pausar la página y cortar el audio. El navegador suelta el bloqueo al ocultar la pestaña, así que se vuelve a
 * pedir cuando reaparece. Al terminar la llamada se libera. Sin la API (o si la rechaza) no hace nada.
 */
export function useCallWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active) return undefined
    const wakeLock = getWakeLock()
    if (!wakeLock) return undefined

    let disposed = false
    let sentinel: WakeLockSentinelLike | null = null

    const acquire = async () => {
      if (disposed || document.visibilityState !== 'visible' || (sentinel && !sentinel.released)) return
      try {
        const acquired = await wakeLock.request('screen')
        if (disposed) {
          void acquired.release().catch(() => undefined)
          return
        }
        sentinel = acquired
        acquired.addEventListener('release', () => {
          if (sentinel === acquired) sentinel = null
        })
      } catch {
        // Rechazado (ahorro de batería, página oculta): se reintenta al volver a verse.
      }
    }

    const handleVisibility = () => {
      void acquire()
    }

    void acquire()
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      disposed = true
      document.removeEventListener('visibilitychange', handleVisibility)
      void sentinel?.release().catch(() => undefined)
      sentinel = null
    }
  }, [active])
}
