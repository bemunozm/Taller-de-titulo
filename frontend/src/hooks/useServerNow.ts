import { useEffect, useState } from 'react'
import { serverNowMs, subscribeServerClock } from '@/helpers/serverClock'

/**
 * La hora actual según el servidor, refrescada cada `intervalMs`. Es el reloj de toda cuenta regresiva
 * de avisos; también se actualiza al instante cuando llega el primer desfase del servidor.
 */
export function useServerNow(intervalMs: number = 60_000): Date {
  const [now, setNow] = useState(() => new Date(serverNowMs()))

  useEffect(() => {
    const tick = () => setNow(new Date(serverNowMs()))
    tick()
    const timer = window.setInterval(tick, intervalMs)
    const unsubscribe = subscribeServerClock(tick)
    return () => {
      window.clearInterval(timer)
      unsubscribe()
    }
  }, [intervalMs])

  return now
}
