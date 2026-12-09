import { useCallback, useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { getUser } from '@/api/AuthAPI'
import { useAuth } from '@/hooks/useAuth'
import { isKioskRoute } from '@/helpers/kiosk'
import { ApiError } from '@/helpers/httpErrors'
import { notificationPanel } from '@/components/notifications/responseDialogStore'
import { showNotificationToast } from '@/services/notificationToast'
import { shouldToastNotification } from '@/helpers/notifications'
import { startNotificationsRealtime } from '@/services/notificationsRealtime'
import { webSocketService } from '@/services/WebSocketService'

/** 401: no hay sesión (venció o la revocaron). Un 403 es de permisos, no de sesión. */
function isSessionGone(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401
}

/**
 * La sesión terminó sin que la persona cerrara sesión: se da de baja ESTE equipo de los avisos con la
 * app cerrada (por prueba de posesión, sin sesión) para que no sigan llegando a nombre de quien ya no
 * está. Carga perezosa y sin esperar: nunca retrasa la redirección al inicio de sesión.
 */
function releaseDeviceInBackground(): void {
  void import('@/services/pushDeviceSession')
    .then((session) => session.releaseDeviceAfterSessionEnded())
    .catch(() => undefined)
}

/** Revalida por HTTP que la sesión siga siendo de `userId` (actualiza el caché `['user']`). */
async function isSessionOwnedBy(queryClient: QueryClient, userId: string): Promise<boolean> {
  try {
    const current = await queryClient.fetchQuery({ queryKey: ['user'], queryFn: getUser, staleTime: 0 })
    return current.id === userId
  } catch {
    return false
  }
}

/**
 * Único dueño del socket de la sesión humana (`webSocketService`): conecta
 * cuando hay un usuario autenticado, desconecta sin sesión (logout, sesión
 * caída) y en el kiosko, y reconecta tras un nuevo login. También es el único
 * suscriptor de los eventos de avisos: mantiene al día la caché del centro de
 * avisos y muestra el aviso flotante de los informativos, una sola vez por
 * evento. Los avisos con la app cerrada los maneja el service worker.
 */
export function RealtimeConnection() {
  const { pathname } = useLocation()
  // El kiosko es un dispositivo público: ahí ni se consulta la sesión humana.
  return isKioskRoute(pathname) ? <RealtimeOff /> : <SessionRealtimeConnection />
}

function RealtimeOff() {
  useEffect(() => {
    webSocketService.disconnect()
  }, [])
  return null
}

function SessionRealtimeConnection() {
  const queryClient = useQueryClient()
  const { data: user, error, isError } = useAuth()
  const sessionUserId = user && !isError ? user.id : undefined
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const navigateRef = useRef(navigate)
  const pathnameRef = useRef(pathname)
  useEffect(() => {
    navigateRef.current = navigate
    pathnameRef.current = pathname
  })

  // Una sola baja por sesión terminada, venga del 401 al leer el usuario o del cierre del socket.
  const releasedRef = useRef(false)
  const releaseOnce = useCallback(() => {
    if (releasedRef.current) return
    releasedRef.current = true
    releaseDeviceInBackground()
  }, [])

  const sessionGone = isError && isSessionGone(error)
  useEffect(() => {
    if (sessionUserId !== undefined) {
      releasedRef.current = false
    } else if (sessionGone) {
      releaseOnce()
    }
  }, [sessionUserId, sessionGone, releaseOnce])

  useEffect(() => {
    if (sessionUserId === undefined) {
      return
    }
    return webSocketService.onStatusChange(() => {
      if (webSocketService.getStatus() === 'session-ended') releaseOnce()
    })
  }, [sessionUserId, releaseOnce])

  useEffect(() => {
    if (sessionUserId === undefined) {
      webSocketService.disconnect()
      return
    }
    webSocketService.connect({
      userId: sessionUserId,
      verifySession: () => isSessionOwnedBy(queryClient, sessionUserId),
    })
  }, [sessionUserId, queryClient])

  useEffect(() => {
    if (sessionUserId === undefined) {
      return
    }
    return startNotificationsRealtime({
      queryClient,
      userId: sessionUserId,
      onNewItem: (item) => {
        const lookingAtList = pathnameRef.current.startsWith('/notifications') || notificationPanel.isOpen()
        if (!shouldToastNotification(item, lookingAtList)) return
        showNotificationToast(item, (opened) => navigateRef.current(`/notifications?item=${encodeURIComponent(opened.id)}`))
      },
    })
  }, [sessionUserId, queryClient])

  return null
}
