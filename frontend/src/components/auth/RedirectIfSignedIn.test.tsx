import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { Route, Routes } from 'react-router-dom'
import { createTestQueryClient, renderWithProviders } from '@/test/renderWithProviders'
import { RedirectIfSignedIn } from './RedirectIfSignedIn'

const authApiMock = vi.hoisted(() => ({ getUser: vi.fn(), signOutUser: vi.fn() }))
vi.mock('@/api/AuthAPI', () => authApiMock)
vi.mock('@/services/WebSocketService', () => ({ webSocketService: { disconnect: vi.fn() } }))

const SESSION_USER = { id: 'u1', name: 'Ana', roles: [{ name: 'Rol', permissions: [{ name: 'admin.dashboard' }] }] }

function renderLogin(queryClient = createTestQueryClient()) {
  return renderWithProviders(
    <Routes>
      <Route path="/auth/login" element={<RedirectIfSignedIn><p>Formulario de login</p></RedirectIfSignedIn>} />
      <Route path="/dashboard" element={<p>Panel admin</p>} />
    </Routes>,
    { route: '/auth/login', queryClient },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('RedirectIfSignedIn', () => {
  it('con la sesión confirmada va al Inicio', async () => {
    authApiMock.getUser.mockResolvedValue(SESSION_USER)
    renderLogin()

    expect(await screen.findByText('Panel admin')).toBeInTheDocument()
  })

  it('sin sesión muestra el formulario sin esperar la consulta', async () => {
    authApiMock.getUser.mockReturnValue(new Promise(() => {}))
    renderLogin()

    expect(screen.getByText('Formulario de login')).toBeInTheDocument()
  })

  it('con la consulta en error y un usuario viejo en caché no lo devuelve al panel (evita el bucle)', () => {
    authApiMock.getUser.mockReturnValue(new Promise(() => {}))
    const queryClient = createTestQueryClient()
    queryClient.getQueryCache().build(queryClient, { queryKey: ['user'], queryFn: authApiMock.getUser }).setState({
      data: SESSION_USER,
      status: 'error',
      error: new Error('Network Error'),
    })
    renderLogin(queryClient)

    expect(screen.getByText('Formulario de login')).toBeInTheDocument()
    expect(screen.queryByText('Panel admin')).not.toBeInTheDocument()
  })
})
