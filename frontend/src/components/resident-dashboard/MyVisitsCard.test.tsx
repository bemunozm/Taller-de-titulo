import { describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Visit } from '@/types/index'
import { renderWithProviders } from '@/test/renderWithProviders'
import { MyVisitsCard } from './MyVisitsCard'

function makeVisit(overrides: Partial<Visit>): Visit {
  return {
    id: '00000000-0000-4000-8000-000000000000',
    type: 'pedestrian',
    status: 'pending',
    visitorName: 'Visitante',
    usedCount: 0,
    maxUses: null,
    qrCode: null,
    validFrom: new Date('2026-10-09T12:00:00Z'),
    validUntil: new Date('2026-10-09T20:00:00Z'),
    createdAt: new Date('2026-10-08T11:00:00Z'),
    updatedAt: new Date('2026-10-08T11:00:00Z'),
    ...overrides,
  }
}

describe('MyVisitsCard', () => {
  it('lista las solicitudes en espera como tales, no como visitas programadas', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <MyVisitsCard
        activeVisits={[]}
        upcomingVisits={[
          makeVisit({ id: '22222222-2222-4222-8222-222222222222', visitorName: 'Bruno Aprobado' }),
        ]}
        awaitingApprovalVisits={[
          makeVisit({
            id: '11111111-1111-4111-8111-111111111111',
            status: 'awaiting_approval',
            visitorName: 'Ana Solicitud',
          }),
        ]}
        recentCompletedVisits={[]}
        loading={false}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Próximas (2)' }))

    const awaitingItem = screen.getByRole('link', { name: /Ana Solicitud/ })
    expect(awaitingItem).toHaveTextContent('Por aprobar')
    expect(awaitingItem).not.toHaveTextContent('Esperada')
    expect(awaitingItem).toHaveTextContent(/Solicitada:/)

    const scheduledItem = screen.getByRole('link', { name: /Bruno Aprobado/ })
    expect(scheduledItem).toHaveTextContent('Esperada')
    expect(scheduledItem).not.toHaveTextContent('Por aprobar')
  })

  it('muestra la patente solicitada de una visita vehicular que aún no tiene vehículo', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <MyVisitsCard
        activeVisits={[]}
        upcomingVisits={[]}
        awaitingApprovalVisits={[
          makeVisit({
            id: '33333333-3333-4333-8333-333333333333',
            type: 'vehicular',
            status: 'awaiting_approval',
            visitorName: 'Elena Solicitud',
            vehicle: null,
            requestedPlate: 'WXYZ34',
          }),
        ]}
        recentCompletedVisits={[]}
        loading={false}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Próximas (1)' }))

    expect(screen.getByRole('link', { name: /Elena Solicitud/ })).toHaveTextContent('WXYZ34')
  })
})

describe('MyVisitsCard: QR solo con qrCode (P5.C)', () => {
  function renderActive(qrCode: string | null) {
    renderWithProviders(
      <MyVisitsCard
        activeVisits={[
          makeVisit({ id: '44444444-4444-4444-8444-444444444444', status: 'active', visitorName: 'Clara QR', qrCode }),
        ]}
        upcomingVisits={[]}
        awaitingApprovalVisits={[]}
        recentCompletedVisits={[]}
        loading={false}
      />,
    )
    return screen.getByRole('link', { name: /Clara QR/ })
  }

  it('con qrCode (familia del anfitrión) indica el QR generado', () => {
    expect(renderActive('a1b2c3d4')).toHaveTextContent('Código QR generado')
  })

  it('con qrCode null (no es de la familia) no lo menciona', () => {
    expect(renderActive(null)).not.toHaveTextContent('Código QR generado')
  })
})

describe('MyVisitsCard: destinos de los enlaces', () => {
  it('una visita abre su pase (/visits?visit=<id>) y una solicitud sin aprobar va a la lista', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <MyVisitsCard
        activeVisits={[makeVisit({ id: '44444444-4444-4444-8444-444444444444', status: 'active', visitorName: 'Clara Activa' })]}
        upcomingVisits={[makeVisit({ id: '22222222-2222-4222-8222-222222222222', visitorName: 'Bruno Esperado' })]}
        awaitingApprovalVisits={[
          makeVisit({ id: '11111111-1111-4111-8111-111111111111', status: 'awaiting_approval', visitorName: 'Ana Solicitud' }),
        ]}
        recentCompletedVisits={[
          makeVisit({ id: '55555555-5555-4555-8555-555555555555', status: 'completed', visitorName: 'Dora Finalizada' }),
        ]}
        loading={false}
      />,
    )

    const activeLink = screen.getByRole('link', { name: /Clara Activa/ })
    expect(activeLink).toHaveAttribute('href', '/visits?visit=44444444-4444-4444-8444-444444444444')
    expect(activeLink).toHaveTextContent('En el condominio')

    await user.click(screen.getByRole('button', { name: 'Próximas (2)' }))
    expect(screen.getByRole('link', { name: /Bruno Esperado/ })).toHaveAttribute(
      'href',
      '/visits?visit=22222222-2222-4222-8222-222222222222',
    )
    expect(screen.getByRole('link', { name: /Ana Solicitud/ })).toHaveAttribute('href', '/visits')

    await user.click(screen.getByRole('button', { name: 'Recientes (1)' }))
    const recentLink = screen.getByRole('link', { name: /Dora Finalizada/ })
    expect(recentLink).toHaveAttribute('href', '/visits?visit=55555555-5555-4555-8555-555555555555')
    expect(recentLink).toHaveTextContent('Finalizada')
  })

  it('"Crear primera visita" abre el formulario (/visits?new=1)', () => {
    renderWithProviders(
      <MyVisitsCard
        activeVisits={[]}
        upcomingVisits={[]}
        awaitingApprovalVisits={[]}
        recentCompletedVisits={[]}
        loading={false}
      />,
    )

    expect(screen.getByRole('link', { name: 'Crear primera visita' })).toHaveAttribute('href', '/visits?new=1')
  })
})
