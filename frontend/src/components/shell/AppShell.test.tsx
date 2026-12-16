import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { ThemeProvider } from '@/components/ThemeProvider'
import { renderWithProviders } from '@/test/renderWithProviders'
import { accessUser, ADMIN_PERMISSIONS } from '@/test/accessUsers'
import { AppShell } from './AppShell'

const authState = vi.hoisted(() => ({ user: null as unknown }))
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ data: authState.user, isLoading: false, isError: false, logout: vi.fn() }),
}))
// El banner de pendientes consulta el estado del rostro (sin HTTP real ni VITE_API_URL en CI).
vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(async () => new Promise(() => {})), post: vi.fn(), delete: vi.fn() } }))
vi.mock('@/api/FeedbackAPI', () => ({ getFeedbackAvailability: vi.fn(async () => false), sendFeedback: vi.fn() }))
vi.mock('@/api/AccessAPI', () => ({ manualOpen: vi.fn() }))
vi.mock('@/api/GateSafetyAPI', () => ({ getGateSafetyStatus: vi.fn(async () => 'not-configured') }))
vi.mock('@/api/OnboardingAPI', () => ({ listCondominiums: vi.fn(async () => []) }))
vi.mock('@/components/NotificationBell', () => ({ NotificationBell: () => <button type="button">Notificaciones</button> }))
vi.mock('@/components/profile/ProfileAvatar', () => ({ ProfileAvatar: () => <span>avatar</span> }))

function renderShell(route: string) {
  return renderWithProviders(
    <ThemeProvider>
      <Routes>
        <Route element={<AppShell />}>
          <Route path="/cameras" element={<p>Vista de cámaras</p>} />
          <Route path="/visits" element={<p>Vista de visitas</p>} />
        </Route>
      </Routes>
    </ThemeProvider>,
    { route },
  )
}

const contentContainer = (text: string) => screen.getByText(text).parentElement as HTMLElement

beforeEach(() => {
  authState.user = accessUser('Administrador', ADMIN_PERMISSIONS)
})

describe('AppShell', () => {
  it('todas las rutas usan el mismo contenedor de página', () => {
    const { unmount } = renderShell('/visits')
    const visits = contentContainer('Vista de visitas')
    expect(visits.className).toContain('page-container')
    expect(visits.className).not.toMatch(/max-w-/)
    unmount()

    renderShell('/cameras')
    expect(contentContainer('Vista de cámaras').className).toBe(visits.className)
  })

  it('la barra superior y la cabecera móvil usan el mismo contenedor, para calzar con el contenido', () => {
    renderShell('/visits')

    const containers = Array.from(document.querySelectorAll('header .page-container'))
    expect(containers).toHaveLength(2)
  })

  it('compone barra de escritorio y barra inferior de celular, ambas con su navegación', () => {
    renderShell('/visits')

    expect(screen.getAllByRole('navigation', { name: 'Navegación principal' })).toHaveLength(2)
    // El tema ya no está en la barra: vive en el menú de la cuenta (escritorio) y en su hoja (celular).
    expect(screen.queryByRole('button', { name: /Cambiar a tema/ })).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Menú de la cuenta' })).toHaveLength(2)
  })

  it('el botón Abrir de escritorio abre la hoja de apertura', async () => {
    const user = userEvent.setup()
    renderShell('/visits')

    expect(screen.queryByRole('dialog')).toBeNull()
    const openButtons = screen.getAllByRole('button', { name: 'Abrir' })
    await user.click(openButtons[0])

    expect(await screen.findByRole('dialog', { name: 'Abrir acceso' })).toBeInTheDocument()
  })

  it('sin permiso de apertura no hay botón Abrir ni hoja', () => {
    authState.user = accessUser('Residente', ['visits.read'])
    renderShell('/visits')

    expect(screen.queryByRole('button', { name: 'Abrir' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Nueva visita' })).toBeInTheDocument()
  })
})
