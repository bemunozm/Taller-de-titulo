import { Navigate } from 'react-router-dom'
import { SessionUnavailable } from '@/components/auth/SessionUnavailable'
import { homePathFor, LOGIN_PATH } from '@/helpers/homePath'
import { isAuthRejection, useAuth } from '@/hooks/useAuth'

/**
 * Ruta `/` (es la `start_url` de la app instalada): con sesión manda al usuario a su panel; sin sesión
 * (el servidor la rechazó) al login. Si la consulta falla por otra causa (sin red, 5xx, timeout) no se
 * sabe si hay sesión: no se manda al login, se ofrece reintentar. Mientras `useAuth` resuelve se muestra
 * un cargando neutro, para no parpadear otra pantalla.
 *
 * No hay bucle posible: `homePathFor` con usuario nunca devuelve `/`, y el login con sesión vuelve al panel
 * solo cuando la sesión está confirmada (ver `LoginView`).
 */
export function HomeRedirect() {
  const { data: user, error, isError, isFetching, isLoading, refetch } = useAuth()

  if (isLoading) {
    return (
      <div role="status" className="flex min-h-dvh items-center justify-center bg-bg">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-solid border-fg-muted border-r-transparent motion-reduce:animate-[spin_1.5s_linear_infinite]" />
        <span className="sr-only">Cargando...</span>
      </div>
    )
  }

  if (user) {
    return <Navigate to={homePathFor(user)} replace />
  }

  if (isError && !isAuthRejection(error)) {
    return <SessionUnavailable retrying={isFetching} onRetry={() => void refetch()} />
  }

  return <Navigate to={LOGIN_PATH} replace />
}
