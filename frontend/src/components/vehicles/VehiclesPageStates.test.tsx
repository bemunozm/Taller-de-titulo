import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import {
  VehicleNotFound,
  VehiclesEmpty,
  VehiclesLoadError,
  VehiclesNoResults,
  VehiclesSkeleton,
} from './VehiclesPageStates'

describe('VehiclesPageStates', () => {
  it('vacío para la administración: invita a registrar', async () => {
    const onCreate = vi.fn()
    const user = userEvent.setup()
    render(<VehiclesEmpty isResident={false} canCreate onCreate={onCreate} />)

    expect(screen.getByText('Aún no hay vehículos')).toBeInTheDocument()
    expect(screen.getByText('Registra las patentes de los residentes para que el portón les abra solo.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Registrar vehículo' }))
    expect(onCreate).toHaveBeenCalledTimes(1)
  })

  it('vacío para el residente: sus propias palabras', () => {
    render(<VehiclesEmpty isResident canCreate onCreate={vi.fn()} />)

    expect(screen.getByText('No tienes vehículos registrados')).toBeInTheDocument()
    expect(screen.getByText('Registra tu patente y el portón te abrirá solo.')).toBeInTheDocument()
  })

  it('vacío sin permiso para registrar: no ofrece el botón', () => {
    render(<VehiclesEmpty isResident={false} canCreate={false} onCreate={vi.fn()} />)

    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('sin resultados de una búsqueda: cita el texto y deja limpiar', async () => {
    const onClear = vi.fn()
    const user = userEvent.setup()
    render(<VehiclesNoResults query="  KJTX " onClear={onClear} />)

    expect(screen.getByText('Ningún vehículo coincide con "KJTX"')).toBeInTheDocument()
    expect(screen.getByText('Revisa la patente o busca por propietario.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Limpiar búsqueda' }))
    expect(onClear).toHaveBeenCalledTimes(1)
  })

  it('sin resultados de un filtro: lo dice y ofrece "Ver todos"', () => {
    render(<VehiclesNoResults query="" onClear={vi.fn()} />)

    expect(screen.getByText('No hay vehículos en esta vista')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ver todos' })).toBeInTheDocument()
  })

  it('error: es una alerta con "Reintentar"', async () => {
    const onRetry = vi.fn()
    const user = userEvent.setup()
    render(<VehiclesLoadError onRetry={onRetry} />)

    expect(screen.getByRole('alert')).toHaveTextContent('No pudimos cargar los vehículos')
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('no encontrado: "Ver todos"', async () => {
    const onBack = vi.fn()
    const user = userEvent.setup()
    render(<VehicleNotFound onBack={onBack} />)

    expect(screen.getByText('No encontramos ese vehículo')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Ver todos' }))
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('cargando: aviso accesible y filas con pulso de opacidad (sin brillo que corre)', () => {
    const { container } = render(<VehiclesSkeleton />)

    expect(screen.getByRole('status')).toHaveTextContent('Cargando vehículos')
    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true')
    expect(container.querySelectorAll('.motion-safe\\:animate-pulse')).toHaveLength(6)
  })
})
