import { useQuery } from '@tanstack/react-query'
import { BIOMETRIC_USERS_PAGE_SIZE, listBiometricUsers } from '@/api/BiometricsAPI'
import { BIOMETRICS_KEY } from '@/hooks/useBiometrics'

/** Cuelga de `[...BIOMETRICS_KEY, 'users']`: revocar o registrar invalida también esta consulta. */
export const biometricUserLookupKey = (userId: string) => [...BIOMETRICS_KEY, 'users', 'lookup', userId] as const

/**
 * Una sola persona de la lista de "Registro de rostro", por `userId`, sin importar en qué página esté. Sirve a los enlaces
 * que traen `?person=` (p. ej. desde Duplicados) cuando la persona no está en la página cargada. La lista queda vacía si
 * ya no tiene consentimiento vigente (revocada). Con `userId` en `null` o `enabled` en `false` no consulta.
 */
export function useBiometricUserLookup(userId: string | null, enabled = true) {
  return useQuery({
    queryKey: biometricUserLookupKey(userId ?? ''),
    queryFn: () => listBiometricUsers({ page: 1, limit: BIOMETRIC_USERS_PAGE_SIZE, userId: userId ?? undefined }),
    enabled: enabled && userId !== null && userId !== '',
    retry: false,
  })
}
