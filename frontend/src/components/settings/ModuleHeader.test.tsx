import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import { renderWithProviders } from '@/test/renderWithProviders'
import { ModuleHeader } from './ModuleHeader'

const permissionsState = vi.hoisted(() => ({ permissions: [] as string[] }))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasAnyPermission: (...permissions: string[]) =>
      permissions.some((permission) => permissionsState.permissions.includes(permission)),
  }),
}))

beforeEach(() => {
  permissionsState.permissions = ['users.update']
})

describe('ModuleHeader', () => {
  it('muestra la ruta Configuración › Módulo con el primer tramo como enlace a /settings', () => {
    renderWithProviders(<ModuleHeader title="Usuarios" subtitle="Cuentas del sistema" />)

    const route = screen.getByRole('navigation', { name: 'Ruta' })
    expect(within(route).getByRole('link', { name: 'Configuración' })).toHaveAttribute('href', '/settings')
    expect(within(route).getByText('Usuarios')).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('heading', { level: 1, name: 'Usuarios' })).toBeInTheDocument()
    expect(screen.getByText('Cuentas del sistema')).toBeInTheDocument()
  })

  it('admite un tramo intermedio y un texto propio para el último tramo', () => {
    renderWithProviders(
      <ModuleHeader
        title="Nuevo rol"
        crumb="Nuevo rol"
        parent={{ label: 'Roles y permisos', to: '/settings/roles' }}
      />,
    )

    const route = screen.getByRole('navigation', { name: 'Ruta' })
    const links = within(route).getAllByRole('link')
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['/settings', '/settings/roles'])
    expect(within(route).getByText('Nuevo rol')).toHaveAttribute('aria-current', 'page')
  })

  it('pone las acciones a la derecha del título', () => {
    renderWithProviders(<ModuleHeader title="Unidades" actions={<button type="button">Nueva Unidad</button>} />)

    expect(screen.getByRole('button', { name: 'Nueva Unidad' })).toBeInTheDocument()
  })

  it('sin acceso a Configuración (portería en Familias) no muestra la ruta, solo el título', () => {
    permissionsState.permissions = ['families.read']
    renderWithProviders(<ModuleHeader title="Familias" />)

    expect(screen.queryByRole('navigation', { name: 'Ruta' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Configuración' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Familias' })).toBeInTheDocument()
  })
})
