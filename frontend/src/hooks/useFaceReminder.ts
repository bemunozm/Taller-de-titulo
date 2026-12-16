import { useCallback } from 'react'
import { computeFaceReminder, type FaceReminder, type FaceReminderId } from '@/helpers/biometrics'
import { FACE_PROFILE_ROUTE } from '@/helpers/faceProfile'
import { useAuth } from '@/hooks/useAuth'
import { useBiometricState } from '@/hooks/useBiometrics'
import { useDismissedReminder } from '@/hooks/useDismissedReminder'
import { usePermissions } from '@/hooks/usePermissions'

interface UseFaceReminderOptions {
  /** La cuenta pertenece a una familia: sin ella solo se recuerda a quien ya empezó el registro. */
  invite: boolean
  /** Condición extra para consultar el estado (p. ej. que la tarjeta que lo muestra exista). Por defecto, sí. */
  enabled?: boolean
}

export interface FaceReminderState {
  /** El aviso que corresponde mostrar ahora, o `null` (sin permiso, sin dato, ya registrado o descartado). */
  reminder: FaceReminder | null
  /** Descarta ese aviso para esta persona en este navegador; solo la invitación se descarta. */
  dismiss: (id: FaceReminderId) => void
}

/**
 * El recordatorio de "Reconocimiento en el acceso" de los paneles de Inicio: consulta el estado biométrico solo si
 * la persona puede registrar su propio rostro y comparte el descarte entre paneles (mismas claves por persona).
 */
export function useFaceReminder({ invite, enabled = true }: UseFaceReminderOptions): FaceReminderState {
  const { data: user } = useAuth()
  const { hasPermission } = usePermissions()
  // Solo la invitación se descarta; "Revisa tu autorización" y "Termina tu registro" no (aunque haya un valor guardado).
  const [faceDismissed, dismissFace] = useDismissedReminder(user?.id, 'face')
  // Sin permiso (o sin la condición extra) no se consulta; sin dato no se recuerda nada.
  const biometrics = useBiometricState(enabled && hasPermission('biometrics.manage-own'))

  const dismissed: FaceReminderId[] = faceDismissed ? ['face'] : []
  const reminder = computeFaceReminder({ state: biometrics.data, dismissed, to: FACE_PROFILE_ROUTE, invite })

  const dismiss = useCallback(
    (id: FaceReminderId) => {
      if (id === 'face') dismissFace()
    },
    [dismissFace],
  )

  return { reminder, dismiss }
}
