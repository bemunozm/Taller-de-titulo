import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  BIOMETRIC_USERS_PAGE_SIZE,
  deleteBiometricEnrollment,
  getBiometricState,
  grantBiometricConsent,
  listBiometricUsers,
  revokeBiometricConsent,
  revokeBiometricConsentForUser,
} from '@/api/BiometricsAPI'
import type { BiometricState, GrantConsentPayload, RevokeBiometricForUserInput } from '@/types/biometrics'

/** Raíz de la caché del registro del rostro (propia: no cuelga de `['family']` ni de `['users']`). */
export const BIOMETRICS_KEY = ['biometrics'] as const
export const BIOMETRIC_STATE_KEY = [...BIOMETRICS_KEY, 'me'] as const
export const biometricUsersKey = (page: number, limit: number) => [...BIOMETRICS_KEY, 'users', page, limit] as const

/** El estado de quien tiene la sesión (`GET /biometrics/me`). */
export function useBiometricState(enabled = true) {
  return useQuery({
    queryKey: BIOMETRIC_STATE_KEY,
    queryFn: ({ signal }) => getBiometricState(signal),
    enabled,
    retry: false,
    staleTime: 30_000,
  })
}

/**
 * Otorgar y revocar el consentimiento y borrar una toma. Cada una guarda en la caché el estado que devuelve el
 * servidor (la fuente de verdad: no se recalcula nada en el cliente), así las pantallas se actualizan sin otra lectura.
 */
export function useBiometricMutations() {
  const queryClient = useQueryClient()
  const store = (state: BiometricState) => {
    queryClient.setQueryData(BIOMETRIC_STATE_KEY, state)
  }

  const grantConsent = useMutation({
    mutationFn: (payload: GrantConsentPayload) => grantBiometricConsent(payload),
    onSuccess: store,
  })
  const revokeConsent = useMutation({
    mutationFn: () => revokeBiometricConsent(),
    onSuccess: store,
  })
  const deleteEnrollment = useMutation({
    mutationFn: (enrollmentId: string) => deleteBiometricEnrollment(enrollmentId),
    onSuccess: store,
    // Un 404 es que la toma ya no está (otra pestaña la borró): se vuelve a leer el estado real.
    onError: () => void queryClient.invalidateQueries({ queryKey: BIOMETRIC_STATE_KEY }),
  })

  return { grantConsent, revokeConsent, deleteEnrollment }
}

/** Personas con consentimiento vigente, paginadas en el servidor (`biometrics.manage`). */
export function useBiometricUsers(page: number, limit: number = BIOMETRIC_USERS_PAGE_SIZE, enabled = true) {
  return useQuery({
    queryKey: biometricUsersKey(page, limit),
    queryFn: () => listBiometricUsers({ page, limit }),
    enabled,
    retry: false,
    placeholderData: keepPreviousData,
  })
}

/** Revocación a pedido de la persona: refresca la lista de administración. */
export function useRevokeBiometricForUser() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: RevokeBiometricForUserInput) => revokeBiometricConsentForUser(input),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [...BIOMETRICS_KEY, 'users'] }),
  })
}
