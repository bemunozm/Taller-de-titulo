import type { ReactElement } from 'react'
import { Navigate } from 'react-router-dom'
import { homePathFor } from '@/helpers/homePath'
import { useAuth } from '@/hooks/useAuth'

interface RedirectIfSignedInProps {
  children: ReactElement
}

/**
 * Envuelve el login: quien ya tiene la sesión confirmada va a su Inicio. Muestra el formulario sin esperar
 * (quien no tiene sesión no debe aguardar una consulta, y sin red tampoco).
 *
 * `!isError`: con la consulta en error y un usuario viejo en caché la sesión no está confirmada. Si el error es
 * un rechazo (401/403), `StackedLayout` manda al login y, sin esta condición, el login lo devolvería al panel en
 * bucle. Ante un error de red `StackedLayout` ya no manda al login, así que aquí solo se evita redirigir sin
 * confirmación.
 */
export function RedirectIfSignedIn({ children }: RedirectIfSignedInProps) {
  const { data: user, isError } = useAuth()

  if (user && !isError) {
    return <Navigate to={homePathFor(user)} replace />
  }

  return children
}
