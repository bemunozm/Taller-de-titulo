import { useCallback, useMemo, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { belongsToHousehold } from '@/helpers/belongsToHousehold'
import { computePendingActions, isInviteSnoozed, snoozeInvite, type PendingAction } from '@/helpers/pendingActions'
import { useAuth } from '@/hooks/useAuth'
import { useBiometricState } from '@/hooks/useBiometrics'
import { useDismissedReminder } from '@/hooks/useDismissedReminder'
import { usePermissions } from '@/hooks/usePermissions'

export interface PendingActionsState {
  /** Del más al menos prioritario; vacío si no hay nada que resolver (o aún no hay datos). */
  actions: PendingAction[]
  /** "Ahora no" de la invitación: se recuerda ~30 días en este navegador. */
  snoozeInvitation: () => void
}

/**
 * Lo que esta persona tiene pendiente, para el banner del armazón. Reutiliza la caché del estado biométrico
 * (la misma de Mi perfil e Inicio) y solo la consulta si puede registrar su propio rostro.
 */
export function usePendingActions(): PendingActionsState {
  const { data: user } = useAuth()
  const { hasPermission } = usePermissions()
  const location = useLocation()
  const biometrics = useBiometricState(user != null && hasPermission('biometrics.manage-own'))
  // Quien descartó la tarjeta de invitación de Inicio tampoco quiere verla aquí.
  const [faceCardDismissed] = useDismissedReminder(user?.id, 'face')
  const [snoozeTick, setSnoozeTick] = useState(0)

  const inviteSnoozed = useMemo(
    () => faceCardDismissed || (user ? isInviteSnoozed(user.id) : false),
    // `snoozeTick` fuerza leer de nuevo el almacenamiento después de "Ahora no".
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [faceCardDismissed, user, snoozeTick],
  )

  const actions = useMemo(
    () =>
      computePendingActions({
        user,
        biometrics: biometrics.data,
        invite: belongsToHousehold(user),
        inviteSnoozed,
        location: { pathname: location.pathname, search: location.search, hash: location.hash },
      }),
    [user, biometrics.data, inviteSnoozed, location.pathname, location.search, location.hash],
  )

  const snoozeInvitation = useCallback(() => {
    if (!user) return
    snoozeInvite(user.id)
    setSnoozeTick((tick) => tick + 1)
  }, [user])

  return { actions, snoozeInvitation }
}
