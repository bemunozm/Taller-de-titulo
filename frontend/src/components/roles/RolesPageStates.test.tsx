import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { RoleNotFound, RolePanelSkeleton, RolesLoadError, RolesNoResults, RolesSkeleton } from './RolesPageStates'

describe('RolesPageStates', () => {
  it('el esqueleto de la lista y el del panel se anuncian como "cargando"', () => {
    const { unmount } = render(<RolesSkeleton />)
    expect(screen.getByRole('status')).toHaveTextContent('Cargando roles')
    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true')
    unmount()

    render(<RolePanelSkeleton />)
    expect(screen.getByRole('status')).toHaveTextContent('Cargando el rol')
  })

  it('error de carga con "Reintentar"', async () => {
    const onRetry = vi.fn()
    render(<RolesLoadError onRetry={onRetry} />)
    expect(screen.getByRole('alert')).toHaveTextContent('No pudimos cargar los roles')
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('búsqueda sin resultados: nombra lo buscado y ofrece "Limpiar"', async () => {
    const onClear = vi.fn()
    render(<RolesNoResults query=" bodega " type="all" onClear={onClear} />)
    expect(screen.getByText('Ningún rol coincide con "bodega"')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Limpiar' }))
    expect(onClear).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['deleted', 'No hay roles eliminados'],
    ['custom', 'Aún no hay roles personalizados'],
  ] as const)('sin texto y con el tipo %s: dice qué falta y ofrece "Ver todos"', (type, title) => {
    render(<RolesNoResults query="" type={type} onClear={vi.fn()} />)
    expect(screen.getByText(title)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ver todos' })).toBeInTheDocument()
  })

  it('rol no encontrado', async () => {
    const onBack = vi.fn()
    render(<RoleNotFound onBack={onBack} />)
    expect(screen.getByText('No encontramos ese rol')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Ver todos' }))
    expect(onBack).toHaveBeenCalledTimes(1)
  })
})
