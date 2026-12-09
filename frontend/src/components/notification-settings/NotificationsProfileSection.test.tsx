import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { renderWithProviders } from '@/test/renderWithProviders'
import { NotificationsProfileSection } from './NotificationsProfileSection'

describe('NotificationsProfileSection (Mi perfil › Avisos)', () => {
  it('lleva a "Qué me avisan" y a "Dónde recibo avisos"', () => {
    renderWithProviders(<NotificationsProfileSection />)

    expect(screen.getByRole('link', { name: /qué me avisan/i })).toHaveAttribute('href', '/profile/notifications')
    expect(screen.getByRole('link', { name: /dónde recibo avisos/i })).toHaveAttribute('href', '/profile/notifications/devices')
  })

  it('ya no promete correo, SMS ni resumen semanal (no existen)', () => {
    renderWithProviders(<NotificationsProfileSection />)

    expect(screen.queryByText(/correo|email|sms|resumen semanal/i)).not.toBeInTheDocument()
    expect(screen.queryAllByRole('switch')).toHaveLength(0)
  })
})
