import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { computeFaceReminder } from '@/helpers/biometrics'
import { makeHousehold } from '@/test/homeFixtures'
import { makeBiometricState } from '@/test/biometricsFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import { HouseholdCard } from './HouseholdCard'

const reminder = computeFaceReminder({ state: makeBiometricState(), to: '/my-profile#reconocimiento' })

function renderCard(props: Partial<Parameters<typeof HouseholdCard>[0]> = {}) {
  return renderWithProviders(
    <HouseholdCard
      title="Tu casa"
      section={{ ok: true, data: makeHousehold() }}
      loading={false}
      onRetry={() => undefined}
      link={null}
      {...props}
    />,
  )
}

describe('HouseholdCard', () => {
  it('sin recordatorio no dibuja la fila del rostro', () => {
    renderCard()
    const card = screen.getByRole('region', { name: 'Tu casa' })
    expect(within(card).getByText('Casa 22')).toBeInTheDocument()
    expect(within(card).queryByRole('group', { name: 'Reconocimiento en el acceso' })).not.toBeInTheDocument()
  })

  it('con recordatorio muestra título, detalle, el enlace a Mi perfil y "Descartar"', async () => {
    const onDismiss = vi.fn()
    expect(reminder).not.toBeNull()
    renderCard({ faceReminder: reminder, onDismissFaceReminder: onDismiss })

    const row = screen.getByRole('group', { name: 'Reconocimiento en el acceso' })
    expect(within(row).getByText(reminder!.detail)).toBeInTheDocument()
    expect(within(row).getByRole('link', { name: 'Configurar: Reconocimiento en el acceso' })).toHaveAttribute('href', '/my-profile#reconocimiento')
    await userEvent.setup().click(within(row).getByRole('button', { name: 'Descartar: Reconocimiento en el acceso' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})
