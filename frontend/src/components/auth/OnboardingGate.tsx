import type { ReactElement } from 'react'
import { Navigate } from 'react-router-dom'
import { useAuth } from '@/hooks/useAuth'
import { ONBOARDING_PATH, needsOnboarding } from '@/helpers/homePath'

interface OnboardingGateProps {
  children: ReactElement
}

/**
 * Guarda de las rutas del residente: mientras no termine la configuración guiada, escribir la URL del panel
 * lo devuelve a `/welcome`. Solo afecta a quien tiene el panel del residente como destino natural
 * (`needsOnboarding`): el resto de los roles pasa sin cambios.
 */
export function OnboardingGate({ children }: OnboardingGateProps) {
  const { data: user, isLoading } = useAuth()

  if (isLoading) {
    return (
      <div role="status" className="flex min-h-[40vh] items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-solid border-current border-r-transparent motion-reduce:animate-[spin_1.5s_linear_infinite]" />
        <span className="sr-only">Cargando...</span>
      </div>
    )
  }

  if (needsOnboarding(user)) return <Navigate to={ONBOARDING_PATH} replace />
  return children
}
