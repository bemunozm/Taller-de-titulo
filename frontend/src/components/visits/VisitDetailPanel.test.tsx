import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Visit } from '@/types/index'
import { AGENDA_NOW, makeAgendaVisit, makeAgendaVisits } from './agendaTestData'
import { VisitDetailPanel } from './VisitDetailPanel'

const permissionsState = vi.hoisted(() => ({ permissions: [] as string[] }))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (permission: string) => permissionsState.permissions.includes(permission),
    isSuperAdmin: false,
    user: undefined,
    isLoading: false,
  }),
}))

function handlers() {
  return { onClose: vi.fn(), onCheck: vi.fn(), onEdit: vi.fn(), onCancel: vi.fn(), onDelete: vi.fn() }
}

function renderPanel(visit: Visit | null, fns = handlers(), busy = false) {
  render(<VisitDetailPanel visit={visit} now={AGENDA_NOW} busy={busy} {...fns} />)
  return fns
}

const byName = (name: string) => {
  const visit = makeAgendaVisits().find((item) => item.visitorName === name)
  if (!visit) throw new Error(name)
  return visit
}

beforeEach(() => {
  permissionsState.permissions = ['visits.update', 'visits.delete', 'visits.check-in', 'visits.check-out']
})

describe('VisitDetailPanel', () => {
  it('sin selección muestra un estado vacío discreto', () => {
    renderPanel(null)

    expect(screen.getByText('Elige una visita para ver su detalle')).toBeInTheDocument()
    expect(screen.queryByRole('article')).not.toBeInTheDocument()
  })

  it('sin código: pie con candado y la explicación', () => {
    renderPanel(byName('María González'))

    expect(screen.getByRole('article', { name: 'María González' })).toBeInTheDocument()
    expect(
      screen.getByText('El código lo tienen solo el anfitrión y su familia. Regístrala a mano o escanea el código del visitante.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: 'Código QR de la visita' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Compartir código' })).not.toBeInTheDocument()
  })

  it('con código (visita de la familia del usuario): QR, compartir y guardar', () => {
    renderPanel(makeAgendaVisit({ qrCode: 'qr-credencial' }))

    expect(screen.getByRole('img', { name: 'Código QR de la visita' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Compartir código' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Guardar como imagen' })).toBeInTheDocument()
    expect(screen.queryByText(/El código lo tienen solo/)).not.toBeInTheDocument()
  })

  it('con código corto: "O DICTA ESTE CÓDIGO" y el código agrupado bajo el QR, con botón de copiar', () => {
    renderPanel(makeAgendaVisit({ qrCode: 'qr-credencial', shortCode: 'K7MQ2RX9' }))

    expect(screen.getByText('O DICTA ESTE CÓDIGO')).toBeInTheDocument()
    expect(screen.getByText('K7MQ-2RX9')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copiar el código' })).toBeInTheDocument()
  })

  it('sin código corto todo queda como antes: QR, compartir y guardar, sin la sección del código', () => {
    renderPanel(makeAgendaVisit({ qrCode: 'qr-credencial', shortCode: null }))

    expect(screen.getByRole('img', { name: 'Código QR de la visita' })).toBeInTheDocument()
    expect(screen.queryByText('O DICTA ESTE CÓDIGO')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Copiar el código' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Compartir código' })).toBeInTheDocument()
  })

  it('si el QR no llega (otra familia) tampoco se muestra el código corto', () => {
    renderPanel(makeAgendaVisit({ qrCode: null, shortCode: null }))

    expect(screen.queryByText('O DICTA ESTE CÓDIGO')).not.toBeInTheDocument()
  })

  it('datos: Va a, RUT, Teléfono y Motivo; omite los vacíos', () => {
    renderPanel(makeAgendaVisit({ visitorPhone: '+56955550142', reason: 'Cumpleaños', host: { id: '55555555-5555-4555-8555-555555555599', name: 'Camila Rojas' } }))

    const terms = screen.getAllByRole('term').map((term) => term.textContent)
    expect(terms).toEqual(expect.arrayContaining(['Va a', 'RUT', 'Teléfono', 'Motivo']))
    expect(screen.getByText('+56955550142')).toBeInTheDocument()
    expect(screen.getByText('Cumpleaños')).toBeInTheDocument()
  })

  it('omite los datos que no hay', () => {
    renderPanel(makeAgendaVisit({ visitorRut: null, visitorPhone: null, reason: null }))

    const terms = screen.getAllByRole('term').map((term) => term.textContent)
    expect(terms).not.toContain('RUT')
    expect(terms).not.toContain('Teléfono')
    expect(terms).not.toContain('Motivo')
  })

  it('actividad: invitación creada y "Aún no ingresa"', () => {
    renderPanel(byName('María González'))

    expect(screen.getByText('Invitación creada')).toBeInTheDocument()
    expect(screen.getByText('Ayer a las 21:14')).toBeInTheDocument()
    expect(screen.getByText('Aún no ingresa')).toBeInTheDocument()
  })

  it('actividad: entró y salió', () => {
    renderPanel(
      makeAgendaVisit({ status: 'completed', entryTime: new Date(2026, 11, 5, 15, 12), exitTime: new Date(2026, 11, 5, 16, 40) }),
    )

    expect(screen.getByText('Entró a las 15:12')).toBeInTheDocument()
    expect(screen.getByText('Salió a las 16:40')).toBeInTheDocument()
    expect(screen.queryByText('Aún no ingresa')).not.toBeInTheDocument()
  })

  it('"Válida desde" cuando todavía no corresponde y sin botón de entrada', () => {
    renderPanel(byName('María González'))

    expect(screen.getByText('Válida desde las 18:00')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Registrar entrada' })).not.toBeInTheDocument()
  })

  it('entrada: pide confirmar en el mismo botón y luego avisa al padre', async () => {
    const user = userEvent.setup()
    const visit = byName('Pedro Soto')
    const fns = renderPanel(visit)

    await user.click(screen.getByRole('button', { name: 'Registrar entrada' }))
    expect(fns.onCheck).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Confirmar entrada' }))

    expect(fns.onCheck).toHaveBeenCalledWith('check-in', visit)
  })

  it('salida para quien está adentro', async () => {
    const user = userEvent.setup()
    const visit = byName('Ana Díaz')
    const fns = renderPanel(visit)

    await user.click(screen.getByRole('button', { name: 'Registrar salida' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar salida' }))

    expect(fns.onCheck).toHaveBeenCalledWith('check-out', visit)
  })

  it('ocupado: el botón muestra "Registrando…" y está bloqueado', () => {
    renderPanel(byName('Pedro Soto'), handlers(), true)

    expect(screen.getByRole('button', { name: 'Registrando…' })).toBeDisabled()
  })

  it('editar y cancelar con visits.update en una visita esperada; Eliminar no existe para una vigente', async () => {
    const user = userEvent.setup()
    const visit = byName('Pedro Soto')
    const fns = renderPanel(visit)

    await user.click(screen.getByRole('button', { name: 'Editar' }))
    await user.click(screen.getByRole('button', { name: 'Cancelar visita' }))

    expect(fns.onEdit).toHaveBeenCalledWith(visit)
    expect(fns.onCancel).toHaveBeenCalledWith(visit)
    expect(screen.queryByRole('button', { name: 'Eliminar' })).not.toBeInTheDocument()
  })

  it('Eliminar solo en el historial, con visits.delete', async () => {
    const user = userEvent.setup()
    const visit = makeAgendaVisit({ status: 'cancelled', validFrom: new Date(2026, 11, 4, 12, 0), validUntil: new Date(2026, 11, 4, 15, 0) })
    const fns = renderPanel(visit)

    await user.click(screen.getByRole('button', { name: 'Eliminar' }))

    expect(fns.onDelete).toHaveBeenCalledWith(visit)
  })

  it('una pendiente con la ventana vencida se ve vencida y se puede eliminar', () => {
    renderPanel(makeAgendaVisit({ validFrom: new Date(2026, 11, 5, 10, 0), validUntil: new Date(2026, 11, 5, 12, 0) }))

    expect(within(screen.getByRole('article')).getByText('Vencida')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Eliminar' })).toBeInTheDocument()
  })

  it.each([
    ['completed', 'Esta visita ya no tiene un código vigente.'],
    ['expired', 'Esta visita ya no tiene un código vigente.'],
    ['cancelled', 'Esta visita ya no tiene un código vigente.'],
    ['denied', 'Esta visita ya no tiene un código vigente.'],
    ['awaiting_approval', 'El código se genera cuando el residente aprueba la visita.'],
  ] as const)('candado sin código en %s: texto según el estado', (status, text) => {
    renderPanel(makeAgendaVisit({ status, qrCode: null }))

    expect(screen.getByText(text)).toBeInTheDocument()
    expect(screen.queryByText(/El código lo tienen solo/)).not.toBeInTheDocument()
  })

  it('en un estado con código vigente que no llegó explica que lo tiene la familia', () => {
    renderPanel(makeAgendaVisit({ status: 'active', qrCode: null, usedCount: 1 }))

    expect(screen.getByText(/El código lo tienen solo el anfitrión y su familia/)).toBeInTheDocument()
  })

  it('con reingreso se edita pero no se cancela', () => {
    renderPanel(byName('Jorge Mella'))

    expect(screen.getByRole('button', { name: 'Editar' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cancelar visita' })).not.toBeInTheDocument()
  })

  it('sin permisos no hay acciones', () => {
    permissionsState.permissions = []
    renderPanel(byName('Pedro Soto'))

    for (const name of ['Registrar entrada', 'Editar', 'Cancelar visita', 'Eliminar']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
    }
  })

  it('quien está adentro o por aprobar no se puede eliminar ni cancelar', () => {
    const { unmount } = render(
      <VisitDetailPanel visit={byName('Ana Díaz')} now={AGENDA_NOW} busy={false} {...handlers()} />,
    )
    expect(screen.queryByRole('button', { name: 'Eliminar' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cancelar visita' })).not.toBeInTheDocument()
    unmount()

    renderPanel(byName('Repartidor'))
    expect(screen.queryByRole('button', { name: 'Eliminar' })).not.toBeInTheDocument()
  })

  it('un historial finalizado (con ingresos) no se puede eliminar', () => {
    renderPanel(byName('Vieja Finalizada'))

    expect(within(screen.getByRole('article')).getByText('Finalizada')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Eliminar' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Editar' })).not.toBeInTheDocument()
  })

  it('el botón de cerrar avisa al padre', async () => {
    const user = userEvent.setup()
    const fns = renderPanel(byName('Pedro Soto'))

    await user.click(screen.getByRole('button', { name: 'Cerrar detalle' }))

    expect(fns.onClose).toHaveBeenCalledTimes(1)
  })
})
