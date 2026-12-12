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
 * `!isError`: `StackedLayout` manda al login cuando la consulta del usuario falla aunque quede uno en caché;
 * sin esta condición el login lo devolvería al panel y se formaría un bucle.
 */
export function RedirectIfSignedIn({ children }: RedirectIfSignedInProps) {
  const { data: user, isError } = useAuth()

  if (user && !isError) {
    return <Navigate to={homePathFor(user)} replace />
  }

  return children
}
