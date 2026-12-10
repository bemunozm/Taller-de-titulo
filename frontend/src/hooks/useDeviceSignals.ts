import { useMemo } from 'react'
import type { DeviceSignals } from '@/helpers/onboarding'
import { useInstallPrompt } from '@/hooks/useInstallPrompt'
import { usePushChannel, type PushChannelStatus } from '@/hooks/usePushChannel'

/**
 * Traduce el estado de los avisos del equipo a lo que el onboarding necesita:
 * - `active`: este equipo ya recibe avisos;
 * - `pending`: se pueden lograr (activar, desbloquear o instalar primero en iPhone);
 * - `unavailable`: este equipo no puede o el servidor no los ofrece: no es un pendiente de la persona;
 * - `undefined`: todavía se averigua.
 */
export function deriveNotificationSignal(status: PushChannelStatus): DeviceSignals['notifications'] {
  switch (status) {
    case 'active':
      return 'active'
    case 'ready':
    case 'blocked':
    case 'ios-install':
      return 'pending'
    case 'disabled':
    case 'unsupported':
    case 'unavailable':
      return 'unavailable'
    case 'loading':
      return undefined
  }
}

/** Lo que el navegador dice de este equipo, leído en vivo: nunca se guarda ni se supone. */
export function useDeviceSignals(): DeviceSignals {
  const install = useInstallPrompt()
  const channel = usePushChannel()
  const notifications = deriveNotificationSignal(channel.status)
  const installed = install.isInstalled
  return useMemo(() => ({ installed, notifications }), [installed, notifications])
}
