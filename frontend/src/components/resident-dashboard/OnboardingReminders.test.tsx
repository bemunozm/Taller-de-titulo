import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { computeOnboardingReminders } from '@/helpers/onboarding'
import { renderWithProviders } from '@/test/renderWithProviders'
import { OnboardingReminders } from './OnboardingReminders'

const ALL = computeOnboardingReminders({
  vehicleCount: 0,
  isHouseholdHead: true,
  householdMemberCount: 1,
  hasPhone: false,
  device: { installed: false, notifications: 'pending' },
})

describe('OnboardingReminders', () => {
  it('no pinta nada cuando no queda nada pendiente', () => {
    const { container } = renderWithProviders(<OnboardingReminders reminders={[]} onInvite={vi.fn()} />)

    expect(container).toBeEmptyDOMElement()
  })

  it('lista lo pendiente; las acciones llevan a su pantalla o abren la invitación', async () => {
    const onInvite = vi.fn()
    renderWithProviders(<OnboardingReminders reminders={ALL} onInvite={onInvite} />)

    expect(screen.getByRole('heading', { name: 'Para terminar de configurar tu cuenta' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Registrar: Registra tu vehículo' })).toHaveAttribute('href', '/vehicles?new=1')
    expect(screen.getByRole('link', { name: 'Agregar: Agrega tu teléfono' })).toHaveAttribute('href', '/my-profile')

    await userEvent.click(screen.getByRole('button', { name: 'Invitar: Invita a tu familia' }))
    expect(onInvite).toHaveBeenCalledTimes(1)
  })

  it('incluye "Instala Vigilia y activa los avisos" y lleva a la pantalla de dónde recibir avisos', () => {
    renderWithProviders(<OnboardingReminders reminders={ALL} onInvite={vi.fn()} />)

    expect(screen.getByText('Instala Vigilia y activa los avisos')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Activar: Instala Vigilia y activa los avisos' })).toHaveAttribute('href', '/profile/notifications/devices')
  })

  it('"Agrega tu teléfono" se puede descartar; los demás no traen "Descartar"', async () => {
    const onDismiss = vi.fn()
    renderWithProviders(<OnboardingReminders reminders={ALL} onInvite={vi.fn()} onDismiss={onDismiss} />)

    expect(screen.getAllByRole('button', { name: /^Descartar:/ })).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: 'Descartar: Agrega tu teléfono' }))

    expect(onDismiss).toHaveBeenCalledWith('phone')
  })

  it('sin onDismiss no ofrece descartar', () => {
    renderWithProviders(<OnboardingReminders reminders={ALL} onInvite={vi.fn()} />)

    expect(screen.queryByRole('button', { name: /^Descartar:/ })).not.toBeInTheDocument()
  })
})
