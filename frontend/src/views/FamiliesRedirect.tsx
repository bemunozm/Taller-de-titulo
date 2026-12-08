import { Navigate, useLocation } from 'react-router-dom'

/** La antigua ruta `/families` lleva a `/settings/families` conservando el estado de la URL (`?family=`, `?q=`...). */
export function FamiliesRedirect() {
  const { search } = useLocation()
  return <Navigate to={{ pathname: '/settings/families', search }} replace />
}
