import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { computeOnboardingReminders } from '@/helpers/onboarding'
import { renderWithProviders } from '@/test/renderWithProviders'
import { SetupReminders } from './SetupReminders'

const ALL = computeOnboardingReminders({
  vehicleCount: 0,
  isHouseholdHead: true,
  householdMemberCount: 1,
  hasPhone: false,
  device: { installed: false, notifications: 'pending' },
})

describe('SetupReminders (Te falta completar)', () => {
  it('no pinta nada cuando no queda nada pendiente', () => {
    const { container } = renderWithProviders(<SetupReminders reminders={[]} onInvite={vi.fn()} onDismiss={vi.fn()} />)

    expect(container).toBeEmptyDOMElement()
  })

  it('lista lo pendiente; las acciones llevan a su pantalla o abren la invitación', async () => {
    const onInvite = vi.fn()
    renderWithProviders(<SetupReminders reminders={ALL} onInvite={onInvite} onDismiss={vi.fn()} />)

    expect(screen.getByRole('region', { name: 'Te falta completar' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Registrar: Registra tu vehículo' })).toHaveAttribute('href', '/vehicles?new=1')
    expect(screen.getByRole('link', { name: 'Agregar: Agrega tu teléfono' })).toHaveAttribute('href', '/my-profile')

    await userEvent.click(screen.getByRole('button', { name: 'Invitar: Invita a tu familia' }))
    expect(onInvite).toHaveBeenCalledTimes(1)
  })

  it('incluye "Instala Vigilia y activa los avisos" y lleva a la pantalla de dónde recibir avisos', () => {
    renderWithProviders(<SetupReminders reminders={ALL} onInvite={vi.fn()} onDismiss={vi.fn()} />)

    expect(screen.getByText('Instala Vigilia y activa los avisos')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Activar: Instala Vigilia y activa los avisos' })).toHaveAttribute(
      'href',
      '/profile/notifications/devices',
    )
  })

  it('en el foco, la acción principal va antes que "Descartar"', () => {
    renderWithProviders(<SetupReminders reminders={ALL} onInvite={vi.fn()} onDismiss={vi.fn()} />)

    const action = screen.getByRole('link', { name: 'Agregar: Agrega tu teléfono' })
    const dismiss = screen.getByRole('button', { name: 'Descartar: Agrega tu teléfono' })
    expect(action.compareDocumentPosition(dismiss) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('"Agrega tu teléfono" se puede descartar; los demás no traen "Descartar"', async () => {
    const onDismiss = vi.fn()
    renderWithProviders(<SetupReminders reminders={ALL} onInvite={vi.fn()} onDismiss={onDismiss} />)

    expect(screen.getAllByRole('button', { name: /^Descartar:/ })).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: 'Descartar: Agrega tu teléfono' }))

    expect(onDismiss).toHaveBeenCalledWith('phone')
  })
})
