import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Visit } from '@/types/index'
import { renderWithProviders } from '@/test/renderWithProviders'
import { AGENDA_NOW, makeAgendaVisit, makeAgendaVisits } from './agendaTestData'
import { StaffVisits } from './StaffVisits'

const visitApi = vi.hoisted(() => ({
  checkInVisit: vi.fn<(id: string) => Promise<Visit>>(),
  checkOutVisit: vi.fn<(id: string) => Promise<Visit>>(),
}))
vi.mock('@/api/VisitAPI', () => visitApi)

const permissionsState = vi.hoisted(() => ({ permissions: [] as string[] }))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (permission: string) => permissionsState.permissions.includes(permission),
    isSuperAdmin: false,
    user: undefined,
    isLoading: false,
  }),
}))

const mediaState = vi.hoisted(() => ({ isDesktop: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => mediaState.isDesktop }))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const ALL_PERMISSIONS = ['visits.create', 'visits.update', 'visits.delete', 'visits.check-in', 'visits.check-out']

interface HarnessProps {
  visits: Visit[]
  isLoading?: boolean
  isError?: boolean
  onRetry?: () => void
  onCreate?: () => void
  initialSelectedId?: string | null
}

function Harness({ visits, isLoading = false, isError = false, onRetry = vi.fn(), onCreate = vi.fn(), initialSelectedId = null }: HarnessProps) {
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId)
  return (
    <StaffVisits
      visits={visits}
      isLoading={isLoading}
      isError={isError}
      onRetry={onRetry}
      onCreate={onCreate}
      onEdit={vi.fn()}
      onCancel={vi.fn()}
      onDelete={vi.fn()}
      selectedVisit={visits.find((visit) => visit.id === selectedId) ?? null}
      onSelect={(visit) => setSelectedId(visit?.id ?? null)}
    />
  )
}

function renderStaff(props: HarnessProps) {
  return renderWithProviders(<Harness {...props} />)
}

/** El botón que selecciona la fila de un visitante. */
function selectButtonOf(name: string): HTMLElement {
  return within(rowOf(name)).getByRole('button', { name: `Ver detalle de ${name}` })
}

/** La fila de un visitante. */
function rowOf(name: string): HTMLElement {
  const row = screen.getAllByText(name)[0]?.closest('[data-agenda-row]')
  if (!(row instanceof HTMLElement)) throw new Error(`No hay fila de ${name}`)
  return row
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(AGENDA_NOW)
  permissionsState.permissions = ALL_PERMISSIONS
  mediaState.isDesktop = true
  visitApi.checkInVisit.mockImplementation(async () => makeAgendaVisit())
  visitApi.checkOutVisit.mockImplementation(async () => makeAgendaVisit())
})

afterEach(() => {
  vi.useRealTimers()
})

describe('StaffVisits: cabecera y pestañas', () => {
  it('h1 "Visitas", la fecha de hoy y "Hoy (n)"', () => {
    renderStaff({ visits: makeAgendaVisits() })

    expect(screen.getByRole('heading', { level: 1, name: 'Visitas' })).toBeInTheDocument()
    expect(screen.getByText('Sábado 5 de diciembre')).toBeInTheDocument()
    // 1 por aprobar + 1 adentro + 4 que llegan hoy (Pedro, María, Carla, Jorge).
    expect(screen.getByRole('button', { name: 'Hoy (6)' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Próximos días' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Historial' })).toBeInTheDocument()
  })

  it('"Nueva visita" solo con visits.create', () => {
    permissionsState.permissions = []
    const { unmount } = renderStaff({ visits: makeAgendaVisits() })
    expect(screen.queryByRole('button', { name: 'Nueva visita' })).not.toBeInTheDocument()
    unmount()

    permissionsState.permissions = ['visits.create']
    renderStaff({ visits: makeAgendaVisits() })
    expect(screen.getByRole('button', { name: 'Nueva visita' })).toBeInTheDocument()
  })

  it('"Próximos días" agrupa por día y no ofrece botones de entrada', async () => {
    const user = userEvent.setup()
    renderStaff({ visits: makeAgendaVisits() })

    await user.click(screen.getByRole('button', { name: 'Próximos días' }))

    expect(screen.getByRole('heading', { level: 2, name: 'LUNES 7 DE DICIEMBRE' })).toBeInTheDocument()
    expect(screen.getByText('Luis Lunes')).toBeInTheDocument()
    expect(screen.queryByText('Pedro Soto')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Registrar/ })).not.toBeInTheDocument()
  })

  it('"Historial" lista lo terminado, más reciente primero', async () => {
    const visits = [
      makeAgendaVisit({ visitorName: 'Vieja', status: 'completed', validFrom: new Date(2026, 11, 1, 9), validUntil: new Date(2026, 11, 1, 10) }),
      makeAgendaVisit({ visitorName: 'Reciente', status: 'cancelled', validFrom: new Date(2026, 11, 4, 9), validUntil: new Date(2026, 11, 4, 10) }),
      makeAgendaVisit({ visitorName: 'Sin usar', validFrom: new Date(2026, 11, 5, 9), validUntil: new Date(2026, 11, 5, 12) }),
    ]
    const user = userEvent.setup()
    renderStaff({ visits })

    await user.click(screen.getByRole('button', { name: 'Historial' }))

    const names = screen.getAllByText(/^(Vieja|Reciente|Sin usar)$/).map((node) => node.textContent)
    expect(names).toEqual(['Sin usar', 'Reciente', 'Vieja'])
    expect(screen.getByRole('heading', { level: 2, name: 'HOY' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'AYER' })).toBeInTheDocument()
  })

  it('pagina de a 20 y vuelve a la primera página al cambiar de pestaña', async () => {
    const visits = Array.from({ length: 45 }, (_, index) =>
      makeAgendaVisit({
        visitorName: `Hist ${String(index).padStart(2, '0')}`,
        status: 'completed',
        validFrom: new Date(2026, 10, 1, 9, index),
        validUntil: new Date(2026, 10, 1, 10, index),
      }),
    )
    const user = userEvent.setup()
    renderStaff({ visits })
    await user.click(screen.getByRole('button', { name: 'Historial' }))

    expect(screen.getAllByText(/^Hist \d+$/)).toHaveLength(20)
    expect(screen.getByText('Página 1 de 3')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Anterior' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Siguiente' }))
    await user.click(screen.getByRole('button', { name: 'Siguiente' }))

    expect(screen.getByText('Página 3 de 3')).toBeInTheDocument()
    expect(screen.getAllByText(/^Hist \d+$/)).toHaveLength(5)
    expect(screen.getByRole('button', { name: 'Siguiente' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Hoy (0)' }))
    await user.click(screen.getByRole('button', { name: 'Historial' }))
    expect(screen.getByText('Página 1 de 3')).toBeInTheDocument()
  })
})

describe('StaffVisits: búsqueda', () => {
  it('filtra la pestaña activa por nombre, RUT o patente', async () => {
    const user = userEvent.setup()
    renderStaff({ visits: makeAgendaVisits() })
    const search = screen.getByRole('searchbox', { name: 'Buscar visita' })

    await user.type(search, 'kjt')
    expect(screen.getByText('Pedro Soto')).toBeInTheDocument()
    expect(screen.queryByText('María González')).not.toBeInTheDocument()

    await user.clear(search)
    await user.type(search, '15.222')
    expect(screen.getByText('Ana Díaz')).toBeInTheDocument()
    expect(screen.queryByText('Pedro Soto')).not.toBeInTheDocument()
  })

  it('sin resultados: lo dice y "Limpiar búsqueda" la borra', async () => {
    const user = userEvent.setup()
    renderStaff({ visits: makeAgendaVisits() })

    await user.type(screen.getByRole('searchbox', { name: 'Buscar visita' }), 'zzz')

    expect(screen.getByRole('heading', { name: 'Ninguna visita coincide con "zzz"' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Limpiar búsqueda' }))

    expect(screen.getByRole('searchbox', { name: 'Buscar visita' })).toHaveValue('')
    expect(screen.getByText('Pedro Soto')).toBeInTheDocument()
  })

  it('el botón de borrar texto aparece solo con texto', async () => {
    const user = userEvent.setup()
    renderStaff({ visits: makeAgendaVisits() })
    expect(screen.queryByRole('button', { name: 'Borrar texto de búsqueda' })).not.toBeInTheDocument()

    await user.type(screen.getByRole('searchbox', { name: 'Buscar visita' }), 'ana')
    await user.click(screen.getByRole('button', { name: 'Borrar texto de búsqueda' }))

    expect(screen.getByRole('searchbox', { name: 'Buscar visita' })).toHaveValue('')
  })

  it('la búsqueda filtra en la pestaña activa, no en las otras', async () => {
    const user = userEvent.setup()
    renderStaff({ visits: makeAgendaVisits() })

    await user.click(screen.getByRole('button', { name: 'Próximos días' }))
    await user.type(screen.getByRole('searchbox', { name: 'Buscar visita' }), 'pedro')

    expect(screen.getByRole('heading', { name: 'Ninguna visita coincide con "pedro"' })).toBeInTheDocument()
  })
})

describe('StaffVisits: estados de página', () => {
  it('sin visitas para hoy: lo dice y ofrece crear', async () => {
    const onCreate = vi.fn()
    const user = userEvent.setup()
    renderStaff({ visits: [], onCreate })

    expect(screen.getByRole('heading', { name: 'No hay visitas para hoy' })).toBeInTheDocument()
    const buttons = screen.getAllByRole('button', { name: 'Nueva visita' })
    await user.click(buttons[buttons.length - 1] as HTMLElement)
    expect(onCreate).toHaveBeenCalled()
  })

  it('cargando: siluetas, sin texto de vacío', () => {
    renderStaff({ visits: [], isLoading: true })

    expect(screen.getByRole('status')).toHaveTextContent('Cargando visitas')
    expect(screen.queryByText('No hay visitas para hoy')).not.toBeInTheDocument()
  })

  it('error: mensaje propio con Reintentar', async () => {
    const onRetry = vi.fn()
    const user = userEvent.setup()
    renderStaff({ visits: [], isError: true, onRetry })

    expect(screen.getByRole('alert')).toHaveTextContent('No pudimos cargar las visitas')
    expect(screen.queryByText('No hay visitas para hoy')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})

describe('StaffVisits: entrada y salida con confirmación en el botón', () => {
  it('un toque no registra; el segundo sí, avisa con el nombre y refresca la lista', async () => {
    const user = userEvent.setup()
    const { queryClient } = renderStaff({ visits: makeAgendaVisits() })
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    const pedro = within(rowOf('Pedro Soto'))

    await user.click(pedro.getByRole('button', { name: 'Registrar entrada' }))
    expect(visitApi.checkInVisit).not.toHaveBeenCalled()

    await user.click(pedro.getByRole('button', { name: 'Confirmar entrada' }))

    await waitFor(() => expect(visitApi.checkInVisit).toHaveBeenCalledTimes(1))
    expect(visitApi.checkInVisit.mock.calls[0]?.[0]).toMatch(/^aaaaaaaa-/)
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Entrada registrada: Pedro Soto'))
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['visits'] }))
  })

  it('el botón queda ocupado mientras se envía', async () => {
    let finish: (visit: Visit) => void = () => undefined
    visitApi.checkInVisit.mockImplementation(
      () =>
        new Promise<Visit>((resolve) => {
          finish = resolve
        }),
    )
    const user = userEvent.setup()
    renderStaff({ visits: makeAgendaVisits() })
    const pedro = within(rowOf('Pedro Soto'))

    await user.click(pedro.getByRole('button', { name: 'Registrar entrada' }))
    await user.click(pedro.getByRole('button', { name: 'Confirmar entrada' }))

    expect(await pedro.findByRole('button', { name: 'Registrando…' })).toBeDisabled()
    await act(async () => {
      finish(makeAgendaVisit())
    })
    await waitFor(() => expect(pedro.queryByRole('button', { name: 'Registrando…' })).not.toBeInTheDocument())
  })

  it('un error del servidor se muestra tal cual', async () => {
    visitApi.checkInVisit.mockRejectedValueOnce(new Error('La visita ya no tiene ingresos disponibles'))
    const user = userEvent.setup()
    renderStaff({ visits: makeAgendaVisits() })
    const pedro = within(rowOf('Pedro Soto'))

    await user.click(pedro.getByRole('button', { name: 'Registrar entrada' }))
    await user.click(pedro.getByRole('button', { name: 'Confirmar entrada' }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('La visita ya no tiene ingresos disponibles'))
    expect(toastMock.success).not.toHaveBeenCalled()
  })

  it('"Registrar salida" funciona igual para quien está adentro', async () => {
    const user = userEvent.setup()
    renderStaff({ visits: makeAgendaVisits() })
    const ana = within(rowOf('Ana Díaz'))

    await user.click(ana.getByRole('button', { name: 'Registrar salida' }))
    await user.click(ana.getByRole('button', { name: 'Confirmar salida' }))

    await waitFor(() => expect(visitApi.checkOutVisit).toHaveBeenCalledTimes(1))
    expect(visitApi.checkInVisit).not.toHaveBeenCalled()
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Salida registrada: Ana Díaz'))
  })

  it('tocar el botón no selecciona la fila', async () => {
    const user = userEvent.setup()
    renderStaff({ visits: makeAgendaVisits() })
    const pedro = rowOf('Pedro Soto')

    await user.click(within(pedro).getByRole('button', { name: 'Registrar entrada' }))

    expect(selectButtonOf('Pedro Soto')).toHaveAttribute('aria-pressed', 'false')
  })
})

describe('StaffVisits: selección y detalle', () => {
  it('clic en la fila la selecciona (aria-pressed) y abre el detalle', async () => {
    const user = userEvent.setup()
    renderStaff({ visits: makeAgendaVisits() })
    expect(screen.getByText('Elige una visita para ver su detalle')).toBeInTheDocument()

    await user.click(screen.getByText('María González'))

    expect(selectButtonOf('María González')).toHaveAttribute('aria-pressed', 'true')
    expect(selectButtonOf('Pedro Soto')).toHaveAttribute('aria-pressed', 'false')
    const panel = screen.getByRole('complementary', { name: 'Detalle de la visita' })
    expect(within(panel).getByRole('article', { name: 'María González' })).toBeInTheDocument()
  })

  it('Enter en la fila enfocada también la selecciona', async () => {
    const user = userEvent.setup()
    renderStaff({ visits: makeAgendaVisits() })

    selectButtonOf('Carla Muñoz').focus()
    await user.keyboard('{Enter}')

    expect(selectButtonOf('Carla Muñoz')).toHaveAttribute('aria-pressed', 'true')
  })

  it('la fila seleccionada lleva el botón celeste; las demás, el discreto', () => {
    const visits = makeAgendaVisits()
    renderStaff({ visits, initialSelectedId: visits.find((visit) => visit.visitorName === 'Pedro Soto')?.id ?? null })

    const selected = within(rowOf('Pedro Soto')).getByRole('button', { name: 'Registrar entrada' })
    const other = within(rowOf('Jorge Mella')).getByRole('button', { name: 'Registrar entrada' })
    expect(selected).toHaveClass('bg-brand')
    expect(other).not.toHaveClass('bg-brand')
  })

  it('"Cerrar detalle" deja el estado vacío del panel (el ancho no cambia)', async () => {
    const user = userEvent.setup()
    const visits = makeAgendaVisits()
    renderStaff({ visits, initialSelectedId: visits[3]?.id ?? null })

    await user.click(screen.getByRole('button', { name: 'Cerrar detalle' }))

    expect(screen.getByRole('complementary', { name: 'Detalle de la visita' })).toBeInTheDocument()
    expect(screen.getByText('Elige una visita para ver su detalle')).toBeInTheDocument()
  })
})

describe('StaffVisits: celular', () => {
  beforeEach(() => {
    mediaState.isDesktop = false
  })

  it('tarjetas apiladas con "Entrada"/"Salida" y sin panel lateral', () => {
    renderStaff({ visits: makeAgendaVisits() })

    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    expect(within(rowOf('Pedro Soto')).getByRole('button', { name: 'Entrada' })).toBeInTheDocument()
    expect(within(rowOf('Ana Díaz')).getByRole('button', { name: 'Salida' })).toBeInTheDocument()
    expect(within(rowOf('Pedro Soto')).getByText('Casa 7 · KJ·TR·42')).toBeInTheDocument()
  })

  it('la confirmación en el botón es la misma', async () => {
    const user = userEvent.setup()
    renderStaff({ visits: makeAgendaVisits() })
    const pedro = within(rowOf('Pedro Soto'))

    await user.click(pedro.getByRole('button', { name: 'Entrada' }))
    expect(visitApi.checkInVisit).not.toHaveBeenCalled()
    await user.click(pedro.getByRole('button', { name: 'Confirmar entrada' }))

    await waitFor(() => expect(visitApi.checkInVisit).toHaveBeenCalledTimes(1))
  })

  it('tocar la tarjeta abre el detalle en una hoja inferior', async () => {
    const user = userEvent.setup()
    renderStaff({ visits: makeAgendaVisits() })

    await user.click(screen.getByText('María González'))

    const sheet = await screen.findByRole('dialog', { name: 'Detalle de María González' })
    expect(within(sheet).getByRole('article', { name: 'María González' })).toBeInTheDocument()
    await user.click(within(sheet).getByRole('button', { name: 'Cerrar detalle' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })
})
