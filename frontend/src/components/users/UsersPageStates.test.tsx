import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { UserNotFound, UsersEmpty, UsersLoadError, UsersNoResults, UsersSkeleton } from './UsersPageStates'

describe('UsersEmpty', () => {
  it('invita a crear la primera cuenta si se puede', async () => {
    const onCreate = vi.fn()
    render(<UsersEmpty canCreate onCreate={onCreate} />)

    expect(screen.getByText('Aún no hay usuarios')).toBeInTheDocument()
    expect(screen.getByText('Crea la cuenta de la primera persona.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Nuevo usuario' }))
    expect(onCreate).toHaveBeenCalled()
  })

  it('sin users.create no ofrece el botón', () => {
    render(<UsersEmpty canCreate={false} onCreate={vi.fn()} />)

    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})

describe('UsersNoResults', () => {
  it('con texto: lo nombra y "Limpiar" lo borra', async () => {
    const onClear = vi.fn()
    render(<UsersNoResults query="rojo" onClear={onClear} />)

    expect(screen.getByText('Nadie coincide con "rojo"')).toBeInTheDocument()
    expect(screen.getByText('Busca por nombre, correo o RUT.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Limpiar' }))
    expect(onClear).toHaveBeenCalled()
  })

  it('solo un filtro: lo dice y ofrece ver todos', () => {
    render(<UsersNoResults query="" onClear={vi.fn()} />)

    expect(screen.getByText('Nadie en esta vista')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ver todos' })).toBeInTheDocument()
  })
})

describe('UsersLoadError', () => {
  it('es una alerta con "Reintentar"', async () => {
    const onRetry = vi.fn()
    render(<UsersLoadError onRetry={onRetry} />)

    expect(screen.getByRole('alert')).toHaveTextContent('No pudimos cargar los usuarios')
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(onRetry).toHaveBeenCalled()
  })
})

describe('UserNotFound y esqueleto', () => {
  it('cuenta que no existe: vuelve a la lista', async () => {
    const onBack = vi.fn()
    render(<UserNotFound onBack={onBack} />)

    expect(screen.getByText('No encontramos esa cuenta')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Ver todos' }))
    expect(onBack).toHaveBeenCalled()
  })

  it('el esqueleto se anuncia como carga', () => {
    render(<UsersSkeleton />)

    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByText('Cargando usuarios')).toBeInTheDocument()
  })
})
