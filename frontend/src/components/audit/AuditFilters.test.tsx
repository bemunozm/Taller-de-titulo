import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { readAuditFilters, type AuditFilters as AuditFilterValues } from '@/helpers/auditUrl'
import { AuditFilters, AuditFilterSheet } from './AuditFilters'

// Martes 8 de diciembre de 2026, 15:30 (hora local).
const NOW = new Date(2026, 11, 8, 15, 30)
const PEOPLE = [
  { id: 'p1', name: 'Carla Rojas' },
  { id: 'p2', name: 'Diego Soto' },
]
const CONDOMINIUMS = [{ id: '11111111-1111-4111-8111-111111111111', name: 'Condominio Los Aromos' }]

const baseFilters = () => readAuditFilters(new URLSearchParams())

function Harness({
  initial = baseFilters(),
  condominiums = null,
  onClear = vi.fn(),
}: {
  initial?: AuditFilterValues
  condominiums?: typeof CONDOMINIUMS | null
  onClear?: () => void
}) {
  const [filters, setFilters] = useState(initial)
  return (
    <AuditFilters
      filters={filters}
      people={PEOPLE}
      areas={['CAMERAS', 'USERS']}
      actions={['CREATE', 'UPDATE']}
      condominiums={condominiums}
      onChange={setFilters}
      onClear={onClear}
      now={NOW}
    />
  )
}

const filtersGroup = () => screen.getByRole('group', { name: 'Filtros' })

describe('AuditFilters (PC)', () => {
  it('ordena los controles en filas: período y tipo; persona, área y acción; consultas', () => {
    render(<Harness />)
    const group = filtersGroup()
    const rows = Array.from(group.children) as HTMLElement[]
    expect(rows).toHaveLength(2)

    const [primary, refine] = rows
    expect(within(primary).getByRole('group', { name: 'Período' })).toBeInTheDocument()
    expect(within(primary).getByRole('group', { name: 'Tipo de registro' })).toBeInTheDocument()

    for (const name of ['Persona', 'Área', 'Acción']) {
      expect(within(refine).getByRole('combobox', { name })).toBeInTheDocument()
    }
    expect(within(refine).getByRole('switch', { name: 'Incluir consultas' })).toBeInTheDocument()
  })

  it('persona, área y acción comparten una rejilla de columnas iguales', () => {
    render(<Harness />)
    const grid = screen.getByRole('combobox', { name: 'Persona' }).closest('.grid')
    expect(grid).toBeTruthy()
    expect(grid).toHaveClass('grid-cols-[repeat(3,minmax(0,13rem))]')
    expect(within(grid as HTMLElement).getAllByRole('combobox')).toHaveLength(3)
  })

  it('el super administrador suma "Condominio" a la misma rejilla', () => {
    render(<Harness condominiums={CONDOMINIUMS} />)
    const grid = screen.getByRole('combobox', { name: 'Condominio' }).closest('.grid')
    expect(grid).toHaveClass('grid-cols-[repeat(4,minmax(0,13rem))]')
    expect(within(grid as HTMLElement).getAllByRole('combobox')).toHaveLength(4)
  })

  it('sin filtros no hay "Limpiar" ni "Mostrando"; con filtros aparece "Limpiar"', async () => {
    const onClear = vi.fn()
    render(<Harness onClear={onClear} />)
    expect(screen.queryByRole('button', { name: 'Limpiar' })).toBeNull()
    expect(screen.queryByText('Mostrando:')).toBeNull()

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Persona' }), 'p1')
    await userEvent.click(screen.getByRole('button', { name: 'Limpiar' }))
    expect(onClear).toHaveBeenCalledTimes(1)
  })

  it('un select activo se quita con su X, dentro del mismo campo', async () => {
    render(<Harness initial={{ ...baseFilters(), person: 'p2' }} />)
    const remove = screen.getByRole('button', { name: 'Quitar el filtro persona: Diego Soto' })
    expect(screen.getByRole('combobox', { name: 'Persona' }).parentElement).toContainElement(remove)
    await userEvent.click(remove)
    expect(screen.getByRole('combobox', { name: 'Persona' })).toHaveValue('')
  })

  it('la ficha de cámara va en su propia fila, con "Mostrando:" delante, y se quita', async () => {
    render(<Harness initial={{ ...baseFilters(), entityType: 'Camera', entityId: 'cam-1' }} />)
    const label = screen.getByText('Mostrando:')
    const chip = screen.getByRole('button', { name: 'Quitar el filtro: solo esta cámara' })
    expect(label.parentElement).toContainElement(chip)
    expect(Array.from(filtersGroup().children)).toHaveLength(3)
    await userEvent.click(chip)
    expect(screen.queryByText('Mostrando:')).toBeNull()
  })

  it('"Otro" abre el selector de fechas sin sumar filas a la barra', async () => {
    render(<Harness />)
    const before = filtersGroup().children.length
    await userEvent.click(screen.getByRole('button', { name: 'Otro' }))
    expect(screen.getByRole('dialog', { name: 'Elegir fechas' })).toBeInTheDocument()
    expect(filtersGroup().children).toHaveLength(before)
  })
})

describe('AuditFilterSheet (celular)', () => {
  it('mantiene las fechas de "Otro" en línea, dentro de la hoja', async () => {
    render(
      <AuditFilterSheet
        open
        onClose={vi.fn()}
        total={3}
        filters={baseFilters()}
        people={PEOPLE}
        areas={[]}
        actions={[]}
        condominiums={null}
        onChange={vi.fn()}
        onClear={vi.fn()}
        now={NOW}
      />,
    )
    const sheet = screen.getByRole('dialog')
    await userEvent.click(within(sheet).getByRole('button', { name: 'Otro' }))
    expect(within(sheet).getByLabelText('Desde')).toBeInTheDocument()
    expect(within(sheet).queryByRole('dialog', { name: 'Elegir fechas' })).toBeNull()
  })
})
