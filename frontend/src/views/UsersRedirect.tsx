import { Navigate, useLocation } from 'react-router-dom'

/** La antigua ruta `/users` lleva a `/settings/users` conservando el estado de la URL (`?user=`, `?q=`...). */
export function UsersRedirect() {
  const { search } = useLocation()
  return <Navigate to={{ pathname: '/settings/users', search }} replace />
}
