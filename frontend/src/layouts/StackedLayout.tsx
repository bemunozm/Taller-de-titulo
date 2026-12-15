import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useSessionGate } from '@/hooks/useSessionGate'
import { GlobalSecurityNotifications } from '@/components/GlobalSecurityNotifications'
import { PolicyAcceptanceGate } from '@/components/auth/PolicyAcceptanceGate'
import { SessionUnavailable } from '@/components/auth/SessionUnavailable'
import { AppShell } from '@/components/shell/AppShell'

/**
 * Layout de las rutas autenticadas: exige sesión (redirige al login si el servidor la rechazó) y monta el
 * shell de navegación más los avisos de seguridad globales. Es también el punto único de la compuerta de la
 * política de privacidad: quien no aceptó la vigente va a `/policy-update` antes de ver cualquier ruta protegida.
 */
export function StackedLayout() {
  const location = useLocation()
  const navigate = useNavigate()
  const session = useSessionGate()
  const rejected = session.status === 'rejected'

  // Solo un rechazo del servidor manda al login; un error de red no (ver `useSessionGate`).
  useEffect(() => {
    const path = location.pathname || ''
    if (rejected && !path.startsWith('/auth')) {
      navigate('/auth/login')
    }
  }, [rejected, navigate, location.pathname])

  // Arranque en frío sin conexión: no se sabe si hay sesión, así que no se muestra la app ni se va al login.
  if (session.status === 'unavailable') {
    return <SessionUnavailable retrying={session.retrying} onRetry={session.retry} />
  }

  return (
    <PolicyAcceptanceGate>
      <AppShell />

      {/* Security Listener */}
      <GlobalSecurityNotifications />
    </PolicyAcceptanceGate>
  )
}
