import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '@/hooks/useAuth'
import { GlobalSecurityNotifications } from '@/components/GlobalSecurityNotifications'
import { PolicyAcceptanceGate } from '@/components/auth/PolicyAcceptanceGate'
import { AppShell } from '@/components/shell/AppShell'

/**
 * Layout de las rutas autenticadas: exige sesión (redirige al login) y monta el
 * shell de navegación más los avisos de seguridad globales. Es también el punto único de la compuerta de la
 * política de privacidad: quien no aceptó la vigente va a `/policy-update` antes de ver cualquier ruta protegida.
 */
export function StackedLayout() {
  const location = useLocation()
  const navigate = useNavigate()
  const { data: user, isError, isLoading } = useAuth()

  // Redirigir a la pantalla de login si el usuario no está autenticado
  useEffect(() => {
    // esperar a que termine la carga
    if (isLoading) return
    const path = location.pathname || ''
    // si no hay usuario y no estamos ya en las rutas de auth, redirigir
    if ((!user || isError) && !path.startsWith('/auth')) {
      navigate('/auth/login')
    }
  }, [user, isError, isLoading, navigate, location.pathname])

  return (
    <PolicyAcceptanceGate>
      <AppShell />

      {/* Security Listener */}
      <GlobalSecurityNotifications />
    </PolicyAcceptanceGate>
  )
}
