import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import {
  RecordNotFound,
  RecordsAllGood,
  RecordsEmptyPeriod,
  RecordsLoadError,
  RecordsNoResults,
  RecordsPanelPlaceholder,
  RecordsSkeleton,
} from './RecordsStates'

describe('RecordsSkeleton', () => {
  it('es un estado de carga anunciado con su texto', () => {
    render(<RecordsSkeleton label="Cargando la bitácora" />)
    const status = screen.getByRole('status')
    expect(status).toHaveAttribute('aria-busy', 'true')
    expect(status).toHaveTextContent('Cargando la bitácora')
  })

  it('sin texto propio dice "Cargando registros"', () => {
    render(<RecordsSkeleton />)
    expect(screen.getByRole('status')).toHaveTextContent('Cargando registros')
  })
})

describe('RecordsLoadError', () => {
  it('es una alerta con el motivo y un botón para reintentar', async () => {
    const onRetry = vi.fn()
    render(<RecordsLoadError message="No tienes permiso para ver la auditoría" onRetry={onRetry} />)
    expect(screen.getByRole('alert')).toHaveTextContent('No pudimos cargar los registros')
    expect(screen.getByText('No tienes permiso para ver la auditoría')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('sin motivo dice que se intente de nuevo', () => {
    render(<RecordsLoadError onRetry={vi.fn()} />)
    expect(screen.getByText('Inténtalo de nuevo en un momento.')).toBeInTheDocument()
  })
})

describe('RecordsNoResults', () => {
  it('"Limpiar filtros" los quita; no se confunde con una lista vacía', async () => {
    const onClear = vi.fn()
    render(<RecordsNoResults onClear={onClear} />)
    expect(screen.getByText('Ningún registro coincide')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Limpiar filtros' }))
    expect(onClear).toHaveBeenCalledTimes(1)
  })
})

describe('RecordsEmptyPeriod', () => {
  it('ofrece ampliar el período solo si se puede', async () => {
    const onWiden = vi.fn()
    const { rerender } = render(<RecordsEmptyPeriod title="No hubo actividad en este período" description="Prueba con un período más largo." onWiden={onWiden} />)
    expect(screen.getByText('No hubo actividad en este período')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Ver los últimos 30 días' }))
    expect(onWiden).toHaveBeenCalledTimes(1)
    rerender(<RecordsEmptyPeriod title="No hubo actividad en este período" description="Prueba con un período más largo." />)
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('RecordsAllGood y marcadores', () => {
  it('un período sin errores es una buena noticia, sin botones', () => {
    render(<RecordsAllGood title="Sin errores en este período" description="Todo respondió bien." />)
    expect(screen.getByText('Sin errores en este período')).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('el panel de PC sin registro elegido lo dice', () => {
    render(<RecordsPanelPlaceholder />)
    expect(screen.getByText('Elige un registro para ver su detalle.')).toBeInTheDocument()
  })
})

describe('RecordNotFound', () => {
  it('es una alerta con el motivo por defecto o uno propio, y vuelve a la lista', async () => {
    const onClose = vi.fn()
    const { rerender } = render(<RecordNotFound onClose={onClose} />)
    expect(screen.getByRole('alert')).toHaveTextContent('No encontramos este registro')
    expect(screen.getByText('Puede que ya no exista o que no sea de tu condominio.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Volver a la lista' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    rerender(<RecordNotFound onClose={onClose} message="Ese registro ya no existe." />)
    expect(screen.getByText('Ese registro ya no existe.')).toBeInTheDocument()
  })
})
