import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getLookupErrorVerdict, getVisitVerdict, type ScanAction } from '@/helpers/scanVerdict'
import type { RegisterState, ScanOutcome } from '@/hooks/qrScannerMachine'
import type { Visit } from '@/types/index'
import { ScanResult } from './ScanResult'

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }))

const permissions = vi.hoisted(() => ({ canCheckIn: true, canCheckOut: true }))
vi.mock('@/hooks/useVisitPermissions', () => ({
  useVisitPermissions: () => ({ canCreate: false, canUpdate: false, canDelete: false, ...permissions }),
}))

const NOW = new Date(2026, 11, 5, 18, 0)

function at(hours: number, minutes = 0, day = 5): Date {
  return new Date(2026, 11, day, hours, minutes)
}

function makeVisit(overrides: Partial<Visit> = {}): Visit {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    type: 'pedestrian',
    status: 'pending',
    visitorName: 'María González',
    usedCount: 0,
    maxUses: 2,
    validFrom: at(17),
    validUntil: at(23),
    createdAt: at(12),
    updatedAt: at(12),
    host: { id: 'host-1', name: 'Camila Rojas' },
    family: { unit: { identifier: '14', number: '14', type: 'Casa' } } as Visit['family'],
    ...overrides,
  }
}

interface Handlers {
  onRegister: (action: ScanAction) => void
  onDismiss: () => void
  onRetry: () => void
  onManual: () => void
}

function renderVisit(
  visit: Visit,
  register: RegisterState = { status: 'idle' },
  extra: Partial<React.ComponentProps<typeof ScanResult>> = {},
): Handlers {
  const outcome: ScanOutcome = { kind: 'visit', visit, readAt: NOW }
  const handlers: Handlers = { onRegister: vi.fn<(action: ScanAction) => void>(), onDismiss: vi.fn(), onRetry: vi.fn(), onManual: vi.fn() }
  render(<ScanResult outcome={outcome} verdict={getVisitVerdict(visit, NOW)} register={register} {...handlers} {...extra} />)
  return handlers
}

function renderError(status: number | null): Handlers {
  const outcome: ScanOutcome = { kind: 'error', status, readAt: NOW }
  const handlers: Handlers = { onRegister: vi.fn<(action: ScanAction) => void>(), onDismiss: vi.fn(), onRetry: vi.fn(), onManual: vi.fn() }
  render(<ScanResult outcome={outcome} verdict={getLookupErrorVerdict(status)} register={{ status: 'idle' }} {...handlers} />)
  return handlers
}

beforeEach(() => {
  permissions.canCheckIn = true
  permissions.canCheckOut = true
})

describe('ScanResult: una visita que puede entrar', () => {
  it('muestra el veredicto, el pase de la visita con su anfitrión y casa, y la acción', () => {
    renderVisit(makeVisit())

    expect(screen.getByRole('status')).toHaveTextContent('Puede entrar')
    expect(screen.getByRole('status')).toHaveTextContent('Pase vigente hasta las 23:00')
    expect(screen.getByRole('heading', { name: 'María González' })).toBeInTheDocument()
    expect(screen.getByText('Visita a Camila Rojas')).toBeInTheDocument()
    expect(screen.getByText('Casa 14')).toBeInTheDocument()
    expect(screen.getByText('Hoy, 17:00 a 23:00')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Registrar entrada' })).toBeInTheDocument()
  })

  it('el foco llega al veredicto al aparecer', () => {
    renderVisit(makeVisit())

    expect(screen.getByRole('status')).toHaveFocus()
  })

  it('"Registrar entrada" es un toque: llama a la acción de entrada', async () => {
    const { onRegister } = renderVisit(makeVisit())

    await userEvent.setup().click(screen.getByRole('button', { name: 'Registrar entrada' }))

    expect(onRegister).toHaveBeenCalledTimes(1)
    expect(onRegister).toHaveBeenCalledWith('check-in')
  })

  it('mientras registra, el botón dice "Registrando…" y no se puede tocar de nuevo', () => {
    renderVisit(makeVisit(), { status: 'saving' })

    const button = screen.getByRole('button', { name: 'Registrando…' })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('button', { name: 'Escanear otro código' })).toBeDisabled()
  })

  it('si el servidor rechaza el registro muestra el motivo bajo el botón, como alerta', () => {
    renderVisit(makeVisit(), {
      status: 'error',
      message: 'La visita cambió mientras se registraba la entrada; vuelve a intentarlo',
    })

    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo registrar la entrada')
    expect(screen.getByRole('alert')).toHaveTextContent('La visita cambió mientras se registraba la entrada; vuelve a intentarlo')
    expect(screen.getByRole('button', { name: 'Registrar entrada' })).toBeEnabled()
  })

  it('si la visita cambió tras un fallo, lo avisa y deja el botón deshabilitado hasta que se libere', () => {
    const inside = makeVisit({ status: 'active', usedCount: 1, entryTime: at(16, 5) })
    renderVisit(inside, { status: 'error', message: 'La visita cambió' }, { actionChanged: true, actionLocked: true })

    expect(screen.getAllByRole('alert')[0]).toHaveTextContent('Esta visita cambió. Revisa antes de registrar.')
    expect(screen.getByRole('button', { name: 'Registrar salida' })).toBeDisabled()
  })

  it('pasado el bloqueo, el aviso sigue y la acción se puede tocar', () => {
    const inside = makeVisit({ status: 'active', usedCount: 1, entryTime: at(16, 5) })
    renderVisit(inside, { status: 'error', message: 'La visita cambió' }, { actionChanged: true, actionLocked: false })

    expect(screen.getAllByRole('alert')[0]).toHaveTextContent('Esta visita cambió. Revisa antes de registrar.')
    expect(screen.getByRole('button', { name: 'Registrar salida' })).toBeEnabled()
  })

  it('"Escanear otro código" cierra el resultado', async () => {
    const { onDismiss } = renderVisit(makeVisit())

    await userEvent.setup().click(screen.getByRole('button', { name: 'Escanear otro código' }))

    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('sin permiso de check-in no ofrece la acción y lo explica', () => {
    permissions.canCheckIn = false
    renderVisit(makeVisit())

    expect(screen.queryByRole('button', { name: 'Registrar entrada' })).not.toBeInTheDocument()
    expect(screen.getByText('Tu cuenta no puede registrar entradas. Avisa a la administración.')).toBeInTheDocument()
  })
})

describe('ScanResult: una visita que está adentro', () => {
  it('ofrece la salida, en versión discreta', async () => {
    const { onRegister } = renderVisit(makeVisit({ status: 'active', usedCount: 1, entryTime: at(16, 5) }))

    expect(screen.getByRole('status')).toHaveTextContent('Está adentro')
    await userEvent.setup().click(screen.getByRole('button', { name: 'Registrar salida' }))

    expect(onRegister).toHaveBeenCalledWith('check-out')
    expect(screen.queryByRole('button', { name: 'Registrar entrada' })).not.toBeInTheDocument()
  })

  it('con el error de salida del servidor dice "No se pudo registrar la salida"', () => {
    renderVisit(makeVisit({ status: 'active', usedCount: 1 }), { status: 'error', message: 'Ya salió' })

    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo registrar la salida')
  })
})

describe('ScanResult: visitas que no pueden entrar', () => {
  it.each([
    ['cancelada', makeVisit({ status: 'cancelled' }), 'Camila Rojas canceló esta visita'],
    ['rechazada', makeVisit({ status: 'denied' }), 'El residente rechazó esta visita'],
    ['vencida', makeVisit({ status: 'expired', validUntil: at(23, 0, 4) }), 'El pase venció ayer a las 23:00'],
    ['esperando respuesta', makeVisit({ status: 'awaiting_approval' }), 'Camila Rojas aún no aprueba esta visita'],
  ])('%s: sin acción de registro, solo "Escanear otro código"', (_label, visit, reason) => {
    renderVisit(visit)

    expect(screen.getByRole('status')).toHaveTextContent(reason)
    expect(screen.queryByRole('button', { name: /Registrar/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Escanear otro código' })).toBeInTheDocument()
  })

  it('no dice "Visita encontrada" con un visto verde: el veredicto manda', () => {
    renderVisit(makeVisit({ status: 'cancelled' }))

    expect(screen.queryByText(/Visita encontrada/i)).not.toBeInTheDocument()
  })
})

describe('ScanResult: errores de la búsqueda', () => {
  it('un código desconocido ofrece escribirlo', async () => {
    const { onManual } = renderError(404)

    expect(screen.getByRole('status')).toHaveTextContent('No reconocemos este código')
    await userEvent.setup().click(screen.getByRole('button', { name: 'Escribir el código' }))

    expect(onManual).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('heading')).not.toBeInTheDocument()
  })

  it('sin conexión ofrece "Reintentar", que conserva el código leído', async () => {
    const { onRetry } = renderError(null)

    expect(screen.getByRole('status')).toHaveTextContent('Revisa la conexión de este equipo')
    await userEvent.setup().click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('sin permiso para validar pases lo dice, sin acciones de registro', () => {
    renderError(403)

    expect(screen.getByRole('status')).toHaveTextContent('Tu cuenta no puede validar pases')
    expect(screen.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Registrar/ })).not.toBeInTheDocument()
  })
})
