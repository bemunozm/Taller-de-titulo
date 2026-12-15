import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { TraceFilters as FilterValues, TraceTab } from '@/helpers/traceUrl'
import { TraceFilterSheet, TraceFilters } from './TraceFilters'

const NOW = new Date(2026, 11, 5, 18, 30, 0)
const CAMERAS = [
  { id: 'cam-1', name: 'Portón principal' },
  { id: 'cam-2', name: 'Cerco norte' },
]
const INITIAL: FilterValues = { range: { preset: '2days', from: '', to: '' }, camera: '', result: '' }

function Harness({ tab = 'vehicles', start = INITIAL, spy }: { tab?: TraceTab; start?: FilterValues; spy?: (filters: FilterValues) => void }) {
  const [filters, setFilters] = useState(start)
  const change = (next: FilterValues) => {
    spy?.(next)
    setFilters(next)
  }
  return <TraceFilters tab={tab} filters={filters} cameras={CAMERAS} onChange={change} onClear={() => change(INITIAL)} now={NOW} />
}

describe('TraceFilters en línea', () => {
  it('los tres filtros de vehículos con sus opciones nuevas', () => {
    render(<Harness />)

    const range = screen.getByRole('combobox', { name: 'Rango de fechas' })
    expect(within(range).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Hoy',
      'Hoy y ayer',
      'Últimos 7 días',
      'Últimos 30 días',
      'Elegir fechas',
    ])
    expect(range).toHaveValue('2days')
    expect(within(screen.getByRole('combobox', { name: 'Cámara' })).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Todas las cámaras',
      'Portón principal',
      'Cerco norte',
    ])
    expect(within(screen.getByRole('combobox', { name: 'Resultado' })).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Todos los resultados',
      'Permitido',
      'Denegado',
      'Por aprobar',
      'Sin respuesta',
      'Solo registrado',
      'Repetido',
    ])
  })

  it('cada pestaña tiene su propio tercer filtro', () => {
    const { unmount } = render(<Harness tab="alerts" />)
    expect(within(screen.getByRole('combobox', { name: 'Estado' })).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Todos los estados',
      'Abierta',
      'Revisada',
      'Descartada',
      'Falsa alarma',
    ])
    unmount()

    render(<Harness tab="people" />)
    expect(within(screen.getByRole('combobox', { name: 'Dirección' })).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Entradas y salidas',
      'Solo entradas',
      'Solo salidas',
    ])
  })

  it('sin filtros activos no hay "Limpiar filtros" ni botones de quitar', () => {
    render(<Harness />)

    expect(screen.queryByRole('button', { name: 'Limpiar filtros' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Quitar el filtro/ })).not.toBeInTheDocument()
  })

  it('un filtro activo se puede quitar con su botón, que dice cuál quita', async () => {
    const user = userEvent.setup()
    const spy = vi.fn()
    render(<Harness spy={spy} />)

    await user.selectOptions(screen.getByRole('combobox', { name: 'Cámara' }), 'cam-1')
    expect(spy).toHaveBeenLastCalledWith({ ...INITIAL, camera: 'cam-1' })

    await user.click(screen.getByRole('button', { name: 'Quitar el filtro cámara: Portón principal' }))
    expect(spy).toHaveBeenLastCalledWith(INITIAL)
    expect(screen.getByRole('combobox', { name: 'Cámara' })).toHaveValue('')
  })

  it('"Limpiar filtros" vuelve todo al inicio', async () => {
    const user = userEvent.setup()
    const spy = vi.fn()
    render(<Harness spy={spy} start={{ range: { preset: '7days', from: '', to: '' }, camera: 'cam-2', result: 'Denegado' }} />)

    await user.click(screen.getByRole('button', { name: 'Limpiar filtros' }))

    expect(spy).toHaveBeenLastCalledWith(INITIAL)
    expect(screen.getByRole('combobox', { name: 'Rango de fechas' })).toHaveValue('2days')
  })

  it('Elegir fechas muestra Desde y Hasta con hoy por defecto y el tope de 90 días', async () => {
    const user = userEvent.setup()
    const spy = vi.fn()
    render(<Harness spy={spy} />)

    await user.selectOptions(screen.getByRole('combobox', { name: 'Rango de fechas' }), 'custom')

    expect(spy).toHaveBeenLastCalledWith({ ...INITIAL, range: { preset: 'custom', from: '2026-12-05', to: '2026-12-05' } })
    expect(screen.getByLabelText('Desde')).toHaveValue('2026-12-05')
    expect(screen.getByLabelText('Hasta')).toHaveValue('2026-12-05')
    expect(screen.getByText('Puedes mirar hasta 90 días a la vez.')).toBeInTheDocument()
  })

  it('un rango de más de 90 días o invertido se avisa', () => {
    const { unmount } = render(<Harness start={{ ...INITIAL, range: { preset: 'custom', from: '2026-01-01', to: '2026-12-05' } }} />)
    expect(screen.getByRole('alert')).toHaveTextContent('El rango máximo es de 90 días.')
    unmount()

    render(<Harness start={{ ...INITIAL, range: { preset: 'custom', from: '2026-12-05', to: '2026-12-01' } }} />)
    expect(screen.getByRole('alert')).toHaveTextContent('La fecha "Desde" es posterior a "Hasta".')
  })
})

describe('TraceFilterSheet (celular)', () => {
  it('abre como diálogo "Filtros" con los mismos controles con nombre visible', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(
      <TraceFilterSheet
        open
        onClose={onClose}
        tab="vehicles"
        filters={{ ...INITIAL, camera: 'cam-1' }}
        cameras={CAMERAS}
        onChange={vi.fn()}
        onClear={vi.fn()}
        now={NOW}
      />,
    )

    const dialog = screen.getByRole('dialog', { name: 'Filtros' })
    expect(within(dialog).getByRole('combobox', { name: 'Rango de fechas' })).toBeInTheDocument()
    expect(within(dialog).getByRole('combobox', { name: 'Cámara' })).toHaveValue('cam-1')
    expect(within(dialog).getByRole('button', { name: 'Limpiar filtros' })).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: 'Listo' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('cerrada no muestra nada', () => {
    render(
      <TraceFilterSheet open={false} onClose={vi.fn()} tab="vehicles" filters={INITIAL} cameras={CAMERAS} onChange={vi.fn()} onClear={vi.fn()} now={NOW} />,
    )

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
