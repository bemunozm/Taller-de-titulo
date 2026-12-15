import { useCallback, useState } from 'react'
import { dismissReminder, isReminderDismissed, type OnboardingReminderId } from '@/helpers/onboarding'

/** Recordatorio descartado por esta persona en este navegador. Sin sesión (`userId` vacío) nunca se da por descartado. */
export function useDismissedReminder(userId: string | undefined, id: OnboardingReminderId): [dismissed: boolean, dismiss: () => void] {
  // Se guarda quién lo descartó: si cambia la persona de la sesión, se vuelve a leer su propio valor.
  const [session, setSession] = useState<{ userId: string | undefined; dismissed: boolean }>(() => ({
    userId,
    dismissed: userId ? isReminderDismissed(userId, id) : false,
  }))
  const dismissed = session.userId === userId ? session.dismissed : userId ? isReminderDismissed(userId, id) : false

  const dismiss = useCallback(() => {
    if (!userId) return
    dismissReminder(userId, id)
    setSession({ userId, dismissed: true })
  }, [userId, id])

  return [dismissed, dismiss]
}
