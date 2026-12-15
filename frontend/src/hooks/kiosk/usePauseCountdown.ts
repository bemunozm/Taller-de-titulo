import { useEffect, useRef, useState } from 'react'

const SECOND_MS = 1_000

/**
 * Cuenta regresiva de una pausa: segundos que faltan hasta `endsAt` (ms desde epoch), `0` si no hay pausa.
 * Baja cada segundo; al llegar a cero llama a `onEnd` una vez para que quien la creó la limpie.
 */
export function usePauseCountdown(endsAt: number | null, onEnd: () => void): number {
  const [seconds, setSeconds] = useState(0)
  const onEndRef = useRef(onEnd)

  useEffect(() => {
    onEndRef.current = onEnd
  })

  useEffect(() => {
    if (endsAt === null) return undefined
    const update = (): boolean => {
      const left = Math.ceil((endsAt - Date.now()) / SECOND_MS)
      if (left <= 0) {
        setSeconds(0)
        onEndRef.current()
        return false
      }
      setSeconds(left)
      return true
    }
    if (!update()) return undefined
    const interval = setInterval(() => {
      if (!update()) clearInterval(interval)
    }, SECOND_MS)
    return () => clearInterval(interval)
  }, [endsAt])

  return endsAt === null ? 0 : seconds
}
