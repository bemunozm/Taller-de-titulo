import { useEffect, useSyncExternalStore } from 'react'

/**
 * Cuántas tarjetas de solicitud de llegada (`ArrivalRequestCard`) están
 * montadas. Mientras haya una, ella atiende las solicitudes y el diálogo global
 * de aprobación se aparta para no mostrar la misma solicitud dos veces.
 */
let mountedCards = 0
const listeners = new Set<() => void>()

function notify(): void {
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** La tarjeta se declara presente mientras esté montada. */
export function useRegisterArrivalCard(): void {
  useEffect(() => {
    mountedCards += 1
    notify()
    return () => {
      mountedCards -= 1
      notify()
    }
  }, [])
}

export function useIsArrivalCardMounted(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => mountedCards > 0,
    () => false,
  )
}
