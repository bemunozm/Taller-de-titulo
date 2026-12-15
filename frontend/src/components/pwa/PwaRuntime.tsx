import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { isKioskRoute } from '@/helpers/kiosk'
import { normalizeAppPath } from '@/helpers/pushNavigation'
import { useAppBadge } from '@/hooks/useAppBadge'
import { useAuth } from '@/hooks/useAuth'
import { PUSH_CONFIG_KEY, PUSH_DEVICES_PREFIX, PUSH_LOCAL_KEY } from '@/hooks/pushQueryKeys'
import {
  NAVIGATE_MESSAGE,
  SUBSCRIPTION_CHANGED_MESSAGE,
  canUseServiceWorker,
  getBrowserPermission,
  getCurrentSubscription,
  registerAppServiceWorker,
} from '@/services/pushClient'
import { getPushConfig } from '@/api/PushAPI'
import { syncThisDevice } from '@/services/pushDeviceSession'
import { PushInvitation } from './PushInvitation'

/** Espera tras terminar de cargar la página antes de registrar el service worker: no compite con el arranque. */
const REGISTER_DELAY_MS = 1500

/**
 * Todo lo "app instalada" que corre una vez por apertura, sin dibujar nada propio salvo la
 * invitación a activar avisos. No se monta en el kiosko (tiene su propio service worker y no es una
 * sesión humana). Se ocupa de:
 * - registrar el service worker de avisos, sin bloquear el arranque;
 * - llevar la app a la ruta de un aviso cuando la persona lo toca con la app abierta;
 * - mantener vivo este equipo en el servidor (y pasarlo a la persona nueva si entró otra cuenta);
 * - la insignia con el número de avisos sin leer en el icono de la app.
 */
export function PwaRuntime() {
  const { pathname } = useLocation()
  if (isKioskRoute(pathname)) return null
  return <PwaRuntimeActive />
}

function PwaRuntimeActive() {
  const { data: user } = useAuth()
  const userId = user?.id
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  // Registro del service worker, ya cargada la página y con sesión.
  useEffect(() => {
    if (!userId || !canUseServiceWorker()) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const register = () => {
      timer = setTimeout(() => void registerAppServiceWorker(), REGISTER_DELAY_MS)
    }
    if (document.readyState === 'complete') register()
    else window.addEventListener('load', register, { once: true })
    return () => {
      window.removeEventListener('load', register)
      clearTimeout(timer)
    }
  }, [userId])

  // Mensajes del service worker: ir a la ruta de un aviso, o registrar de nuevo el equipo.
  useEffect(() => {
    if (!canUseServiceWorker()) return
    const onMessage = (event: MessageEvent<unknown>) => {
      const data = event.data
      if (typeof data !== 'object' || data === null) return
      const { type, path } = data as { type?: unknown; path?: unknown }
      if (type === NAVIGATE_MESSAGE) {
        const target = normalizeAppPath(path)
        if (target) {
          void navigate(target)
          // El service worker espera esta respuesta: sin ella recarga la página por su cuenta.
          event.ports[0]?.postMessage('ok')
        }
      } else if (type === SUBSCRIPTION_CHANGED_MESSAGE && userId) {
        void syncThisDevice()
          .catch(() => undefined)
          .finally(() => {
            void queryClient.invalidateQueries({ queryKey: PUSH_LOCAL_KEY })
            void queryClient.invalidateQueries({ queryKey: PUSH_DEVICES_PREFIX })
          })
      }
    }
    const container = navigator.serviceWorker
    container.addEventListener('message', onMessage)
    return () => container.removeEventListener('message', onMessage)
  }, [navigate, queryClient, userId])

  // Cada apertura: si este navegador ya tiene avisos activados, se avisa al servidor (mantiene viva la
  // actividad del equipo y lo pasa a la persona actual si cambió la cuenta). Una vez por persona y apertura.
  const syncedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!userId || syncedFor.current === userId) return
    syncedFor.current = userId
    // El alta es idempotente: no hace falta cancelarla si el componente se desmonta a medio camino.
    void (async () => {
      try {
        if (getBrowserPermission() !== 'granted' || !(await getCurrentSubscription())) return
        const config = await queryClient.fetchQuery({ queryKey: PUSH_CONFIG_KEY, queryFn: getPushConfig, staleTime: 10 * 60_000 })
        if (!config.enabled) return
        await syncThisDevice()
        void queryClient.invalidateQueries({ queryKey: PUSH_DEVICES_PREFIX })
        void queryClient.invalidateQueries({ queryKey: PUSH_LOCAL_KEY })
      } catch {
        // Sin red o el servidor no respondió: la próxima apertura lo vuelve a intentar.
      }
    })()
  }, [userId, queryClient])

  useAppBadge()

  return userId ? <PushInvitation /> : null
}
