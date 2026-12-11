import { useMutation, useQueryClient } from '@tanstack/react-query'
import { acceptPrivacyPolicy } from '@/api/AuthAPI'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import type { User } from '@/types/index'

/** El servidor rechazó la versión (400): la política cambió desde que se cargó la sesión. */
export const POLICY_CHANGED_MESSAGE =
  'La política de privacidad se actualizó mientras la leías. Ya cargamos la versión vigente: revísala y acéptala de nuevo.'

interface UseAcceptPrivacyPolicyOptions {
  /** La aceptación ya quedó guardada y la caché de la sesión ya la refleja. */
  onAccepted: () => void
  /** El servidor dijo que esa versión ya no es la vigente (se relee la sesión). */
  onVersionChanged: () => void
}

/**
 * Acepta la política vigente con `POST /auth/onboarding/accept-privacy` (no completa el asistente). Al éxito
 * actualiza el usuario de sesión en la caché, igual que el paso "Privacidad", y lo confirma en segundo plano.
 */
export function useAcceptPrivacyPolicy(version: string, { onAccepted, onVersionChanged }: UseAcceptPrivacyPolicyOptions) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: () => acceptPrivacyPolicy(version),
    onSuccess: () => {
      queryClient.setQueryData<User | undefined>(['user'], (current) =>
        current ? { ...current, privacyPolicyAcceptedVersion: version, privacyPolicyAcceptedAt: new Date().toISOString() } : current,
      )
      void queryClient.invalidateQueries({ queryKey: ['user'] })
      onAccepted()
    },
    onError: (error) => {
      if (getApiErrorStatus(error) === 400) {
        void queryClient.invalidateQueries({ queryKey: ['user'] })
        onVersionChanged()
      }
    },
  })
}
