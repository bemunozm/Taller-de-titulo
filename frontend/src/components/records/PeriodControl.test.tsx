import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { RecordsRangeInput } from '@/helpers/recordsRange'
import { PeriodControl } from './PeriodControl'

// Martes 8 de diciembre de 2026, 15:30 (hora local).
const NOW = new Date(2026, 11, 8, 15, 30)
const SEVEN_DAYS: RecordsRangeInput = { preset: '7d', from: '', to: '' }

function setup(value: RecordsRangeInput = SEVEN_DAYS, layout?: 'popover' | 'inline') {
  const onChange = vi.fn()
  render(
    <div>
      <PeriodControl value={value} onChange={onChange} now={NOW} layout={layout} />
      <button type="button">Afuera</button>
    </div>,
  )
  return onChange
}

const group = () => screen.getByRole('group', { name: 'Período' })
const otherButton = () => within(group()).getByRole('button', { name: /^Otro/ })

describe('PeriodControl', () => {
  it('ofrece Hoy, Ayer, 7 días, 30 días y Otro, con el período actual marcado', () => {
    setup()
    expect(within(group()).getAllByRole('button').map((button) => button.textContent)).toEqual(['Hoy', 'Ayer', '7 días', '30 días', 'Otro'])
    expect(within(group()).getByRole('button', { name: '7 días' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByLabelText('Desde')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('elegir un período fijo avisa al instante y limpia las fechas', async () => {
    const onChange = setup({ preset: 'custom', from: '2026-12-01', to: '2026-12-03' })
    await userEvent.click(within(group()).getByRole('button', { name: 'Ayer' }))
    expect(onChange).toHaveBeenCalledWith({ preset: 'yesterday', from: '', to: '' })
  })

  describe('"Otro" en panel flotante (PC)', () => {
    it('abre un diálogo anclado al botón, con las fechas en hoy, y no consulta hasta aplicar', async () => {
      const onChange = setup()
      expect(otherButton()).toHaveAttribute('aria-expanded', 'false')
      await userEvent.click(otherButton())
      const dialog = screen.getByRole('dialog', { name: 'Elegir fechas' })
      expect(otherButton()).toHaveAttribute('aria-expanded', 'true')
      expect(otherButton()).toHaveAttribute('aria-controls', dialog.id)
      expect(within(dialog).getByLabelText('Desde')).toHaveValue('2026-12-08')
      expect(within(dialog).getByLabelText('Hasta')).toHaveValue('2026-12-08')
      expect(onChange).not.toHaveBeenCalled()
      expect(within(dialog).getByText('Hasta 90 días por consulta.')).toBeInTheDocument()
      await userEvent.click(within(dialog).getByRole('button', { name: 'Aplicar' }))
      expect(onChange).toHaveBeenCalledWith({ preset: 'custom', from: '2026-12-08', to: '2026-12-08' })
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('al abrir, el foco pasa a "Desde"', async () => {
      setup()
      await userEvent.click(otherButton())
      expect(screen.getByLabelText('Desde')).toHaveFocus()
    })

    it('Escape cierra el panel, devuelve el foco a "Otro" y no aplica nada', async () => {
      const onChange = setup()
      await userEvent.click(otherButton())
      await userEvent.keyboard('{Escape}')
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(otherButton()).toHaveFocus()
      expect(otherButton()).toHaveAttribute('aria-expanded', 'false')
      expect(onChange).not.toHaveBeenCalled()
    })

    it('un clic fuera cierra el panel', async () => {
      setup()
      await userEvent.click(otherButton())
      await userEvent.click(screen.getByRole('button', { name: 'Afuera' }))
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('volver a pulsar "Otro" lo cierra', async () => {
      setup()
      await userEvent.click(otherButton())
      await userEvent.click(otherButton())
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(otherButton()).toHaveFocus()
    })

    it('Tab fuera del panel lo cierra', async () => {
      setup()
      await userEvent.click(otherButton())
      // Desde → Hasta → Aplicar → fuera del control.
      await userEvent.tab()
      await userEvent.tab()
      await userEvent.tab()
      expect(screen.getByRole('button', { name: 'Afuera' })).toHaveFocus()
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('con un rango propio aplicado, "Otro" muestra el rango corto sin abrir nada', () => {
      setup({ preset: 'custom', from: '2026-09-11', to: '2026-12-09' })
      expect(otherButton()).toHaveTextContent('11 sep – 9 dic')
      expect(otherButton()).toHaveAccessibleName('Otro, 11 sep – 9 dic')
      expect(otherButton()).toHaveAttribute('aria-pressed', 'true')
      expect(screen.queryByLabelText('Desde')).toBeNull()
    })

    it('al abrir con un rango propio, el panel trae sus fechas', async () => {
      setup({ preset: 'custom', from: '2026-11-01', to: '2026-11-30' })
      await userEvent.click(otherButton())
      expect(screen.getByLabelText('Desde')).toHaveValue('2026-11-01')
      expect(screen.getByLabelText('Hasta')).toHaveValue('2026-11-30')
    })

    it('fechas al revés: lo dice, marca el campo y no deja aplicar', async () => {
      const onChange = setup({ preset: 'custom', from: '2026-12-01', to: '2026-12-05' })
      await userEvent.click(otherButton())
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
      await userEvent.click(otherButton())
      const from = screen.getByLabelText('Desde')
      await userEvent.clear(from)
      await userEvent.type(from, '2026-01-01')
      expect(screen.getByRole('alert')).toHaveTextContent('El rango máximo es de 90 días.')
      expect(screen.getByRole('button', { name: 'Aplicar' })).toBeDisabled()
    })

    it('no deja elegir una fecha futura (el tope es hoy)', async () => {
      setup({ preset: 'custom', from: '2026-12-01', to: '2026-12-05' })
      await userEvent.click(otherButton())
      expect(screen.getByLabelText('Hasta')).toHaveAttribute('max', '2026-12-08')
    })
  })

  describe('"Otro" en línea (celular y hojas)', () => {
    it('abre las fechas debajo del selector, sin diálogo, y no cambia el texto del botón', async () => {
      const onChange = setup(SEVEN_DAYS, 'inline')
      await userEvent.click(otherButton())
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(otherButton()).not.toHaveAttribute('aria-expanded')
      expect(screen.getByLabelText('Desde')).toHaveValue('2026-12-08')
      await userEvent.click(screen.getByRole('button', { name: 'Aplicar' }))
      expect(onChange).toHaveBeenCalledWith({ preset: 'custom', from: '2026-12-08', to: '2026-12-08' })
    })

    it('un rango propio ya aplicado muestra sus fechas y deja "Otro" con su nombre', () => {
      setup({ preset: 'custom', from: '2026-11-01', to: '2026-11-30' }, 'inline')
      expect(screen.getByLabelText('Desde')).toHaveValue('2026-11-01')
      expect(screen.getByLabelText('Hasta')).toHaveValue('2026-11-30')
      expect(within(group()).getByRole('button', { name: 'Otro' })).toHaveAttribute('aria-pressed', 'true')
    })
  })
})
