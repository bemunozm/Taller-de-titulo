import type { ReactElement } from 'react'
import { Navigate } from 'react-router-dom'
import { useAuth } from '@/hooks/useAuth'
import { homePathFor } from '@/helpers/homePath'

interface HomeRedirectProps {
  /** Lo que ve quien no tiene sesión (la landing pública). */
  children: ReactElement
}

/**
 * Ruta `/`: con sesión manda al usuario a su panel; sin sesión muestra la
 * landing. Mientras `useAuth` resuelve no pinta la landing (evita el parpadeo
 * a quien sí tiene sesión) sino un cargando neutro.
 *
 * No hay bucle posible: `homePathFor` con usuario nunca devuelve `/`, y sus
 * destinos solo se eligen si el usuario pasa la protección de esa ruta.
 */
export function HomeRedirect({ children }: HomeRedirectProps) {
  const { data: user, isLoading } = useAuth()

  if (isLoading) {
    return (
      <div role="status" className="flex min-h-screen items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-solid border-current border-r-transparent motion-reduce:animate-[spin_1.5s_linear_infinite]" />
        <span className="sr-only">Cargando...</span>
      </div>
    )
  }

  if (user) {
    return <Navigate to={homePathFor(user)} replace />
  }

  return children
}
