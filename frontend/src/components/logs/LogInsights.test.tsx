import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { LogInsights } from './LogInsights'

const STATS = {
  totalLogs: 1204,
  byLevel: { INFO: 1000, WARN: 190, ERROR: 12, FATAL: 2 },
  topErrors: [
    { message: 'El módulo del portón no respondió', count: 5, lastAt: '2026-12-08T18:30:00.000Z' },
    { message: 'Cámara sin señal', count: 1, lastAt: '' },
  ],
}

describe('LogInsights', () => {
  it('la barra y la leyenda dicen cada nivel con su cantidad, del más grave al más leve, y omiten los que no hay', () => {
    render(<LogInsights stats={STATS} onPickError={vi.fn()} />)
    const bar = screen.getByRole('img', { name: /Registros por nivel/ })
    expect(bar).toHaveAccessibleName('Registros por nivel. Error grave: 2; Error: 12; Aviso: 190; Información: 1.000.')
    const legend = screen.getAllByRole('listitem').slice(0, 4)
    expect(legend.map((item) => item.textContent)).toEqual(['Error grave2', 'Error12', 'Aviso190', 'Información1.000'])
    expect(screen.queryByText('Depuración')).toBeNull()
  })

  it('lista los errores más comunes con su conteo (singular y plural) y la última vez cuando se conoce', () => {
    render(<LogInsights stats={STATS} onPickError={vi.fn()} />)
    expect(screen.getByText('5 veces')).toBeInTheDocument()
    expect(screen.getByText('1 vez')).toBeInTheDocument()
    expect(screen.getAllByText(/^última vez /)).toHaveLength(1)
  })

  it('cada error es un botón que entrega su mensaje para filtrar', async () => {
    const onPickError = vi.fn()
    render(<LogInsights stats={STATS} onPickError={onPickError} />)
    await userEvent.click(screen.getByRole('button', { name: /Cámara sin señal/ }))
    expect(onPickError).toHaveBeenCalledWith('Cámara sin señal')
  })

  it('solo muestra los cinco primeros errores', () => {
    const topErrors = Array.from({ length: 8 }, (_, index) => ({ message: `Error ${index}`, count: 8 - index, lastAt: '' }))
    render(<LogInsights stats={{ ...STATS, topErrors }} onPickError={vi.fn()} />)
    expect(screen.getAllByRole('button')).toHaveLength(5)
  })

  it('sin errores en el período lo dice', () => {
    render(<LogInsights stats={{ ...STATS, topErrors: [] }} onPickError={vi.fn()} />)
    expect(screen.getByText('Sin errores en este período.')).toBeInTheDocument()
  })

  it('sin registros no ocupa lugar; con registros pero sin desglose lo dice', () => {
    const { container, rerender } = render(<LogInsights stats={{ totalLogs: 0, byLevel: {}, topErrors: [] }} onPickError={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
    rerender(<LogInsights stats={{ totalLogs: 10, byLevel: {}, topErrors: [] }} onPickError={vi.fn()} />)
    expect(within(screen.getByRole('region', { name: 'Resumen del período' })).getByText('Sin desglose por nivel.')).toBeInTheDocument()
  })
})
