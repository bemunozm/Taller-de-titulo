import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { RecordsRangeInput } from '@/helpers/recordsRange'
import { PeriodControl } from './PeriodControl'

// Martes 8 de diciembre de 2026, 15:30 (hora local).
const NOW = new Date(2026, 11, 8, 15, 30)
const SEVEN_DAYS: RecordsRangeInput = { preset: '7d', from: '', to: '' }

function setup(value: RecordsRangeInput = SEVEN_DAYS) {
  const onChange = vi.fn()
  render(<PeriodControl value={value} onChange={onChange} now={NOW} />)
  return onChange
}

const group = () => screen.getByRole('group', { name: 'Período' })

describe('PeriodControl', () => {
  it('ofrece Hoy, Ayer, 7 días, 30 días y Otro, con el período actual marcado', () => {
    setup()
    expect(within(group()).getAllByRole('button').map((button) => button.textContent)).toEqual(['Hoy', 'Ayer', '7 días', '30 días', 'Otro'])
    expect(within(group()).getByRole('button', { name: '7 días' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByLabelText('Desde')).toBeNull()
  })

  it('elegir un período fijo avisa al instante y limpia las fechas', async () => {
    const onChange = setup({ preset: 'custom', from: '2026-12-01', to: '2026-12-03' })
    await userEvent.click(within(group()).getByRole('button', { name: 'Ayer' }))
    expect(onChange).toHaveBeenCalledWith({ preset: 'yesterday', from: '', to: '' })
  })

  it('"Otro" abre dos fechas que parten en hoy y no consulta hasta aplicar', async () => {
    const onChange = setup()
    await userEvent.click(within(group()).getByRole('button', { name: 'Otro' }))
    expect(screen.getByLabelText('Desde')).toHaveValue('2026-12-08')
    expect(screen.getByLabelText('Hasta')).toHaveValue('2026-12-08')
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByText('Hasta 90 días por consulta.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Aplicar' }))
    expect(onChange).toHaveBeenCalledWith({ preset: 'custom', from: '2026-12-08', to: '2026-12-08' })
  })

  it('un rango personalizado ya aplicado muestra sus fechas', () => {
    setup({ preset: 'custom', from: '2026-11-01', to: '2026-11-30' })
    expect(screen.getByLabelText('Desde')).toHaveValue('2026-11-01')
    expect(screen.getByLabelText('Hasta')).toHaveValue('2026-11-30')
    expect(within(group()).getByRole('button', { name: 'Otro' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('fechas al revés: lo dice, marca el campo y no deja aplicar', async () => {
    const onChange = setup({ preset: 'custom', from: '2026-12-01', to: '2026-12-05' })
    const from = screen.getByLabelText('Desde')
    await userEvent.clear(screen.getByLabelText('Hasta'))
    await userEvent.type(screen.getByLabelText('Hasta'), '2026-12-02')
    await userEvent.clear(from)
    await userEvent.type(from, '2026-12-04')
    expect(screen.getByRole('alert')).toHaveTextContent('La fecha de inicio no puede ser después de la final.')
    expect(from).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('button', { name: 'Aplicar' })).toBeDisabled()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('un rango de más de 90 días se explica y no se aplica', async () => {
    setup({ preset: 'custom', from: '2026-12-01', to: '2026-12-05' })
    const from = screen.getByLabelText('Desde')
    await userEvent.clear(from)
    await userEvent.type(from, '2026-01-01')
    expect(screen.getByRole('alert')).toHaveTextContent('El rango máximo es de 90 días.')
    expect(screen.getByRole('button', { name: 'Aplicar' })).toBeDisabled()
  })

  it('no deja elegir una fecha futura (el tope es hoy)', () => {
    setup({ preset: 'custom', from: '2026-12-01', to: '2026-12-05' })
    expect(screen.getByLabelText('Hasta')).toHaveAttribute('max', '2026-12-08')
  })
})
