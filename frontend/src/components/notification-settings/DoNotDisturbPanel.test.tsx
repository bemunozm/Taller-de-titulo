import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { DoNotDisturbSettings } from '@/types/notificationSettings'
import { DoNotDisturbPanel } from './DoNotDisturbPanel'

const SETTINGS: DoNotDisturbSettings = {
  enabled: true,
  from: '22:00',
  to: '07:00',
  allowUrgent: true,
  timeZone: 'America/Santiago',
  activeNow: false,
}

describe('DoNotDisturbPanel', () => {
  it('apagar "No molestar" guarda al instante con el resto igual', async () => {
    const onChange = vi.fn()
    render(<DoNotDisturbPanel settings={SETTINGS} onChange={onChange} variant="sheet" />)
    await userEvent.click(screen.getByRole('switch', { name: 'No molestar' }))
    expect(onChange).toHaveBeenCalledWith({ enabled: false, from: '22:00', to: '07:00', allowUrgent: true })
  })

  it('cambiar la hora de inicio guarda el nuevo horario', async () => {
    const onChange = vi.fn()
    render(<DoNotDisturbPanel settings={SETTINGS} onChange={onChange} variant="sheet" />)
    await userEvent.selectOptions(screen.getByLabelText('Desde'), '23:00')
    expect(onChange).toHaveBeenCalledWith({ enabled: true, from: '23:00', to: '07:00', allowUrgent: true })
  })

  it('un inicio igual al término se avisa aquí y no se manda', async () => {
    const onChange = vi.fn()
    render(<DoNotDisturbPanel settings={SETTINGS} onChange={onChange} variant="sheet" />)
    await userEvent.selectOptions(screen.getByLabelText('Hasta'), '22:00')
    expect(screen.getByRole('alert')).toHaveTextContent('El inicio y el término no pueden ser iguales.')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('con "No molestar" apagado el horario no se puede editar', () => {
    render(<DoNotDisturbPanel settings={{ ...SETTINGS, enabled: false }} onChange={vi.fn()} variant="card" />)
    expect(screen.getByLabelText('Desde')).toBeDisabled()
    expect(screen.getByLabelText('Hasta')).toBeDisabled()
  })

  it('"Lo urgente suena igual" cambia solo ese ajuste', async () => {
    const onChange = vi.fn()
    render(<DoNotDisturbPanel settings={SETTINGS} onChange={onChange} variant="card" />)
    await userEvent.click(screen.getByRole('switch', { name: 'Lo urgente suena igual' }))
    expect(onChange).toHaveBeenCalledWith({ enabled: true, from: '22:00', to: '07:00', allowUrgent: false })
  })

  it('dice cuando está silenciando ahora mismo', () => {
    render(<DoNotDisturbPanel settings={{ ...SETTINGS, activeNow: true }} onChange={vi.fn()} variant="sheet" />)
    expect(screen.getByText(/Ahora mismo está silenciando/)).toBeInTheDocument()
  })
})
