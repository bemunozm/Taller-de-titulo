import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Visit } from '@/types/index'
import { makeAgendaVisit } from './agendaTestData'
import { VisitPassSheet } from './VisitPassSheet'

const permissionsState = vi.hoisted(() => ({ permissions: [] as string[] }))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (permission: string) => permissionsState.permissions.includes(permission),
    isSuperAdmin: false,
    user: undefined,
    isLoading: false,
  }),
}))

function renderSheet(visit: Visit | null) {
  render(<VisitPassSheet visit={visit} onClose={vi.fn()} onEdit={vi.fn()} onCancel={vi.fn()} />)
}

beforeEach(() => {
  permissionsState.permissions = ['visits.update']
})

describe('VisitPassSheet: código para dictar', () => {
  it('con código corto lo muestra agrupado bajo el QR, con su botón de copiar', () => {
    renderSheet(makeAgendaVisit({ qrCode: 'qr-credencial', shortCode: 'K7MQ2RX9' }))

    expect(screen.getByRole('img', { name: 'Código QR de la visita' })).toBeInTheDocument()
    expect(screen.getByText('O DICTA ESTE CÓDIGO')).toBeInTheDocument()
    expect(screen.getByText('K7MQ-2RX9')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copiar el código' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Compartir código' })).toBeInTheDocument()
  })

  it('sin código corto (pase anterior) queda como hoy: QR y compartir, sin el código', () => {
    renderSheet(makeAgendaVisit({ qrCode: 'qr-credencial', shortCode: null }))

    expect(screen.getByRole('img', { name: 'Código QR de la visita' })).toBeInTheDocument()
    expect(screen.queryByText('O DICTA ESTE CÓDIGO')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Compartir código' })).toBeInTheDocument()
  })

  it('si el código no llega a quien consulta (otra familia) no hay QR ni código corto', () => {
    renderSheet(makeAgendaVisit({ qrCode: null, shortCode: null }))

    expect(screen.queryByRole('img', { name: 'Código QR de la visita' })).not.toBeInTheDocument()
    expect(screen.queryByText('O DICTA ESTE CÓDIGO')).not.toBeInTheDocument()
    expect(screen.getByText('El código lo reciben solo el anfitrión y su familia.')).toBeInTheDocument()
  })
})
