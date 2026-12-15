import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import { ThemeProvider } from '@/components/ThemeProvider'
import { renderWithProviders } from '@/test/renderWithProviders'
import { accessUser, ADMIN_PERMISSIONS } from '@/test/accessUsers'
import { DesktopTopBar } from './DesktopTopBar'

const authState = vi.hoisted(() => ({ user: null as unknown }))
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ data: authState.user, isLoading: false, isError: false, logout: vi.fn() }),
}))
vi.mock('@/api/OnboardingAPI', () => ({ listCondominiums: vi.fn(async () => []) }))
vi.mock('@/components/NotificationBell', () => ({ NotificationBell: () => <button type="button">Notificaciones</button> }))
vi.mock('@/components/profile/ProfileAvatar', () => ({ ProfileAvatar: () => <span>avatar</span> }))

function renderBar(route: string) {
  renderWithProviders(
    <ThemeProvider>
      <DesktopTopBar onOpenAccess={vi.fn()} />
    </ThemeProvider>,
    { route },
  )
  return screen.getByRole('navigation', { name: 'Navegación principal' })
}

beforeEach(() => {
  authState.user = accessUser('Administrador', ADMIN_PERMISSIONS)
})

describe('DesktopTopBar', () => {
  it('en una ruta anidada de Configuración solo esa sección queda marcada como activa', () => {
    const nav = renderBar('/settings/families')

    const active = within(nav).getAllByRole('link').filter((link) => link.getAttribute('aria-current') === 'page')
    expect(active.map((link) => link.textContent)).toEqual(['Configuración'])
  })

  it('en el inicio solo el inicio queda activo', () => {
    const nav = renderBar('/dashboard')

    const active = within(nav).getAllByRole('link').filter((link) => link.getAttribute('aria-current') === 'page')
    expect(active.map((link) => link.textContent)).toEqual(['Inicio'])
  })

  it('la barra ya no tiene botón de tema: el tema vive en el menú de la cuenta', () => {
    renderBar('/dashboard')

    expect(screen.queryByRole('button', { name: /Cambiar a tema/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Menú de la cuenta' })).toBeInTheDocument()
  })
})
