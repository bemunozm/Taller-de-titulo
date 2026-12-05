import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { useRegisterArrivalCard } from '@/hooks/arrivalCardPresence'
import { renderWithProviders } from '@/test/renderWithProviders'
import { GlobalApprovalDialogs } from './GlobalApprovalDialogs'

vi.mock('@/components/VisitorApprovalDialog', () => ({
  VisitorApprovalDialog: () => <div data-testid="visitor-approval-dialog" />,
}))
vi.mock('@/components/UnknownVehicleApprovalDialog', () => ({
  UnknownVehicleApprovalDialog: () => <div data-testid="unknown-vehicle-dialog" />,
}))

function ArrivalCardStub() {
  useRegisterArrivalCard()
  return null
}

describe('GlobalApprovalDialogs', () => {
  it.each(['/digital-concierge', '/digital-concierge/'])('no monta diálogos de aprobación en el kiosko (%s)', (route) => {
    renderWithProviders(<GlobalApprovalDialogs />, { route })

    expect(screen.queryByTestId('visitor-approval-dialog')).not.toBeInTheDocument()
    expect(screen.queryByTestId('unknown-vehicle-dialog')).not.toBeInTheDocument()
  })

  it('los monta en el resto de la app', () => {
    renderWithProviders(<GlobalApprovalDialogs />, { route: '/visits' })

    expect(screen.getByTestId('visitor-approval-dialog')).toBeInTheDocument()
    expect(screen.getByTestId('unknown-vehicle-dialog')).toBeInTheDocument()
  })

  it('el diálogo de visitantes se aparta mientras la tarjeta de solicitudes de la vista de visitas está montada', () => {
    const { unmount } = renderWithProviders(
      <>
        <ArrivalCardStub />
        <GlobalApprovalDialogs />
      </>,
      { route: '/visits' },
    )

    expect(screen.queryByTestId('visitor-approval-dialog')).not.toBeInTheDocument()
    // Solo se aparta el de visitantes: el de vehículos desconocidos sigue activo.
    expect(screen.getByTestId('unknown-vehicle-dialog')).toBeInTheDocument()
    unmount()
  })

  it('vuelve a montarlo cuando la tarjeta se desmonta', () => {
    function Harness({ withCard }: { withCard: boolean }) {
      return (
        <>
          {withCard ? <ArrivalCardStub /> : null}
          <GlobalApprovalDialogs />
        </>
      )
    }
    const { rerender } = renderWithProviders(<Harness withCard />, { route: '/visits' })
    expect(screen.queryByTestId('visitor-approval-dialog')).not.toBeInTheDocument()

    rerender(<Harness withCard={false} />)

    expect(screen.getByTestId('visitor-approval-dialog')).toBeInTheDocument()
  })
})
