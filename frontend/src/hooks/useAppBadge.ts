import { useEffect } from 'react'
import { isRunningStandalone } from '@/helpers/pushPlatform'
import { useAuth } from '@/hooks/useAuth'
import { useNotificationSummary } from '@/hooks/useNotifications'

export function supportsAppBadge(): boolean {
  return typeof navigator !== 'undefined' && 'setAppBadge' in navigator
}

/** Pone o quita el número en el icono de la app. Nunca lanza: donde no hay soporte, no pasa nada. */
export async function applyAppBadge(count: number): Promise<void> {
  if (!supportsAppBadge()) return
  try {
    if (count > 0) await navigator.setAppBadge(count)
    else await navigator.clearAppBadge()
  } catch {
    // El sistema puede negar la insignia (p. ej. sin permiso de avisos en iPhone): se ignora.
  }
}

/**
 * Insignia con el número de avisos sin leer en el icono de la app instalada. Lee los contadores
 * reales que ya mantiene la bandeja de avisos (`useNotificationSummary`: misma consulta que la
 * campana, que además se actualiza sola con el socket), así que no hace llamadas propias.
 * Solo actúa si el navegador soporta la Badging API y Vigilia corre como app instalada.
 */
export function useAppBadge(): void {
  const { data: user } = useAuth()
  const userId = user?.id
  const { unread, isLoading, isError } = useNotificationSummary()
  const active = Boolean(userId) && supportsAppBadge() && isRunningStandalone()
  const ready = active && !isLoading && !isError

  useEffect(() => {
    if (ready) void applyAppBadge(unread)
  }, [ready, unread])

  // Sin sesión (cerró sesión) no debe quedar el número de la persona anterior en el icono.
  useEffect(() => {
    if (!userId) void applyAppBadge(0)
  }, [userId])
}
