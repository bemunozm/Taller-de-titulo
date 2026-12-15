import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { groupPermissions } from '@/helpers/permissionCatalog'
import { makePermission, PERMISSIONS } from '@/test/roleFixtures'
import { PermissionPicker } from './PermissionPicker'

// Lo que ofrece el formulario: sin los permisos de plataforma.
const GROUPS = groupPermissions(PERMISSIONS, { offerableOnly: true })
const ID = (name: string) => `perm-${name}`

function setup({ isDesktop = true, selected = [] as string[] } = {}) {
  const onToggle = vi.fn()
  const onToggleArea = vi.fn()
  render(<PermissionPicker groups={GROUPS} selected={new Set(selected)} onToggle={onToggle} onToggleArea={onToggleArea} isDesktop={isDesktop} />)
  return { onToggle, onToggleArea }
}

describe('PermissionPicker: PC', () => {
  it('lista las áreas con cuántos permisos tiene cada una y deja fuera las que no tienen ninguno', () => {
    setup({ selected: [ID('visits.read')] })
    const nav = screen.getByRole('navigation', { name: 'Áreas de permisos' })
    expect(within(nav).getByRole('button', { name: /Visitas/ })).toHaveTextContent('1 de 3')
    expect(within(nav).getByRole('button', { name: /Portón y accesos/ })).toHaveTextContent('0 de 1')
    // "Registros" no tiene permisos en este conjunto de prueba más que logs.read; "Personas" sí.
    expect(within(nav).getAllByRole('button').length).toBeGreaterThanOrEqual(5)
  })

  it('muestra las capacidades del área elegida con frases llanas y marca las elegidas', async () => {
    const { onToggle } = setup({ selected: [ID('visits.read')] })
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Áreas de permisos' })).getByRole('button', { name: /Visitas/ }))
    expect(screen.getByRole('checkbox', { name: /Registrar la entrada de una visita/ })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: /Ver las visitas/ })).toBeChecked()
    await userEvent.click(screen.getByRole('checkbox', { name: /Registrar la entrada de una visita/ }))
    expect(onToggle).toHaveBeenCalledWith(ID('visits.check-in'), true)
  })

  it('"Todo el área" marca o desmarca el área completa', async () => {
    const { onToggleArea } = setup()
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Áreas de permisos' })).getByRole('button', { name: /Visitas/ }))
    const toggle = screen.getByRole('switch', { name: 'Todo el área Visitas' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    await userEvent.click(toggle)
    expect(onToggleArea).toHaveBeenCalledWith('visits', true)
  })

  it('con toda el área elegida el interruptor está encendido y apagarlo avisa', async () => {
    const { onToggleArea } = setup({ selected: [ID('visits.read'), ID('visits.create'), ID('visits.check-in')] })
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Áreas de permisos' })).getByRole('button', { name: /Visitas/ }))
    const toggle = screen.getByRole('switch', { name: 'Todo el área Visitas' })
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    await userEvent.click(toggle)
    expect(onToggleArea).toHaveBeenCalledWith('visits', false)
  })

  it('el buscador mira todas las áreas y avisa cuando nada coincide', async () => {
    const { onToggle } = setup()
    const search = screen.getByRole('searchbox', { name: 'Buscar un permiso' })
    await userEvent.type(search, 'cámaras')
    expect(screen.getByRole('heading', { name: 'Resultados' })).toBeInTheDocument()
    expect(screen.getAllByRole('checkbox').length).toBeGreaterThan(0)
    await userEvent.click(screen.getAllByRole('checkbox')[0])
    expect(onToggle).toHaveBeenCalledTimes(1)
    await userEvent.clear(search)
    await userEvent.type(search, 'zzzz')
    expect(screen.getByRole('status')).toHaveTextContent('Ningún permiso coincide con "zzzz".')
  })

  it('un permiso que el catálogo no conoce no desaparece: queda en Técnico con una advertencia', async () => {
    setup()
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Áreas de permisos' })).getByRole('button', { name: /Técnico/ }))
    expect(screen.getByText('Estos permisos dan acceso a la infraestructura. Entrégalos solo a personal técnico.')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /Exportar las facturas del mes/ })).toBeInTheDocument()
  })

  it('no ofrece permisos de plataforma aunque lleguen en la lista', () => {
    const groups = groupPermissions([...PERMISSIONS, makePermission('platform.manage-organizations', 'Crear condominios')], { offerableOnly: true })
    render(<PermissionPicker groups={groups} selected={new Set()} onToggle={vi.fn()} onToggleArea={vi.fn()} isDesktop />)
    expect(screen.queryByText(/Instalar y gestionar citófonos/)).toBeNull()
    expect(screen.queryByText(/Crear condominios y su administrador/)).toBeNull()
  })
})

describe('PermissionPicker: celular', () => {
  it('las áreas son un acordeón: cerradas al inicio y con el total elegido arriba', async () => {
    setup({ isDesktop: false, selected: [ID('visits.read'), ID('users.read')] })
    expect(screen.getByText('2 elegidos')).toBeInTheDocument()
    const visits = screen.getByRole('button', { name: /Visitas/ })
    expect(visits).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('checkbox')).toBeNull()
    await userEvent.click(visits)
    expect(visits).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('checkbox', { name: /Ver las visitas/ })).toBeChecked()
    await userEvent.click(visits)
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('elegir un permiso y "Todo el área" avisan al formulario', async () => {
    const { onToggle, onToggleArea } = setup({ isDesktop: false })
    await userEvent.click(screen.getByRole('button', { name: /Visitas/ }))
    await userEvent.click(screen.getByRole('checkbox', { name: /Crear una visita/ }))
    expect(onToggle).toHaveBeenCalledWith(ID('visits.create'), true)
    await userEvent.click(screen.getByRole('switch', { name: 'Todo el área Visitas' }))
    expect(onToggleArea).toHaveBeenCalledWith('visits', true)
  })

  it('la búsqueda reemplaza al acordeón con los resultados', async () => {
    setup({ isDesktop: false })
    await userEvent.type(screen.getByRole('searchbox', { name: 'Buscar un permiso' }), 'personas')
    expect(screen.queryByRole('button', { name: /Visitas/ })).toBeNull()
    expect(screen.getAllByRole('checkbox').length).toBeGreaterThan(0)
  })
})
