import { useCallback, useEffect, useState } from 'react'
import { ONBOARDING_PATH, needsOnboarding } from '@/helpers/homePath'
import { useAuth } from '@/hooks/useAuth'
import {
  INVITATION_DELAY_MS,
  readInvitationState,
  recordAppVisit,
  recordDismissal,
  shouldInvite,
} from '@/helpers/pushInvitation'
import type { PushChannelStatus } from '@/hooks/usePushChannel'

/**
 * Rutas donde no se interrumpe: ya hay una invitación en la propia pantalla (el paso "Instala Vigilia y activa
 * los permisos" del asistente de bienvenida, o "Avisos" del perfil), o no hay sesión.
 */
function isQuietRoute(pathname: string): boolean {
  return (
    pathname === '/' ||
    pathname.startsWith('/auth') ||
    pathname.startsWith('/profile/notifications') ||
    pathname === ONBOARDING_PATH ||
    pathname.startsWith(`${ONBOARDING_PATH}/`)
  )
}

/** Hay un diálogo abierto (p. ej. una visita esperando respuesta): no se pone otra hoja encima. */
function hasOpenDialog(): boolean {
  return document.querySelector('[role="dialog"], [role="alertdialog"]') !== null
}

interface PushInvitationControls {
  /** La invitación se decidió mostrar. Quien la dibuja decide además si sigue teniendo sentido (p. ej. tras activar). */
  open: boolean
  /** "Ahora no" o cerrar la hoja: no se vuelve a invitar por un tiempo. */
  dismiss: () => void
  /** Cierra sin contar como rechazo (p. ej. ya activó los avisos). */
  close: () => void
}

/**
 * Cuándo mostrar la invitación propia a activar los avisos con Vigilia cerrada: nunca al cargar.
 * Cuenta una apertura de la app por sesión, espera a la segunda, deja pasar unos segundos dentro
 * de la app ya con sesión, y no aparece sobre otro diálogo ni mientras el equipo no pueda
 * (o no necesite) activar nada. "Ahora no" la pospone por semanas.
 */
export function usePushInvitation(status: PushChannelStatus, pathname: string): PushInvitationControls {
  const { data: user } = useAuth()
  const userId = user?.id
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (userId) recordAppVisit()
  }, [userId])

  // Mientras la configuración guiada esté pendiente no se interrumpe en ninguna ruta: el asistente ya ofrece los
  // avisos en su propio paso, y la persona decide ahí (si dijo "ahora no", `recordDismissal` ya la pospuso).
  const suppressed = isQuietRoute(pathname) || needsOnboarding(user)
  const eligible = Boolean(userId) && (status === 'ready' || status === 'ios-install') && !suppressed

  useEffect(() => {
    if (!eligible) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = () => {
      if (!shouldInvite(readInvitationState(), Date.now())) return
      if (hasOpenDialog()) {
        timer = setTimeout(check, INVITATION_DELAY_MS)
        return
      }
      setOpen(true)
    }
    timer = setTimeout(check, INVITATION_DELAY_MS)
    return () => clearTimeout(timer)
  }, [eligible])

  const dismiss = useCallback(() => {
    recordDismissal()
    setOpen(false)
  }, [])
  const close = useCallback(() => setOpen(false), [])

  // Una hoja que ya estaba abierta tampoco se queda encima del asistente si la persona llega a él.
  return { open: open && !suppressed, dismiss, close }
}
