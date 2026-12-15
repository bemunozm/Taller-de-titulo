import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithProviders } from '@/test/renderWithProviders'
import { accessUser, ADMIN_PERMISSIONS, CONCIERGE_PERMISSIONS } from '@/test/accessUsers'
import { MobileTabBar } from './MobileTabBar'

const authState = vi.hoisted(() => ({ user: null as unknown }))
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ data: authState.user, isLoading: false, isError: false }),
}))

function renderBar(route: string, onOpenAccess = vi.fn()) {
  renderWithProviders(<MobileTabBar onOpenAccess={onOpenAccess} />, { route })
  return { onOpenAccess, nav: screen.getByRole('navigation', { name: 'Navegación principal' }) }
}

beforeEach(() => {
  authState.user = null
})

describe('MobileTabBar', () => {
  it('conserje: Cámaras, Visitas, Abrir, Escanear QR, Más; el activo lleva aria-current', () => {
    authState.user = accessUser('Conserje', CONCIERGE_PERMISSIONS)
    const { nav } = renderBar('/cameras')

    const labels = within(nav)
      .getAllByRole('link')
      .concat(within(nav).getAllByRole('button'))
      .map((element) => element.textContent)
    expect(labels).toEqual(expect.arrayContaining(['Cámaras', 'Visitas', 'Escanear QR', 'Más', 'Abrir']))
    expect(within(nav).getAllByRole('link')).toHaveLength(4)
    expect(within(nav).getByRole('link', { name: 'Cámaras' })).toHaveAttribute('aria-current', 'page')
    expect(within(nav).getByRole('link', { name: 'Visitas' })).not.toHaveAttribute('aria-current')
    expect(within(nav).getByRole('link', { name: 'Más' })).toHaveAttribute('href', '/more')
  })

  it('administrador: el inicio apunta al panel y el botón central abre el acceso', async () => {
    authState.user = accessUser('Administrador', ADMIN_PERMISSIONS)
    const user = userEvent.setup()
    const { nav, onOpenAccess } = renderBar('/dashboard')

    expect(within(nav).getByRole('link', { name: 'Inicio' })).toHaveAttribute('href', '/dashboard')
    expect(within(nav).getByRole('link', { name: 'Inicio' })).toHaveAttribute('aria-current', 'page')
    await user.click(within(nav).getByRole('button', { name: 'Abrir' }))
    expect(onOpenAccess).toHaveBeenCalledTimes(1)
  })

  it('residente sin apertura: el centro es el enlace Nueva visita', () => {
    authState.user = accessUser('Residente', ['visits.read', 'vehicles.read'])
    const { nav } = renderBar('/resident')

    expect(within(nav).queryByRole('button', { name: 'Abrir' })).toBeNull()
    expect(within(nav).getByRole('link', { name: 'Nueva visita' })).toHaveAttribute('href', '/visits?new=1')
    expect(within(nav).getByRole('link', { name: 'Vehículos' })).toHaveAttribute('href', '/vehicles')
  })

  it('estar en /more marca Más como activo', () => {
    authState.user = accessUser('Residente', ['visits.read'])
    const { nav } = renderBar('/more')

    expect(within(nav).getByRole('link', { name: 'Más' })).toHaveAttribute('aria-current', 'page')
  })
})
