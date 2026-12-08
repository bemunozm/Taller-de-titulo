import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CreateVisitFormData, User, Visit } from '@/types/index'
import { VISIT_QR_WITHHELD_MESSAGE } from '@/helpers/visitStatus'
import { renderWithProviders } from '@/test/renderWithProviders'
import { VisitsView } from './VisitsView'

const visitApi = vi.hoisted(() => ({
  getVisits: vi.fn<() => Promise<Visit[]>>(),
  createVisit: vi.fn<(formData: CreateVisitFormData) => Promise<Visit>>(),
  updateVisit: vi.fn(),
  cancelVisit: vi.fn<(id: string) => Promise<Visit>>(),
  deleteVisit: vi.fn<(id: string) => Promise<void>>(),
}))
// The real axios instance reads VITE_API_URL at import time, which CI does not define.
vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }))
vi.mock('@/api/VisitAPI', () => visitApi)

const permissionsState = vi.hoisted(() => ({
  permissions: [] as string[],
  user: undefined as User | undefined,
}))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (permission: string) => permissionsState.permissions.includes(permission),
    isSuperAdmin: false,
    user: permissionsState.user,
    isLoading: false,
  }),
}))

vi.mock('@/hooks/useNotifications', () => ({
  useNotifications: () => ({ notifications: [], markAsRead: vi.fn() }),
}))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const HOUR = 60 * 60 * 1000
const HOST_ID = '55555555-5555-4555-8555-555555555555'
const VISIT_ID = '11111111-1111-4111-8111-111111111111'

const resident: User = {
  id: HOST_ID,
  rut: '11.111.111-1',
  name: 'Camila Rojas',
  email: 'camila@example.com',
  phone: '+56911111111',
  emailVerified: true,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
  deletedAt: null,
}

function makeVisit(overrides: Partial<Visit> = {}): Visit {
  const now = Date.now()
  return {
    id: VISIT_ID,
    type: 'pedestrian',
    status: 'pending',
    visitorName: 'María González',
    usedCount: 0,
    maxUses: 1,
    qrCode: 'qr-credencial-123',
    validFrom: new Date(now + HOUR),
    validUntil: new Date(now + 5 * HOUR),
    createdAt: new Date(now - HOUR),
    updatedAt: new Date(now - HOUR),
    ...overrides,
  }
}

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="search">{location.search}</output>
}

function renderView(route = '/visits') {
  return renderWithProviders(
    <>
      <VisitsView />
      <LocationProbe />
    </>,
    { route },
  )
}

function currentSearch(): string {
  return screen.getByTestId('search').textContent ?? ''
}

beforeEach(() => {
  vi.clearAllMocks()
  permissionsState.permissions = ['visits.create', 'visits.update', 'visits.delete']
  permissionsState.user = resident
  visitApi.getVisits.mockResolvedValue([makeVisit()])
  visitApi.createVisit.mockImplementation(async (data) =>
    makeVisit({ id: '22222222-2222-4222-8222-222222222222', visitorName: data.visitorName }),
  )
  visitApi.cancelVisit.mockResolvedValue(makeVisit({ status: 'cancelled' }))
  visitApi.deleteVisit.mockResolvedValue(undefined)
})

describe('VisitsView: quién ve qué', () => {
  const staffVisit = () => makeVisit({ validFrom: new Date(Date.now() - HOUR), validUntil: new Date(Date.now() + 3 * HOUR) })

  it('el residente ve sus visitas como pases', async () => {
    renderView()

    expect(await screen.findByRole('article', { name: 'María González' })).toBeInTheDocument()
    expect(screen.queryByRole('tab')).not.toBeInTheDocument()
  })

  it('el personal (condominium.view-all) ve la agenda del día, no los pases', async () => {
    permissionsState.permissions = ['condominium.view-all', 'visits.create', 'visits.update']
    visitApi.getVisits.mockResolvedValue([staffVisit()])
    renderView()

    expect(await screen.findByText('LLEGAN HOY')).toBeInTheDocument()
    expect(screen.queryByRole('article')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Visitas' })).toBeInTheDocument()
  })

  it('seleccionar una fila de la agenda sincroniza ?visit= y abre el detalle; cerrar lo limpia', async () => {
    permissionsState.permissions = ['condominium.view-all']
    visitApi.getVisits.mockResolvedValue([staffVisit()])
    const user = userEvent.setup()
    renderView()

    await user.click(await screen.findByText('María González'))

    expect(currentSearch()).toBe('?visit=' + VISIT_ID)
    const panel = await screen.findByRole('complementary', { name: 'Detalle de la visita' })
    await user.click(within(panel).getByRole('button', { name: 'Cerrar detalle' }))
    await waitFor(() => expect(currentSearch()).toBe(''))
  })

  it('el detalle abre el formulario nuevo al editar', async () => {
    permissionsState.permissions = ['condominium.view-all', 'visits.update']
    visitApi.getVisits.mockResolvedValue([staffVisit()])
    const user = userEvent.setup()
    renderView('/visits?visit=' + VISIT_ID)

    const panel = await screen.findByRole('complementary', { name: 'Detalle de la visita' })
    await user.click(await within(panel).findByRole('button', { name: 'Editar' }))

    expect(await screen.findByRole('dialog', { name: 'Editar visita' })).toBeInTheDocument()
  })

  it('el personal abre el formulario nuevo al crear', async () => {
    permissionsState.permissions = ['condominium.view-all', 'visits.create']
    visitApi.getVisits.mockResolvedValue([staffVisit()])
    const user = userEvent.setup()
    renderView()

    await user.click(await screen.findByRole('button', { name: 'Nueva visita' }))

    expect(await screen.findByRole('dialog', { name: 'Nueva visita' })).toBeInTheDocument()
  })
})

describe('VisitsView: estados de página', () => {
  it('error de carga: mensaje propio y Reintentar vuelve a pedir las visitas', async () => {
    visitApi.getVisits.mockRejectedValueOnce(new Error('sin red'))
    const user = userEvent.setup()
    renderView()

    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar las visitas')
    expect(screen.queryByText('Aún no tienes visitas')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(await screen.findByRole('article', { name: 'María González' })).toBeInTheDocument()
    expect(visitApi.getVisits).toHaveBeenCalledTimes(2)
  })

  it('sin visitas: "Aún no tienes visitas" con "Nueva visita"', async () => {
    visitApi.getVisits.mockResolvedValue([])
    renderView()

    expect(await screen.findByRole('heading', { name: 'Aún no tienes visitas' })).toBeInTheDocument()
  })
})

describe('VisitsView: ?new=1', () => {
  it('abre el formulario de nueva visita y limpia el parámetro al cerrarlo', async () => {
    const user = userEvent.setup()
    renderView('/visits?new=1')

    expect(await screen.findByRole('dialog', { name: 'Nueva visita' })).toBeInTheDocument()
    expect(currentSearch()).toBe('?new=1')

    await user.click(screen.getByRole('button', { name: 'Cancelar' }))

    await waitFor(() => expect(currentSearch()).toBe(''))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nueva visita' })).not.toBeInTheDocument())
  })

  it('sin permiso visits.create no abre el formulario', async () => {
    permissionsState.permissions = []
    renderView('/visits?new=1')

    await screen.findByRole('article', { name: 'María González' })
    expect(screen.queryByRole('dialog', { name: 'Nueva visita' })).not.toBeInTheDocument()
  })

  it('el botón "Nueva visita" abre el formulario', async () => {
    const user = userEvent.setup()
    renderView()

    await user.click(await screen.findByRole('button', { name: 'Nueva visita' }))

    expect(await screen.findByRole('dialog', { name: 'Nueva visita' })).toBeInTheDocument()
  })
})

describe('VisitsView: ?visit=<id>', () => {
  it('abre el pase de esa visita con su código y limpia el parámetro al cerrarlo', async () => {
    const user = userEvent.setup()
    renderView(`/visits?visit=${VISIT_ID}`)

    const dialog = await screen.findByRole('dialog', { name: 'Pase de María González' })
    expect(within(dialog).getByRole('img', { name: 'Código QR de la visita' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Compartir código' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Guardar como imagen' })).toBeInTheDocument()
    expect(within(dialog).getByText('Lo muestra en el tótem de la entrada o al conserje.')).toBeInTheDocument()

    await user.click(within(dialog).getAllByRole('button', { name: 'Cerrar' })[0] as HTMLElement)

    await waitFor(() => expect(currentSearch()).toBe(''))
  })

  it('una visita vehicular agrega la nota sobre la lectura de patente', async () => {
    visitApi.getVisits.mockResolvedValue([makeVisit({ type: 'vehicular', requestedPlate: 'KJTR42' })])
    renderView(`/visits?visit=${VISIT_ID}`)

    const dialog = await screen.findByRole('dialog', { name: 'Pase de María González' })

    expect(within(dialog).getByText(/Si la cámara lee la patente, el portón se abre solo/)).toBeInTheDocument()
    expect(within(dialog).getByText('KJ·TR·42')).toBeInTheDocument()
  })

  it('un id que no existe avisa y limpia el parámetro', async () => {
    renderView('/visits?visit=99999999-9999-4999-8999-999999999999')

    await waitFor(() => expect(toastMock.info).toHaveBeenCalledWith('No encontramos esa visita.'))
    await waitFor(() => expect(currentSearch()).toBe(''))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('"Editar visita" cierra el pase y abre el formulario de edición', async () => {
    const user = userEvent.setup()
    renderView(`/visits?visit=${VISIT_ID}`)

    const dialog = await screen.findByRole('dialog', { name: 'Pase de María González' })
    await user.click(within(dialog).getByRole('button', { name: 'Editar visita' }))

    expect(await screen.findByRole('dialog', { name: 'Editar visita' })).toBeInTheDocument()
    await waitFor(() => expect(currentSearch()).toBe(''))
  })

  it('sin permiso para editar o cancelar, el pase no ofrece esas acciones', async () => {
    permissionsState.permissions = []
    renderView(`/visits?visit=${VISIT_ID}`)

    const dialog = await screen.findByRole('dialog', { name: 'Pase de María González' })

    expect(within(dialog).queryByRole('button', { name: 'Editar visita' })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'Cancelar visita' })).not.toBeInTheDocument()
  })

  it('"Cancelar visita" desde el pase pide confirmar', async () => {
    const user = userEvent.setup()
    renderView(`/visits?visit=${VISIT_ID}`)

    const dialog = await screen.findByRole('dialog', { name: 'Pase de María González' })
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar visita' }))

    expect(await screen.findByRole('dialog', { name: '¿Cancelar la visita de María González?' })).toBeInTheDocument()
  })
})

describe('VisitsView: crear', () => {
  async function createFlow(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole('button', { name: 'Nueva visita' }))
    const form = await screen.findByRole('dialog', { name: 'Nueva visita' })
    await user.type(within(form).getByRole('textbox', { name: 'Nombre de la visita' }), 'Pedro Soto')
    await user.click(within(form).getByRole('button', { name: 'Crear visita' }))
  }

  it('si la respuesta trae código, abre el pase de la visita nueva', async () => {
    const user = userEvent.setup()
    renderView()

    await createFlow(user)

    expect(await screen.findByRole('dialog', { name: 'Pase de Pedro Soto' })).toBeInTheDocument()
    expect(currentSearch()).toBe('?visit=22222222-2222-4222-8222-222222222222')
    expect(toastMock.info).not.toHaveBeenCalled()
  })

  it('si no trae código (creada para otro), muestra el aviso y no abre el pase', async () => {
    visitApi.createVisit.mockImplementationOnce(async (data) =>
      makeVisit({ id: '22222222-2222-4222-8222-222222222222', visitorName: data.visitorName, qrCode: null }),
    )
    const user = userEvent.setup()
    renderView()

    await createFlow(user)

    await waitFor(() => expect(toastMock.info).toHaveBeenCalledWith(VISIT_QR_WITHHELD_MESSAGE))
    expect(screen.queryByRole('dialog', { name: 'Pase de Pedro Soto' })).not.toBeInTheDocument()
    expect(currentSearch()).toBe('')
  })

  it('crear desde ?new=1 cierra el formulario y abre el pase en un solo cambio de URL', async () => {
    const user = userEvent.setup()
    renderView('/visits?new=1')

    const form = await screen.findByRole('dialog', { name: 'Nueva visita' })
    await user.type(within(form).getByRole('textbox', { name: 'Nombre de la visita' }), 'Pedro Soto')
    await user.click(within(form).getByRole('button', { name: 'Crear visita' }))

    expect(await screen.findByRole('dialog', { name: 'Pase de Pedro Soto' })).toBeInTheDocument()
    expect(currentSearch()).toBe('?visit=22222222-2222-4222-8222-222222222222')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nueva visita' })).not.toBeInTheDocument())
  })
})

describe('VisitsView: cancelar y eliminar', () => {
  it('cancelar confirma con el texto del diseño, cancela y avisa', async () => {
    const user = userEvent.setup()
    renderView()

    await screen.findByRole('article', { name: 'María González' })
    await user.click(screen.getByRole('button', { name: 'Más acciones de María González' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Cancelar visita' }))

    const dialog = await screen.findByRole('dialog', { name: '¿Cancelar la visita de María González?' })
    expect(
      within(dialog).getByText('Su código dejará de funcionar. Puedes invitarla de nuevo cuando quieras.'),
    ).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar visita' }))

    await waitFor(() => expect(visitApi.cancelVisit).toHaveBeenCalledWith(VISIT_ID))
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Visita cancelada'))
    await waitFor(() => expect(visitApi.getVisits.mock.calls.length).toBeGreaterThan(1))
  })

  it('"Volver" cierra la confirmación sin cancelar', async () => {
    const user = userEvent.setup()
    renderView()

    await screen.findByRole('article', { name: 'María González' })
    await user.click(screen.getByRole('button', { name: 'Más acciones de María González' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Cancelar visita' }))
    const dialog = await screen.findByRole('dialog', { name: '¿Cancelar la visita de María González?' })
    await user.click(within(dialog).getByRole('button', { name: 'Volver' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(visitApi.cancelVisit).not.toHaveBeenCalled()
  })

  it('si el servidor rechaza la cancelación muestra su mensaje', async () => {
    visitApi.cancelVisit.mockRejectedValueOnce(new Error('La visita ya no se puede cancelar'))
    const user = userEvent.setup()
    renderView()

    await screen.findByRole('article', { name: 'María González' })
    await user.click(screen.getByRole('button', { name: 'Más acciones de María González' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Cancelar visita' }))
    const dialog = await screen.findByRole('dialog', { name: '¿Cancelar la visita de María González?' })
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar visita' }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('La visita ya no se puede cancelar'))
    expect(toastMock.success).not.toHaveBeenCalled()
  })

  it('eliminar una visita del historial confirma y elimina', async () => {
    visitApi.getVisits.mockResolvedValue([
      makeVisit({
        status: 'cancelled',
        validFrom: new Date(Date.now() - 6 * HOUR),
        validUntil: new Date(Date.now() - 2 * HOUR),
      }),
    ])
    const user = userEvent.setup()
    renderView()

    await user.click(await screen.findByRole('button', { name: 'Historial' }))
    await user.click(screen.getByRole('button', { name: 'Más acciones de María González' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Eliminar' }))

    const dialog = await screen.findByRole('dialog', { name: '¿Eliminar la visita de María González?' })
    expect(within(dialog).getByText('Se quita del historial de visitas y no se puede recuperar desde la app.')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Eliminar' }))

    await waitFor(() => expect(visitApi.deleteVisit).toHaveBeenCalledWith(VISIT_ID))
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Visita eliminada'))
  })

  it('eliminar la visita abierta por ?visit= limpia el parámetro y no avisa que no existe', async () => {
    permissionsState.permissions = ['condominium.view-all', 'visits.delete']
    const finished = makeVisit({
      status: 'cancelled',
      validFrom: new Date(Date.now() - 6 * HOUR),
      validUntil: new Date(Date.now() - 2 * HOUR),
    })
    visitApi.getVisits.mockResolvedValue([finished])
    // Tras eliminarla, la lista que vuelve del servidor ya no la trae.
    visitApi.deleteVisit.mockImplementation(async () => {
      visitApi.getVisits.mockResolvedValue([])
    })
    const user = userEvent.setup()
    renderView(`/visits?visit=${VISIT_ID}`)

    const panel = await screen.findByRole('complementary', { name: 'Detalle de la visita' })
    await within(panel).findByRole('article', { name: 'María González' })
    await user.click(within(panel).getByRole('button', { name: 'Eliminar' }))
    const dialog = await screen.findByRole('dialog', { name: '¿Eliminar la visita de María González?' })
    await user.click(within(dialog).getByRole('button', { name: 'Eliminar' }))

    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Visita eliminada'))
    await waitFor(() => expect(currentSearch()).toBe(''))
    await waitFor(() => expect(visitApi.getVisits.mock.calls.length).toBeGreaterThan(1))
    expect(toastMock.info).not.toHaveBeenCalledWith('No encontramos esa visita.')
  })

  it('cancelar la visita abierta la deja seleccionada: sigue existiendo, ahora como cancelada', async () => {
    permissionsState.permissions = ['condominium.view-all', 'visits.update']
    const staffVisit = makeVisit({ validFrom: new Date(Date.now() - HOUR), validUntil: new Date(Date.now() + 3 * HOUR) })
    visitApi.getVisits.mockResolvedValue([staffVisit])
    visitApi.cancelVisit.mockImplementation(async () => {
      visitApi.getVisits.mockResolvedValue([{ ...staffVisit, status: 'cancelled' }])
      return makeVisit({ status: 'cancelled' })
    })
    const user = userEvent.setup()
    renderView(`/visits?visit=${VISIT_ID}`)

    const panel = await screen.findByRole('complementary', { name: 'Detalle de la visita' })
    await within(panel).findByRole('article', { name: 'María González' })
    await user.click(within(panel).getByRole('button', { name: 'Cancelar visita' }))
    const dialog = await screen.findByRole('dialog', { name: '¿Cancelar la visita de María González?' })
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar visita' }))

    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Visita cancelada'))
    await waitFor(() => expect(visitApi.getVisits.mock.calls.length).toBeGreaterThan(1))
    expect(currentSearch()).toBe(`?visit=${VISIT_ID}`)
    expect(toastMock.info).not.toHaveBeenCalled()
  })
})

describe('VisitsView: invitar de nuevo', () => {
  it('abre el formulario precargado con los datos de la visita del historial', async () => {
    visitApi.getVisits.mockResolvedValue([
      makeVisit({
        status: 'completed',
        usedCount: 1,
        visitorName: 'Jorge Mella',
        validFrom: new Date(Date.now() - 6 * HOUR),
        validUntil: new Date(Date.now() - 2 * HOUR),
      }),
    ])
    const user = userEvent.setup()
    renderView()

    await user.click(await screen.findByRole('button', { name: 'Historial' }))
    await user.click(screen.getByRole('button', { name: 'Invitar de nuevo' }))

    const form = await screen.findByRole('dialog', { name: 'Invitar de nuevo' })
    expect(within(form).getByRole('textbox', { name: 'Nombre de la visita' })).toHaveValue('Jorge Mella')
  })
})
