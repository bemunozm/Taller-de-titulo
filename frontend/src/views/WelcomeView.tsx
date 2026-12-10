import { Navigate } from 'react-router-dom'
import { OnboardingWizard } from '@/components/onboarding/OnboardingWizard'
import { homePathFor, needsOnboarding } from '@/helpers/homePath'
import { useAuth } from '@/hooks/useAuth'

/**
 * `/welcome`: configuración guiada del residente. Sin sesión va al login; si la configuración ya está
 * terminada (o la persona no es residente) va a su panel, así la pantalla no se puede revisitar por la URL.
 */
export function WelcomeView() {
  const { data: user, isError, isLoading } = useAuth()

  if (isLoading) {
    return (
      <div role="status" className="flex min-h-dvh items-center justify-center bg-bg">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-solid border-fg-muted border-r-transparent motion-reduce:animate-[spin_1.5s_linear_infinite]" />
        <span className="sr-only">Cargando...</span>
      </div>
    )
  }

  if (!user || isError) return <Navigate to="/auth/login" replace />
  if (!needsOnboarding(user)) return <Navigate to={homePathFor(user)} replace />

  return <OnboardingWizard user={user} />
}
