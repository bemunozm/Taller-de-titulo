import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { readLogFilters, type LogFilters as LogFilterValues } from '@/helpers/logsUrl'
import { LogFilters } from './LogFilters'

// Martes 8 de diciembre de 2026, 15:30 (hora local).
const NOW = new Date(2026, 11, 8, 15, 30)

function Harness({ onClear = vi.fn() }: { onClear?: () => void }) {
  const [filters, setFilters] = useState<LogFilterValues>(readLogFilters(new URLSearchParams()))
  return <LogFilters filters={filters} onChange={setFilters} onClear={onClear} now={NOW} />
}

describe('LogFilters (PC)', () => {
  it('ordena período y nivel en la primera fila y servicio y tipo en columnas iguales en la segunda', () => {
    render(<Harness />)
    const rows = Array.from(screen.getByRole('group', { name: 'Filtros' }).children) as HTMLElement[]
    expect(rows).toHaveLength(2)
    expect(within(rows[0]).getByRole('group', { name: 'Período' })).toBeInTheDocument()
    expect(within(rows[0]).getByRole('group', { name: 'Nivel' })).toBeInTheDocument()
    const grid = screen.getByRole('combobox', { name: 'Servicio' }).closest('.grid')
    expect(grid).toHaveClass('grid-cols-[repeat(2,minmax(0,13rem))]')
    expect(within(grid as HTMLElement).getByRole('combobox', { name: 'Tipo' })).toBeInTheDocument()
  })

  it('"Limpiar" solo aparece con algún filtro puesto', async () => {
    const onClear = vi.fn()
    render(<Harness onClear={onClear} />)
    expect(screen.queryByRole('button', { name: 'Limpiar' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Ayer' }))
    await userEvent.click(screen.getByRole('button', { name: 'Limpiar' }))
    expect(onClear).toHaveBeenCalledTimes(1)
  })

  it('"Otro" abre las fechas en un panel flotante, como en Auditoría', async () => {
    render(<Harness />)
    await userEvent.click(screen.getByRole('button', { name: 'Otro' }))
    expect(screen.getByRole('dialog', { name: 'Elegir fechas' })).toBeInTheDocument()
  })
})
