import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { makeAdminInvitation } from '@/test/onboardingFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { InvitationStatusFilter } from '@/helpers/invitationFilters'
import type { AdminInvitation, AdminInvitationPage, ApproveInvitationResult, ListInvitationsParams } from '@/types/householdInvitations'
import { HouseholdInvitationsSection } from './HouseholdInvitationsSection'

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn() } }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => true }))

// Quién mira: con `users.update` se ofrece reenviar el correo de activación desde el aviso.
const permissionState = vi.hoisted(() => ({ granted: [] as string[] }))
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ hasPermission: (name: string) => permissionState.granted.includes(name) }) }))

const userApi = vi.hoisted(() => ({ resendActivation: vi.fn() }))
vi.mock('@/api/UserAPI', () => userApi)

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
  const onSelect = vi.fn()
  const view = renderWithProviders(
    <HouseholdInvitationsSection status={status} onStatusChange={onStatusChange} highlightId={highlightId} onSelect={onSelect} />,
  )
  return { onStatusChange, onSelect, ...view }
}

const PENDING = makeAdminInvitation()

const requestList = () => screen.findByRole('list', { name: 'Solicitudes para sumar a un familiar' })

beforeEach(() => {
  vi.clearAllMocks()
  permissionState.granted = []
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
    // La fila resume: quién, a qué casa, quién la pidió y el estado.
    const row = within(list).getByText('Pedro Rojas').closest('li') as HTMLElement
    expect(within(row).getByText(/Casa 14 · la pidió Camila Rojas/)).toBeInTheDocument()
    expect(within(row).getByText('Pendiente')).toBeInTheDocument()

    // En PC la primera ya viene abierta en el panel, con todos los datos y las acciones.
    const panel = screen.getByRole('region', { name: 'Detalle de la solicitud' })
    expect(within(panel).getByText('12.345.678-5')).toBeInTheDocument()
    expect(within(panel).getByText('pedro@correo.cl')).toBeInTheDocument()
    expect(within(panel).getByText('+56912345678')).toBeInTheDocument()
    expect(within(panel).getByText('34 años')).toBeInTheDocument()
    expect(within(panel).getByRole('link', { name: 'Familia Rojas' })).toHaveAttribute('href', expect.stringContaining('family='))
    expect(within(panel).getByText('Camila Rojas')).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'Aprobar la solicitud de Pedro Rojas' })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'Rechazar la solicitud de Pedro Rojas' })).toBeInTheDocument()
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

    expect(within(await requestList()).getByText('Pedro Rojas')).toBeInTheDocument()
  })

  it('el filtro por estado avisa al elegir otro y marca el activo', async () => {
    const user = userEvent.setup()
    const { onStatusChange } = renderSection()
    await requestList()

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
    const user = userEvent.setup()
    renderSection({ status: 'all' })

    // La primera viene abierta: aprobada, con el acceso a la cuenta creada y sin botones de decisión.
    const panel = await screen.findByRole('region', { name: 'Detalle de la solicitud' })
    expect(within(panel).getByText('Aprobada por')).toBeInTheDocument()
    expect(within(panel).getByRole('link', { name: /Abrir su cuenta/ })).toHaveAttribute('href', '/settings/users?user=u-luz')
    expect(within(panel).queryByRole('button', { name: /Aprobar/ })).not.toBeInTheDocument()

    const list = await requestList()
    await user.click(within(list).getByText('Ana Soto'))
    expect(within(panel).getByText('Ya tiene cuenta en otro hogar')).toBeInTheDocument()

    await user.click(within(list).getByText('Vence Tres'))
    expect(within(panel).getByText(/Venció sin respuesta/)).toBeInTheDocument()
  })

  it('datos depurados por privacidad: no inventa nada', async () => {
    api.listHouseholdInvitations.mockResolvedValue(page([makeAdminInvitation({ name: null, rut: null, email: null, phone: null, age: null, status: 'cancelled', requestedBy: null })]))
    renderSection({ status: 'all' })

    const panel = await screen.findByRole('region', { name: 'Detalle de la solicitud' })
    expect(within(panel).getByText('Dato eliminado')).toBeInTheDocument()
    expect(within(panel).getByText('Los datos de contacto se eliminaron por privacidad.')).toBeInTheDocument()
    expect(within(panel).getByText('Un titular que ya no está')).toBeInTheDocument()
  })

  it('tocar una fila abre su detalle y avisa para dejarla en la URL', async () => {
    api.listHouseholdInvitations.mockResolvedValue(page([PENDING, makeAdminInvitation({ id: 'inv-2', name: 'Luz Rojas', email: 'luz@correo.cl' })]))
    const user = userEvent.setup()
    const { onSelect } = renderSection()

    await user.click(within(await requestList()).getByText('Luz Rojas'))

    const panel = screen.getByRole('region', { name: 'Detalle de la solicitud' })
    expect(within(panel).getByText('luz@correo.cl')).toBeInTheDocument()
    expect(onSelect).toHaveBeenCalledWith('inv-2')
    expect(within(await requestList()).getByText('Luz Rojas').closest('li')).toHaveAttribute('aria-current', 'true')
  })

  it('la ocupación del hogar solo se muestra si el servidor la manda', async () => {
    api.listHouseholdInvitations.mockResolvedValue(page([makeAdminInvitation({ household: { currentMembers: 3, maxMembers: 10, pendingInvitations: 1 } })]))
    renderSection()

    const panel = await screen.findByRole('region', { name: 'Detalle de la solicitud' })
    expect(within(panel).getByText('2 de 10 personas, más esta solicitud')).toBeInTheDocument()
  })

  it('sin la ocupación (backend anterior) no aparece la fila', async () => {
    renderSection()

    const panel = await screen.findByRole('region', { name: 'Detalle de la solicitud' })
    expect(within(panel).queryByText('Ocupación')).not.toBeInTheDocument()
  })

  it('"Ver más" pide la página siguiente y suma las filas', async () => {
    api.listHouseholdInvitations
      .mockResolvedValueOnce(page([PENDING], { total: 2 }))
      .mockResolvedValueOnce(page([makeAdminInvitation({ id: 'inv-9', name: 'Segunda Página' })], { total: 2, page: 2 }))
    const user = userEvent.setup()
    renderSection()

    await requestList()
    await user.click(screen.getByRole('button', { name: 'Ver más' }))

    expect(await screen.findByText('Segunda Página')).toBeInTheDocument()
    expect(api.listHouseholdInvitations).toHaveBeenLastCalledWith({ status: 'pending', page: 2, limit: 25 })
  })
})

describe('Solicitudes: elegir una fila y el enlace desde fuera', () => {
  const LUZ = makeAdminInvitation({ id: 'inv-2', name: 'Luz Rojas', email: 'luz@correo.cl' })

  // Como la vista de Familias: la elección se escribe en la URL (aquí, un estado) y vuelve como `highlightId`.
  function Controlled({ initial = null }: { initial?: string | null }) {
    const [id, setId] = useState<string | null>(initial)
    return <HouseholdInvitationsSection status="pending" onStatusChange={vi.fn()} highlightId={id} onSelect={setId} pendingCount={2} />
  }

  let scrollIntoView: ReturnType<typeof vi.fn>
  beforeEach(() => {
    scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView as unknown as typeof Element.prototype.scrollIntoView
    api.listHouseholdInvitations.mockResolvedValue(page([PENDING, LUZ]))
  })
  afterEach(() => {
    // @ts-expect-error jsdom no trae scrollIntoView: se deja como estaba.
    delete Element.prototype.scrollIntoView
  })

  it('un enlace desde fuera (?invitation=) lleva la fila a la vista y le da el foco', async () => {
    renderWithProviders(<Controlled initial="inv-2" />)

    await requestList()
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1))
    expect(document.activeElement).toBe(document.querySelector('[data-row-id="inv-2"]'))
  })

  it('elegir una fila tocándola no mueve la lista ni roba el foco: queda en el botón tocado', async () => {
    const user = userEvent.setup()
    renderWithProviders(<Controlled />)

    const luzButton = within(await requestList()).getByText('Luz Rojas').closest('button') as HTMLElement
    await user.click(luzButton)

    expect(screen.getByRole('region', { name: 'Detalle de la solicitud' })).toHaveTextContent('luz@correo.cl')
    expect(scrollIntoView).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(luzButton)
  })

  it('el filtro "Pendientes" muestra el conteo de la pestaña', async () => {
    renderWithProviders(<Controlled />)
    await requestList()

    expect(within(screen.getByRole('group', { name: 'Qué solicitudes ver' })).getByRole('button', { name: 'Pendientes · 2' })).toBeInTheDocument()
  })

  it('el error de aprobar pertenece a su solicitud: no aparece en el panel de otra', async () => {
    let rejectApprove: (error: Error) => void = () => undefined
    api.approveHouseholdInvitation.mockReturnValueOnce(new Promise((_resolve, reject) => (rejectApprove = reject)))
    const user = userEvent.setup()
    renderWithProviders(<Controlled />)

    // Aprobar a Pedro y, antes de la respuesta, pasar a Luz.
    await user.click(await screen.findByRole('button', { name: 'Aprobar la solicitud de Pedro Rojas' }))
    await user.click(screen.getByRole('button', { name: 'Sí, aprobar' }))
    await user.click(within(await requestList()).getByText('Luz Rojas'))

    await act(async () => rejectApprove(new ApiError('Falló', 500)))

    const panel = screen.getByRole('region', { name: 'Detalle de la solicitud' })
    expect(panel).toHaveTextContent('luz@correo.cl')
    expect(within(panel).queryByRole('alert')).not.toBeInTheDocument()
    expect(panel).not.toHaveTextContent('No pudimos aprobar')
  })

  it('el error de aprobar se ve en el panel de su propia solicitud', async () => {
    api.approveHouseholdInvitation.mockRejectedValueOnce(new ApiError('Falló', 500))
    const user = userEvent.setup()
    renderWithProviders(<Controlled />)

    await user.click(await screen.findByRole('button', { name: 'Aprobar la solicitud de Pedro Rojas' }))
    await user.click(screen.getByRole('button', { name: 'Sí, aprobar' }))

    expect(await within(screen.getByRole('region', { name: 'Detalle de la solicitud' })).findByRole('alert')).toHaveTextContent('No pudimos aprobar la solicitud de Pedro Rojas')
  })
})

describe('Solicitudes: aprobar', () => {
  // Aprobar pide confirmación dentro del panel: primero "Aprobar", luego "Sí, aprobar".
  const approve = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole('button', { name: 'Aprobar la solicitud de Pedro Rojas' }))
    await user.click(await screen.findByRole('button', { name: 'Sí, aprobar' }))
  }

  it('aprobar no llama al servidor hasta confirmar; "Volver" deja todo como estaba', async () => {
    const user = userEvent.setup()
    renderSection()

    await user.click(await screen.findByRole('button', { name: 'Aprobar la solicitud de Pedro Rojas' }))

    expect(screen.getByText('¿Aprobar a Pedro Rojas?')).toBeInTheDocument()
    expect(screen.getByText(/Se crea su cuenta como residente de Casa 14/)).toBeInTheDocument()
    expect(screen.getByText(/Esto no se puede deshacer desde aquí/)).toBeInTheDocument()
    expect(api.approveHouseholdInvitation).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Volver' }))
    expect(screen.queryByText('¿Aprobar a Pedro Rojas?')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Aprobar la solicitud de Pedro Rojas' })).toBeEnabled()
    expect(api.approveHouseholdInvitation).not.toHaveBeenCalled()
  })

  it('aprueba, y si el correo salió lo dice con el destinatario', async () => {
    const user = userEvent.setup()
    renderSection()

    await approve(user)

    await waitFor(() => expect(api.approveHouseholdInvitation).toHaveBeenCalledWith('inv-1'))
    const notice = await screen.findByRole('status')
    expect(notice).toHaveTextContent('Aprobaste la solicitud de Pedro Rojas')
    expect(notice).toHaveTextContent('Le enviamos el correo de activación a pedro@correo.cl.')
    // El plazo del enlace es configurable: no se promete un número de días.
    expect(notice).not.toHaveTextContent(/días/)
    // La solicitud sigue a la vista en el panel aunque la lista de pendientes ya no la traiga.
    expect(screen.getByRole('region', { name: 'Detalle de la solicitud' })).toHaveTextContent('Pedro Rojas')
  })

  const EMAIL_FAILED: ApproveInvitationResult = {
    invitation: { ...PENDING, status: 'approved' },
    user: { id: 'nuevo', name: 'Pedro Rojas', email: 'pedro@correo.cl' },
    activationEmailSent: false,
  }

  it('si el correo no salió y no puede editar usuarios, avisa y solo ofrece abrir su cuenta', async () => {
    api.approveHouseholdInvitation.mockResolvedValue(EMAIL_FAILED)
    const user = userEvent.setup()
    renderSection()

    await approve(user)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Se creó la cuenta de Pedro Rojas, pero el correo no salió')
    expect(alert).toHaveTextContent('Reenvíalo desde Usuarios')
    expect(within(alert).getByRole('link', { name: 'Abrir su cuenta' })).toHaveAttribute('href', '/settings/users?user=nuevo')
    expect(screen.queryByRole('button', { name: 'Reenviar el correo' })).not.toBeInTheDocument()
  })

  it('con users.update, "Reenviar el correo" lo reenvía desde el mismo aviso y lo deja en verde', async () => {
    permissionState.granted = ['users.update']
    api.approveHouseholdInvitation.mockResolvedValue(EMAIL_FAILED)
    userApi.resendActivation.mockResolvedValue({ activationEmailSent: true, activationEmailSentAt: '2026-12-10T10:00:00Z' })
    const user = userEvent.setup()
    renderSection()

    await approve(user)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Puedes reenviarlo ahora')
    await user.click(within(alert).getByRole('button', { name: 'Reenviar el correo' }))

    await waitFor(() => expect(userApi.resendActivation).toHaveBeenCalledWith('nuevo'))
    const notice = await screen.findByRole('status')
    expect(notice).toHaveTextContent('Le enviamos el correo de activación a pedro@correo.cl.')
    // El plazo del enlace es configurable: no se promete un número de días.
    expect(notice).not.toHaveTextContent(/días/)
  })

  it('si el reenvío falla muestra el motivo y deja reintentar', async () => {
    permissionState.granted = ['users.update']
    api.approveHouseholdInvitation.mockResolvedValue(EMAIL_FAILED)
    userApi.resendActivation.mockRejectedValue(new ApiError('Espera un minuto antes de reenviar.', 429))
    const user = userEvent.setup()
    renderSection()

    await approve(user)
    await user.click(await screen.findByRole('button', { name: 'Reenviar el correo' }))

    expect(await screen.findByText('Espera un minuto antes de reenviar.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reenviar el correo' })).toBeEnabled()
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
    await requestList()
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

    const confirm = await screen.findByRole('button', { name: 'Aprobando…' })
    expect(confirm).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Volver' })).toBeDisabled()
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

    const list = await requestList()
    const row = within(list).getByText('Luz Rojas').closest('li') as HTMLElement
    expect(row).toHaveAttribute('aria-current', 'true')
    await waitFor(() => expect(row).toHaveFocus())
    expect(within(list).getByText('Pedro Rojas').closest('li')).not.toHaveAttribute('aria-current')
    // Y su detalle es el que está abierto.
    expect(within(screen.getByRole('region', { name: 'Detalle de la solicitud' })).getByText('Luz Rojas')).toBeInTheDocument()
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
