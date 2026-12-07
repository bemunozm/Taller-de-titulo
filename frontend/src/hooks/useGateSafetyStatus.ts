import { focusManager, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { getGateSafetyStatus, type GateSafetyStatus } from '@/api/GateSafetyAPI'

/** Un solo intervalo para toda la app: el límite del servidor es por usuario. */
export const GATE_SAFETY_POLL_MS = 3000
export const GATE_SAFETY_STATUS_KEY = ['gate-safety', 'status'] as const
/** Fallos seguidos (con un estado ya conocido) tras los cuales se avisa "sin señal". */
export const GATE_SAFETY_FAILURES_BEFORE_NO_SIGNAL = 3

interface Poller {
  consumers: number
  timer: ReturnType<typeof setInterval>
}

const pollers = new WeakMap<QueryClient, Poller>()
/** Fallos seguidos por cliente (react-query reinicia su contador en cada solicitud). */
const failureStreaks = new WeakMap<QueryClient, number>()

async function fetchTracked(client: QueryClient): Promise<GateSafetyStatus> {
  try {
    const status = await getGateSafetyStatus()
    failureStreaks.set(client, 0)
    return status
  } catch (error) {
    failureStreaks.set(client, (failureStreaks.get(client) ?? 0) + 1)
    throw error
  }
}

/**
 * Cuenta consumidores activos por cliente: el primero arranca el único intervalo y el
 * último lo apaga. Cada tick pide la consulta compartida (una sola solicitud, sin
 * importar cuántos componentes la usen) y solo si la pestaña está visible.
 */
function acquirePoller(client: QueryClient): () => void {
  const existing = pollers.get(client)
  if (existing) {
    existing.consumers += 1
  } else {
    const timer = setInterval(() => {
      if (!focusManager.isFocused()) return
      void client.refetchQueries({ queryKey: GATE_SAFETY_STATUS_KEY, type: 'active' })
    }, GATE_SAFETY_POLL_MS)
    pollers.set(client, { consumers: 1, timer })
  }
  return () => {
    const poller = pollers.get(client)
    if (!poller) return
    poller.consumers -= 1
    if (poller.consumers <= 0) {
      clearInterval(poller.timer)
      pollers.delete(client)
    }
  }
}

/**
 * Estado de la puerta peatonal junto al portón. Todos los consumidores comparten una
 * misma consulta y un único intervalo de 3 s, que corre solo mientras algún consumidor
 * está `enabled` y la pestaña es visible.
 *
 * Es informativo y nunca bloquea nada: mientras carga, o si fallan las primeras
 * solicitudes, vale `not-configured`. Un fallo suelto conserva el último estado conocido;
 * tras 3 seguidos, si ya había uno distinto de `not-configured`, pasa a `no-signal`.
 */
export function useGateSafetyStatus({ enabled }: { enabled: boolean }): GateSafetyStatus {
  const client = useQueryClient()
  const query = useQuery({
    queryKey: GATE_SAFETY_STATUS_KEY,
    queryFn: () => fetchTracked(client),
    enabled,
    retry: false,
    // Evita que cada consumidor que se monta dispare su propia solicitud.
    staleTime: GATE_SAFETY_POLL_MS / 2,
  })

  useEffect(() => (enabled ? acquirePoller(client) : undefined), [enabled, client])

  // Leer `errorUpdatedAt` suscribe el render a cada fallo, no solo al primero.
  void query.errorUpdatedAt
  if (!enabled || query.data === undefined) return 'not-configured'
  const failures = failureStreaks.get(client) ?? 0
  if (query.data !== 'not-configured' && failures >= GATE_SAFETY_FAILURES_BEFORE_NO_SIGNAL) return 'no-signal'
  return query.data
}
