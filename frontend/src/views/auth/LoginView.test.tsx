import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes, useLocation } from 'react-router-dom'
import { renderWithProviders } from '@/test/renderWithProviders'
import LoginView from './LoginView'

const authApiMock = vi.hoisted(() => ({
  authenticateUser: vi.fn(),
  getUser: vi.fn(),
}))
vi.mock('@/api/AuthAPI', () => authApiMock)

vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

function userWith(...permissions: string[]) {
  return { id: 'user-1', name: 'Ana', roles: [{ name: 'Rol', permissions: permissions.map((name) => ({ name })) }] }
}

function Where() {
  const { pathname } = useLocation()
  return <p data-testid="where">{pathname}</p>
}

async function logIn() {
  const user = userEvent.setup()
  renderWithProviders(
    <Routes>
      <Route path="/auth/login" element={<LoginView />} />
      <Route path="*" element={<Where />} />
    </Routes>,
    { route: '/auth/login' },
  )
  await user.type(screen.getByLabelText(/Correo electrónico/), 'ana@example.com')
  await user.type(screen.getByPlaceholderText('Ingrese su contraseña'), 'secreto123')
  await user.click(screen.getByRole('button', { name: 'Iniciar sesión' }))
}

beforeEach(() => {
  vi.clearAllMocks()
  authApiMock.authenticateUser.mockResolvedValue({})
})

describe('LoginView: destino tras iniciar sesión', () => {
  it.each([
    ['admin.dashboard', '/dashboard'],
    ['cameras.read', '/cameras'],
    ['visits.read', '/resident'],
  ])('un usuario con %s aterriza en %s, no en la landing', async (permission, destination) => {
    authApiMock.getUser.mockResolvedValue(userWith(permission))

    await logIn()

    expect(await screen.findByTestId('where')).toHaveTextContent(destination)
    expect(screen.getByTestId('where').textContent).not.toBe('/')
    // Se pide el usuario al terminar el login (nadie observa ['user'] en esa pantalla).
    expect(authApiMock.getUser).toHaveBeenCalledTimes(1)
  })

  it('si no puede cargar el usuario avisa y se queda en el login (no navega a ciegas)', async () => {
    authApiMock.getUser.mockRejectedValue(new Error('boom'))
    const { toast } = await import('react-toastify')

    await logIn()

    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(screen.queryByTestId('where')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Iniciar sesión' })).toBeInTheDocument()
  })
})
