import { screen } from '@testing-library/react'
import { Route, Routes, useLocation } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { renderWithProviders } from '@/test/renderWithProviders'
import { RoleCreateRedirect, RoleEditRedirect, RolesRedirect } from './RolesRedirects'

const ROLE_ID = 'a0000000-0000-4000-8000-000000000004'

function Landing() {
  const location = useLocation()
  return <div data-testid="landing">{`${location.pathname}${location.search}`}</div>
}

/** Las mismas seis rutas antiguas que declara `router.tsx`, apuntando a la vista nueva. */
function renderAt(route: string) {
  return renderWithProviders(
    <Routes>
      <Route path="/settings/roles" element={<Landing />} />
      <Route path="/settings/roles/create" element={<RoleCreateRedirect />} />
      <Route path="/settings/roles/edit/:id" element={<RoleEditRedirect />} />
      <Route path="/roles" element={<RolesRedirect />} />
      <Route path="/roles/create" element={<RoleCreateRedirect />} />
      <Route path="/roles/edit/:id" element={<RoleEditRedirect />} />
    </Routes>,
    { route },
  )
}

describe('rutas antiguas de roles', () => {
  it.each(['/roles/create', '/settings/roles/create'])('%s abre el formulario de nuevo rol (?new=1)', (route) => {
    renderAt(route)
    expect(screen.getByTestId('landing')).toHaveTextContent('/settings/roles?new=1')
  })

  it.each([`/roles/edit/${ROLE_ID}`, `/settings/roles/edit/${ROLE_ID}`])('%s abre el formulario del rol (?edit=<id>)', (route) => {
    renderAt(route)
    expect(screen.getByTestId('landing')).toHaveTextContent(`/settings/roles?edit=${ROLE_ID}`)
  })

  it('/roles lleva a /settings/roles conservando la búsqueda', () => {
    renderAt(`/roles?role=${ROLE_ID}&q=jardin`)
    expect(screen.getByTestId('landing')).toHaveTextContent(`/settings/roles?role=${ROLE_ID}&q=jardin`)
  })
})
