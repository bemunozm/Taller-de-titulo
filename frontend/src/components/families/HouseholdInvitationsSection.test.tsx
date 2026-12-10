import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { makeAdminInvitation } from '@/test/onboardingFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { InvitationStatusFilter } from '@/helpers/invitationFilters'
import type { AdminInvitation, AdminInvitationPage, ApproveInvitationResult, ListInvitationsParams } from '@/types/householdInvitations'
import { HouseholdInvitationsSection } from './HouseholdInvitationsSection'

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn() } }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => true }))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const api = vi.hoisted(() => ({
  INVITATIONS_PAGE_SIZE: 25,
  listHouseholdInvitations: vi.fn<(params?: ListInvitationsParams) => Promise<AdminInvitationPage>>(),
  approveHouseholdInvitation: vi.fn<(id: string) => Promise<ApproveInvitationResult>>(),
  rejectHouseholdInvitation: vi.fn<(input: { invitationId: string; reason?: string }) => Promise<AdminInvitation | null>>(),
}))
vi.mock('@/api/HouseholdInvitationAPI', () => api)

function page(items: AdminInvitation[], extra: Partial<AdminInvitationPage> = {}): AdminInvitationPage {
  return { items, total: items.length, page: 1, limit: 25, ...extra }
}

interface RenderOptions {
  status?: InvitationStatusFilter
  highlightId?: string | null
}

function renderSection({ status = 'pending', highlightId = null }: RenderOptions = {}) {
  const onStatusChange = vi.fn()
  const view = renderWithProviders(<HouseholdInvitationsSection status={status} onStatusChange={onStatusChange} highlightId={highlightId} />)
  return { onStatusChange, ...view }
}

const PENDING = makeAdminInvitation()

beforeEach(() => {
  vi.clearAllMocks()
  api.listHouseholdInvitations.mockResolvedValue(page([PENDING]))
  api.approveHouseholdInvitation.mockResolvedValue({
    invitation: { ...PENDING, status: 'approved' },
    user: { id: 'nuevo', name: 'Pedro Rojas', email: 'pedro@correo.cl' },
    activationEmailSent: true,
  })
  api.rejectHouseholdInvitation.mockResolvedValue({ ...PENDING, status: 'rejected' })
})

describe('Solicitudes: lista', () => {
  it('muestra la carga y luego las pendientes con hogar, unidad, quién la pidió y los datos del invitado', async () => {
    renderSection()

    expect(screen.getByRole('status')).toHaveTextContent('Cargando solicitudes')
    const list = await screen.findByRole('list', { name: 'Solicitudes para sumar a un familiar' })

    expect(api.listHouseholdInvitations).toHaveBeenCalledWith({ status: 'pending', page: 1, limit: 25 })
    const row = within(list).getByText('Pedro Rojas').closest('li') as HTMLElement
    expect(within(row).getByText(/pedro@correo\.cl · 12\.345\.678-5 · \+56912345678 · 34 años/)).toBeInTheDocument()
    expect(within(row).getByRole('link', { name: 'Familia Rojas' })).toHaveAttribute('href', expect.stringContaining('family='))
    expect(within(row).getByText(/Casa 14/)).toBeInTheDocument()
    expect(within(row).getByText('Camila Rojas')).toBeInTheDocument()
    expect(within(row).getByText('Pendiente')).toBeInTheDocument()
    expect(within(row).getByRole('button', { name: 'Aprobar la solicitud de Pedro Rojas' })).toBeInTheDocument()
    expect(within(row).getByRole('button', { name: 'Rechazar la solicitud de Pedro Rojas' })).toBeInTheDocument()
  })

  it('estado vacío de las pendientes', async () => {
    api.listHouseholdInvitations.mockResolvedValue(page([]))
    renderSection()

    expect(await screen.findByText('No hay solicitudes pendientes')).toBeInTheDocument()
    expect(screen.getByText(/aparecerá aquí para que la apruebes/)).toBeInTheDocument()
  })

  it('estado vacío de otro estado', async () => {
    api.listHouseholdInvitations.mockResolvedValue(page([]))
    renderSection({ status: 'rejected' })

    expect(await screen.findByText('No hay solicitudes rechazadas')).toBeInTheDocument()
    expect(screen.getByText('Prueba con otro estado.')).toBeInTheDocument()
  })

  it('un error de carga se distingue del vacío y deja reintentar', async () => {
    api.listHouseholdInvitations.mockRejectedValueOnce(new ApiError('No pudimos cargar las solicitudes.', 500)).mockResolvedValueOnce(page([PENDING]))
    const user = userEvent.setup()
    renderSection()

    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar las solicitudes')
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(await screen.findByText('Pedro Rojas')).toBeInTheDocument()
  })

  it('el filtro por estado avisa al elegir otro y marca el activo', async () => {
    const user = userEvent.setup()
    const { onStatusChange } = renderSection()
    await screen.findByText('Pedro Rojas')

    const filter = screen.getByRole('group', { name: 'Qué solicitudes ver' })
    expect(within(filter).getByRole('button', { name: 'Pendientes' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(within(filter).getByRole('button', { name: 'Aprobadas' }))

    expect(onStatusChange).toHaveBeenCalledWith('approved')
  })

  it('con otro estado pide ese estado al servidor y con "Todas" no manda ninguno', async () => {
    renderSection({ status: 'approved' })
    await waitFor(() => expect(api.listHouseholdInvitations).toHaveBeenCalledWith({ status: 'approved', page: 1, limit: 25 }))

    renderSection({ status: 'all' })
    await waitFor(() => expect(api.listHouseholdInvitations).toHaveBeenCalledWith({ status: undefined, page: 1, limit: 25 }))
  })

  it('las resueltas muestran quién decidió, el motivo del rechazo y el acceso a la cuenta creada', async () => {
    api.listHouseholdInvitations.mockResolvedValue(
      page([
        makeAdminInvitation({ id: 'a', name: 'Luz Rojas', status: 'approved', decidedAt: '2026-12-09T15:00:00Z', decidedBy: { id: 'adm', name: 'Admin Uno' }, createdUserId: 'u-luz' }),
        makeAdminInvitation({ id: 'r', name: 'Ana Soto', status: 'rejected', decidedAt: '2026-12-09T15:00:00Z', decidedBy: { id: 'adm', name: 'Admin Uno' }, rejectionReason: 'Ya tiene cuenta en otro hogar' }),
        makeAdminInvitation({ id: 'e', name: 'Vence Tres', status: 'expired', decidedAt: '2026-12-09T15:00:00Z' }),
      ]),
    )
    renderSection({ status: 'all' })

    const approved = (await screen.findByText('Luz Rojas')).closest('li') as HTMLElement
    expect(within(approved).getByText('Aprobada por')).toBeInTheDocument()
    expect(within(approved).getByRole('link', { name: 'Abrir su cuenta' })).toHaveAttribute('href', '/settings/users?user=u-luz')
    expect(within(approved).queryByRole('button', { name: /Aprobar/ })).not.toBeInTheDocument()
    const rejected = screen.getByText('Ana Soto').closest('li') as HTMLElement
    expect(within(rejected).getByText('Ya tiene cuenta en otro hogar')).toBeInTheDocument()
    expect(within(screen.getByText('Vence Tres').closest('li') as HTMLElement).getByText(/Venció sin respuesta/)).toBeInTheDocument()
  })

  it('datos depurados por privacidad: no inventa nada', async () => {
    api.listHouseholdInvitations.mockResolvedValue(page([makeAdminInvitation({ name: null, rut: null, email: null, phone: null, age: null, status: 'cancelled', requestedBy: null })]))
    renderSection({ status: 'all' })

    expect(await screen.findByText('Dato eliminado')).toBeInTheDocument()
    expect(screen.getByText('Los datos de contacto se eliminaron por privacidad.')).toBeInTheDocument()
    expect(screen.getByText('Un titular que ya no está')).toBeInTheDocument()
  })

  it('"Ver más" pide la página siguiente y suma las filas', async () => {
    api.listHouseholdInvitations
      .mockResolvedValueOnce(page([PENDING], { total: 2 }))
      .mockResolvedValueOnce(page([makeAdminInvitation({ id: 'inv-9', name: 'Segunda Página' })], { total: 2, page: 2 }))
    const user = userEvent.setup()
    renderSection()

    await screen.findByText('Pedro Rojas')
    await user.click(screen.getByRole('button', { name: 'Ver más' }))

    expect(await screen.findByText('Segunda Página')).toBeInTheDocument()
    expect(api.listHouseholdInvitations).toHaveBeenLastCalledWith({ status: 'pending', page: 2, limit: 25 })
  })
})

describe('Solicitudes: aprobar', () => {
  const approve = async (user: ReturnType<typeof userEvent.setup>) =>
    user.click(await screen.findByRole('button', { name: 'Aprobar la solicitud de Pedro Rojas' }))

  it('aprueba, y si el correo salió lo dice con el destinatario', async () => {
    const user = userEvent.setup()
    renderSection()

    await approve(user)

    await waitFor(() => expect(api.approveHouseholdInvitation).toHaveBeenCalledWith('inv-1'))
    const notice = await screen.findByRole('status')
    expect(notice).toHaveTextContent('Aprobaste la solicitud de Pedro Rojas')
    expect(notice).toHaveTextContent('Le enviamos el correo de activación a pedro@correo.cl.')
  })

  it('si la cuenta se creó pero el correo no salió, avisa y enlaza a la cuenta para reenviarlo', async () => {
    api.approveHouseholdInvitation.mockResolvedValue({
      invitation: { ...PENDING, status: 'approved' },
      user: { id: 'nuevo', name: 'Pedro Rojas', email: 'pedro@correo.cl' },
      activationEmailSent: false,
    })
    const user = userEvent.setup()
    renderSection()

    await approve(user)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Se creó la cuenta de Pedro Rojas, pero el correo no salió')
    expect(alert).toHaveTextContent('Reenvíalo desde Usuarios')
    expect(within(alert).getByRole('link', { name: 'Abrir su cuenta' })).toHaveAttribute('href', '/settings/users?user=nuevo')
  })

  it.each([
    ['rut', /Ya existe una cuenta con ese RUT\./],
    ['email', /Ya existe una cuenta con ese correo\./],
    ['phone', /Ya existe una cuenta con ese teléfono\./],
  ] as const)('409 por %s repetido: dice cuál y que la solicitud sigue pendiente', async (field, expected) => {
    api.approveHouseholdInvitation.mockRejectedValue(new ApiError('Duplicado', 409, field))
    const user = userEvent.setup()
    renderSection()

    await approve(user)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('No pudimos aprobar la solicitud de Pedro Rojas.')
    expect(alert).toHaveTextContent(expected)
    expect(alert).toHaveTextContent('La solicitud sigue pendiente')
    // Sigue ahí para poder rechazarla.
    expect(screen.getByRole('button', { name: 'Rechazar la solicitud de Pedro Rojas' })).toBeEnabled()
  })

  it('409 porque quien la pidió ya no es titular: muestra el mensaje del servidor y deja rechazarla', async () => {
    api.approveHouseholdInvitation.mockRejectedValue(new ApiError('Quien pidió esta solicitud ya no es titular de ese hogar.', 409))
    const user = userEvent.setup()
    renderSection()

    await approve(user)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Quien pidió esta solicitud ya no es titular de ese hogar.')
    expect(alert).toHaveTextContent('puedes rechazarla')
    expect(screen.getByRole('button', { name: 'Rechazar la solicitud de Pedro Rojas' })).toBeEnabled()
  })

  it('la sección recuerda confirmar la identidad y no revelar en el motivo si ya tiene cuenta', async () => {
    renderSection()

    await screen.findByRole('list', { name: 'Solicitudes para sumar a un familiar' })
    expect(screen.getByText(/confirma la identidad de la persona y su vínculo con el hogar/)).toBeInTheDocument()
    expect(screen.getByText(/no indiques en el motivo si la persona ya tiene cuenta en otro hogar/)).toBeInTheDocument()
  })

  it('400 (el hogar se llenó) y 403 (política de roles) muestran el mensaje del servidor', async () => {
    api.approveHouseholdInvitation.mockRejectedValueOnce(new ApiError('El hogar ya alcanzó el máximo de 4 personas.', 400))
    const user = userEvent.setup()
    renderSection()

    await approve(user)
    expect(await screen.findByRole('alert')).toHaveTextContent('El hogar ya alcanzó el máximo de 4 personas.')

    api.approveHouseholdInvitation.mockRejectedValueOnce(new ApiError('No puedes asignar el rol Residente.', 403))
    await approve(user)
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('No puedes asignar el rol Residente.'))
  })

  it('409 sin campo (otra persona la resolvió) vuelve a leer la lista', async () => {
    api.approveHouseholdInvitation.mockRejectedValue(new ApiError('Esa solicitud ya no está pendiente.', 409))
    const user = userEvent.setup()
    renderSection()
    await screen.findByText('Pedro Rojas')
    api.listHouseholdInvitations.mockClear()

    await approve(user)

    expect(await screen.findByRole('alert')).toHaveTextContent('Esa solicitud ya no está pendiente.')
    await waitFor(() => expect(api.listHouseholdInvitations).toHaveBeenCalled())
  })

  it('mientras aprueba no se puede aprobar ni rechazar otra vez', async () => {
    let resolve: (result: ApproveInvitationResult) => void = () => undefined
    api.approveHouseholdInvitation.mockReturnValue(new Promise((done) => (resolve = done)))
    const user = userEvent.setup()
    renderSection()

    await approve(user)

    expect(await screen.findByRole('button', { name: 'Aprobar la solicitud de Pedro Rojas' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Rechazar la solicitud de Pedro Rojas' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Aprobar la solicitud de Pedro Rojas' })).toHaveTextContent('Aprobando…')
    resolve({ invitation: null, user: null, activationEmailSent: true })
    await screen.findByRole('status')
  })
})

describe('Solicitudes: rechazar', () => {
  const openReject = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole('button', { name: 'Rechazar la solicitud de Pedro Rojas' }))
    return screen.findByRole('dialog', { name: /Rechazar la solicitud de Pedro Rojas/ })
  }

  it('el diálogo avisa que el motivo lo lee el titular y que no debe decir si la persona ya tiene cuenta', async () => {
    const user = userEvent.setup()
    renderSection()

    const dialog = await openReject(user)

    expect(within(dialog).getByText(/no indiques si la persona ya tiene cuenta en otro hogar/)).toBeInTheDocument()
  })

  it('rechaza con motivo opcional: se envía recortado y se avisa', async () => {
    const user = userEvent.setup()
    renderSection()

    const dialog = await openReject(user)
    await user.type(within(dialog).getByLabelText('Motivo'), '  Ya tiene cuenta en otro hogar ')
    await user.click(within(dialog).getByRole('button', { name: 'Rechazar solicitud' }))

    await waitFor(() => expect(api.rejectHouseholdInvitation).toHaveBeenCalledWith({ invitationId: 'inv-1', reason: 'Ya tiene cuenta en otro hogar' }))
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Rechazaste la solicitud de Pedro Rojas.'))
  })

  it('sin motivo se rechaza igual', async () => {
    const user = userEvent.setup()
    renderSection()

    const dialog = await openReject(user)
    await user.click(within(dialog).getByRole('button', { name: 'Rechazar solicitud' }))

    await waitFor(() => expect(api.rejectHouseholdInvitation).toHaveBeenCalledWith({ invitationId: 'inv-1', reason: undefined }))
  })

  it('el motivo no puede pasar de 300 caracteres', async () => {
    const user = userEvent.setup()
    renderSection()

    const dialog = await openReject(user)
    await user.click(within(dialog).getByLabelText('Motivo'))
    await user.paste('a'.repeat(301))

    expect(within(dialog).getByText('El motivo no puede tener más de 300 caracteres.')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Rechazar solicitud' })).toBeDisabled()
  })

  it('"Volver" cierra sin rechazar', async () => {
    const user = userEvent.setup()
    renderSection()

    const dialog = await openReject(user)
    await user.click(within(dialog).getByRole('button', { name: 'Volver' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(api.rejectHouseholdInvitation).not.toHaveBeenCalled()
  })

  it('si falla muestra el motivo dentro del diálogo y lo deja abierto', async () => {
    api.rejectHouseholdInvitation.mockRejectedValue(new ApiError('Esa solicitud ya no está pendiente.', 409))
    const user = userEvent.setup()
    renderSection()

    const dialog = await openReject(user)
    await user.click(within(dialog).getByRole('button', { name: 'Rechazar solicitud' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Esa solicitud ya no está pendiente.')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })
})

describe('Solicitudes: enlace de una notificación (?invitation=)', () => {
  it('la solicitud indicada aparece destacada y con el foco', async () => {
    api.listHouseholdInvitations.mockResolvedValue(page([PENDING, makeAdminInvitation({ id: 'inv-2', name: 'Luz Rojas' })]))
    renderSection({ highlightId: 'inv-2' })

    const row = (await screen.findByText('Luz Rojas')).closest('li') as HTMLElement
    expect(row).toHaveAttribute('aria-current', 'true')
    await waitFor(() => expect(row).toHaveFocus())
    expect(screen.getByText('Pedro Rojas').closest('li')).not.toHaveAttribute('aria-current')
  })

  it('si ya no está entre las pendientes lo dice y ofrece ver todas', async () => {
    const user = userEvent.setup()
    const { onStatusChange } = renderSection({ highlightId: 'inv-que-ya-no-esta' })

    const note = await screen.findByText(/No encontramos esa solicitud entre las pendientes/)
    expect(note).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Ver todas las solicitudes' }))

    expect(onStatusChange).toHaveBeenCalledWith('all')
  })
})
