import { useEffect, useState } from 'react'

/** La hora actual, refrescada cada `intervalMs` (un minuto por defecto). */
export function useNow(intervalMs: number = 60_000): Date {
  const [now, setNow] = useState(() => new Date())

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), intervalMs)
    return () => window.clearInterval(timer)
  }, [intervalMs])

  return now
}
