import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { ThemeProvider } from '@/components/ThemeProvider'
import { renderWithProviders } from '@/test/renderWithProviders'
import { ADMIN_PERMISSIONS, CONCIERGE_PERMISSIONS } from '@/test/accessUsers'
import { MoreView } from './MoreView'

interface TestUser {
  id: string
  name: string
  hasProfilePicture: boolean
  roles: Array<{ name: string; permissions: Array<{ name: string }> }>
}

const authState = vi.hoisted(() => ({ user: null as unknown, logout: vi.fn() }))
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ data: authState.user, isLoading: false, isError: false, logout: authState.logout }),
}))

// La foto se pide por el cliente axios (lee VITE_API_URL al cargar): fuera de este test.
vi.mock('@/components/profile/ProfileAvatar', () => ({
  ProfileAvatar: ({ user }: { user: { name: string } }) => <span data-testid="avatar">{user.name.charAt(0)}</span>,
}))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

function signIn(name: string, roleName: string, permissions: ReadonlyArray<string>) {
  const user: TestUser = {
    id: '11111111-1111-4111-8111-111111111111',
    name,
    hasProfilePicture: false,
    roles: [{ name: roleName, permissions: permissions.map((permission) => ({ name: permission })) }],
  }
  authState.user = user
}

function renderMore() {
  return renderWithProviders(
    <ThemeProvider>
      <Routes>
        <Route path="/more" element={<MoreView />} />
        <Route path="/auth/login" element={<h1>Pantalla de login</h1>} />
      </Routes>
    </ThemeProvider>,
    { route: '/more' },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  authState.logout.mockResolvedValue(undefined)
})

describe('MoreView', () => {
  it('muestra nombre y rol de la persona', () => {
    signIn('Camila Rojas', 'Administrador', ADMIN_PERMISSIONS)
    renderMore()

    expect(screen.getByText('Camila Rojas')).toBeInTheDocument()
    expect(screen.getByText('Administrador')).toBeInTheDocument()
  })

  it('administrador: lista en "Más secciones" lo que no cabe en la barra inferior', () => {
    signIn('Camila Rojas', 'Administrador', ADMIN_PERMISSIONS)
    renderMore()

    const section = screen.getByRole('region', { name: 'Más secciones' })
    const links = Array.from(section.querySelectorAll('a')).map((link) => [link.textContent, link.getAttribute('href')])
    expect(links).toEqual([
      ['Vehículos', '/vehicles'],
      ['Escanear QR', '/qr-scanner'],
      ['Trazabilidad', '/traceability'],
      ['Familias', '/settings/families'],
      ['Métricas', '/metrics'],
      ['Configuración', '/settings'],
    ])
  })

  it('conserje: no ve Métricas ni Configuración y la barra ya cubre Visitas y QR', () => {
    signIn('Pedro Soto', 'Conserje', CONCIERGE_PERMISSIONS)
    renderMore()

    const section = screen.getByRole('region', { name: 'Más secciones' })
    expect(Array.from(section.querySelectorAll('a')).map((link) => link.textContent)).toEqual([
      'Trazabilidad',
      'Familias',
    ])
  })

  it('residente sin secciones extra no muestra la sección "Más secciones"', () => {
    signIn('Ana Pérez', 'Residente', ['visits.read', 'vehicles.read'])
    renderMore()

    expect(screen.queryByRole('region', { name: 'Más secciones' })).toBeNull()
    expect(screen.getByRole('region', { name: 'Cuenta' })).toBeInTheDocument()
  })

  it('la cuenta tiene tema, perfil, comentarios y política de privacidad', () => {
    signIn('Ana Pérez', 'Residente', ['visits.read'])
    renderMore()

    const account = screen.getByRole('region', { name: 'Cuenta' })
    expect(account).toHaveTextContent('Tema')
    expect(screen.getByRole('group', { name: 'Tema' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Mi perfil' })).toHaveAttribute('href', '/my-profile')
    expect(screen.getByRole('link', { name: 'Enviar comentarios' })).toHaveAttribute('href', '/share-feedback')
    expect(screen.getByRole('link', { name: 'Política de privacidad' })).toHaveAttribute('href', '/privacy-policy')
  })

  it('cambiar el tema desde Más lo aplica', async () => {
    signIn('Ana Pérez', 'Residente', ['visits.read'])
    const user = userEvent.setup()
    renderMore()

    await user.click(screen.getByRole('button', { name: 'Oscuro' }))

    expect(screen.getByRole('button', { name: 'Oscuro' })).toHaveAttribute('aria-pressed', 'true')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })

  it('cerrar sesión cierra, avisa y lleva al login', async () => {
    signIn('Ana Pérez', 'Residente', ['visits.read'])
    const user = userEvent.setup()
    renderMore()

    await user.click(screen.getByRole('button', { name: 'Cerrar sesión' }))

    await waitFor(() => expect(authState.logout).toHaveBeenCalledTimes(1))
    expect(toastMock.success).toHaveBeenCalledWith('Cerraste sesión correctamente')
    expect(await screen.findByRole('heading', { name: 'Pantalla de login' })).toBeInTheDocument()
  })
})
