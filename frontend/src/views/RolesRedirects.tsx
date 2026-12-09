import { Navigate, useLocation, useParams } from 'react-router-dom'
import { ROLE_PARAMS } from '@/helpers/roleFilters'

const ROLES_PATH = '/settings/roles'

/** La antigua ruta `/roles` lleva a `/settings/roles` conservando el estado de la URL (`?role=`, `?q=`...). */
export function RolesRedirect() {
  const { search } = useLocation()
  return <Navigate to={{ pathname: ROLES_PATH, search }} replace />
}

/** `/roles/create` y `/settings/roles/create` abren el formulario de nuevo rol sobre la lista. */
export function RoleCreateRedirect() {
  return <Navigate to={{ pathname: ROLES_PATH, search: `?${ROLE_PARAMS.create}=1` }} replace />
}

/** `/roles/edit/:id` y `/settings/roles/edit/:id` abren el formulario del rol sobre la lista. */
export function RoleEditRedirect() {
  const { id } = useParams<{ id: string }>()
  const search = id ? `?${ROLE_PARAMS.edit}=${encodeURIComponent(id)}` : ''
  return <Navigate to={{ pathname: ROLES_PATH, search }} replace />
}
