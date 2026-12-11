import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { buildConsentPayload, consentTextOf } from '@/helpers/biometrics'
import { friendlyErrorMessage } from '@/helpers/friendlyError'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import { BIOMETRIC_STATE_KEY, useBiometricMutations } from '@/hooks/useBiometrics'
import type { BiometricState } from '@/types/biometrics'

export interface FaceConsentForm {
  /** El texto vigente del servidor; `null` si no llegó (no se puede autorizar). */
  text: string | null
  adult: boolean
  read: boolean
  setAdult: (value: boolean) => void
  setRead: (value: boolean) => void
  /** Las dos casillas marcadas y el texto disponible. */
  canSubmit: boolean
  submit: () => void
  pending: boolean
  error: string | null
}

const GRANT_FAILED_MESSAGE = 'No pudimos registrar tu autorización. Inténtalo de nuevo.'

/**
 * Estado de la autorización: dos casillas separadas (mayoría de edad y lectura) y el envío con la versión vigente
 * del texto. El texto sale siempre de `state.consentText`; el frontend no guarda copia. Si la versión del texto
 * cambia mientras la persona lo lee, las casillas se desmarcan (lo que leyó ya no es lo vigente); y si el servidor
 * rechaza la versión (400) se vuelve a leer el estado para traer el texto actual.
 */
export function useFaceConsentForm(state: BiometricState, onGranted: () => void): FaceConsentForm {
  const queryClient = useQueryClient()
  const [adult, setAdult] = useState(false)
  const [read, setRead] = useState(false)
  const [seenVersion, setSeenVersion] = useState(state.consentTextVersion)
  if (seenVersion !== state.consentTextVersion) {
    setSeenVersion(state.consentTextVersion)
    setAdult(false)
    setRead(false)
  }

  const { grantConsent } = useBiometricMutations()
  const payload = buildConsentPayload(state, { adultDeclared: adult })
  const canSubmit = adult && read && payload !== null

  return {
    text: consentTextOf(state),
    adult,
    read,
    setAdult,
    setRead,
    canSubmit,
    submit: () => {
      if (!canSubmit || payload === null || grantConsent.isPending) return
      grantConsent.mutate(payload, {
        onSuccess: onGranted,
        onError: (error) => {
          // El texto cambió mientras se leía: se trae el vigente y las casillas se desmarcan al llegar.
          if (getApiErrorStatus(error) === 400) void queryClient.invalidateQueries({ queryKey: BIOMETRIC_STATE_KEY })
        },
      })
    },
    pending: grantConsent.isPending,
    error: grantConsent.isError ? friendlyErrorMessage(grantConsent.error, GRANT_FAILED_MESSAGE) : null,
  }
}
