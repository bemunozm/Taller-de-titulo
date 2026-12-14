import { useMutation, useQueryClient } from '@tanstack/react-query'
import { acceptPrivacyPolicy, type AcceptedLegalVersions } from '@/api/AuthAPI'
import { ApiError } from '@/helpers/httpErrors'
import type { User } from '@/types/index'

/** Código con el que el backend responde 400 cuando las versiones enviadas ya no son las vigentes. */
export const LEGAL_VERSION_OUTDATED_CODE = 'LEGAL_VERSION_OUTDATED'

/** ¿El servidor rechazó las versiones por desactualizadas? Cualquier otro 400 es un error genérico. */
export function isLegalVersionOutdated(error: unknown): boolean {
  return error instanceof ApiError && error.status === 400 && error.code === LEGAL_VERSION_OUTDATED_CODE
}

/** El servidor rechazó las versiones (400 `LEGAL_VERSION_OUTDATED`): la política o los términos cambiaron desde que se cargó la sesión. */
export const POLICY_CHANGED_MESSAGE =
  'La política de privacidad o las condiciones de uso se actualizaron mientras las leías. Ya cargamos las versiones vigentes: revísalas y acéptalas de nuevo.'

interface UseAcceptPrivacyPolicyOptions {
  /** La aceptación ya quedó guardada y la caché de la sesión ya la refleja. */
  onAccepted: () => void
  /** El servidor dijo que esas versiones ya no son las vigentes (se relee la sesión). */
  onVersionChanged: () => void
}

/**
 * Acepta la política vigente y los términos de uso vigentes juntos, con `POST /auth/onboarding/accept-privacy`
 * (no completa el asistente). Al éxito actualiza el usuario de sesión en la caché, igual que el paso "Privacidad",
 * y lo confirma en segundo plano.
 */
export function useAcceptPrivacyPolicy(versions: AcceptedLegalVersions, { onAccepted, onVersionChanged }: UseAcceptPrivacyPolicyOptions) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: () => acceptPrivacyPolicy(versions),
    onSuccess: () => {
      const acceptedAt = new Date().toISOString()
      queryClient.setQueryData<User | undefined>(['user'], (current) =>
        current
          ? {
              ...current,
              privacyPolicyAcceptedVersion: versions.privacy,
              privacyPolicyAcceptedAt: acceptedAt,
              ...(versions.terms === undefined ? {} : { termsAcceptedVersion: versions.terms, termsAcceptedAt: acceptedAt }),
            }
          : current,
      )
      void queryClient.invalidateQueries({ queryKey: ['user'] })
      onAccepted()
    },
    onError: (error) => {
      if (isLegalVersionOutdated(error)) {
        void queryClient.invalidateQueries({ queryKey: ['user'] })
        onVersionChanged()
      }
    },
  })
}
