import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CreateVisitFormData, UpdateVisitFormData, User, UserSummary, Visit } from '@/types/index'
import { ApiError } from '@/helpers/httpErrors'
import { IDEMPOTENCY_EXPIRED_MESSAGE, IDEMPOTENCY_RECORD_DELETED_MESSAGE } from '@/helpers/idempotency'
import { UNCERTAIN_SAVE_MESSAGE } from '@/helpers/uncertainOutcome'
import { renderWithProviders } from '@/test/renderWithProviders'
import { swipeSheetDown } from '@/test/swipeSheet'
import { VisitFormSheet } from './VisitFormSheet'
import type { VisitFormTarget } from './visitFormModel'

const visitApi = vi.hoisted(() => ({
  createVisit: vi.fn<(formData: CreateVisitFormData, idempotencyKey?: string) => Promise<Visit>>(),
  updateVisit: vi.fn<(variables: { id: string; formData: UpdateVisitFormData }) => Promise<Visit>>(),
}))
vi.mock('@/api/VisitAPI', () => visitApi)

const userApi = vi.hoisted(() => ({ getUserOptions: vi.fn<() => Promise<UserSummary[]>>() }))
vi.mock('@/api/UserAPI', () => userApi)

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

const mediaState = vi.hoisted(() => ({ isDesktop: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => mediaState.isDesktop }))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

// Sábado 5 de diciembre de 2026, 17:42 (hora local): por defecto la visita es hoy de 18:00 a 22:00.
const NOW = new Date(2026, 11, 5, 17, 42)
const HOST_ID = '55555555-5555-4555-8555-555555555555'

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
  return {
    id: '66666666-6666-4666-8666-666666666666',
    type: 'pedestrian',
    status: 'pending',
    visitorName: 'Pedro Soto',
    usedCount: 0,
    maxUses: 1,
    qrCode: 'qr-credencial-456',
    validFrom: new Date(2026, 11, 2, 9, 30),
    validUntil: new Date(2026, 11, 2, 12, 15),
    createdAt: new Date(2026, 11, 1, 10, 0),
    updatedAt: new Date(2026, 11, 1, 10, 0),
    host: resident,
    ...overrides,
  }
}

const CREATE: VisitFormTarget = { mode: 'create' }

function renderSheet(target: VisitFormTarget = CREATE, successFeedback?: 'toast' | 'none') {
  const onClose = vi.fn()
  const onSaved = vi.fn()
  const result = renderWithProviders(<VisitFormSheet target={target} onClose={onClose} onSaved={onSaved} successFeedback={successFeedback} />)
  return { ...result, onClose, onSaved }
}

function nameField(): HTMLInputElement {
  return screen.getByRole('textbox', { name: 'Nombre de la visita' })
}

async function submit(user: ReturnType<typeof userEvent.setup>, label = 'Crear visita') {
  await user.click(screen.getByRole('button', { name: label }))
}

function lastCreateCall(): CreateVisitFormData {
  const call = visitApi.createVisit.mock.calls.at(-1)
  if (!call) throw new Error('createVisit no se llamó')
  return call[0]
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  permissionsState.permissions = []
  permissionsState.user = resident
  mediaState.isDesktop = true
  userApi.getUserOptions.mockResolvedValue([])
  visitApi.createVisit.mockImplementation(async (data) => makeVisit({ visitorName: data.visitorName }))
  visitApi.updateVisit.mockImplementation(async ({ formData }) => makeVisit({ visitorName: formData.visitorName ?? 'x' }))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('VisitFormSheet: crear', () => {
  it('abre con título, "¿Cómo llega?" a pie y las fechas de hoy', () => {
    renderSheet()

    expect(screen.getByRole('dialog', { name: 'Nueva visita' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'A pie' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Hoy' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('Desde')).toHaveValue('18:00')
    expect(screen.getByLabelText('Hasta')).toHaveValue('22:00')
    expect(screen.getByRole('button', { name: 'Una vez' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('el residente: anfitrión preseleccionado y sin selector', async () => {
    const user = userEvent.setup()
    renderSheet()

    expect(screen.queryByRole('combobox', { name: 'Anfitrión' })).not.toBeInTheDocument()
    await user.type(nameField(), 'Pedro Soto')
    await submit(user)

    await waitFor(() => expect(visitApi.createVisit).toHaveBeenCalledTimes(1))
    expect(lastCreateCall()).toMatchObject({
      type: 'pedestrian',
      visitorName: 'Pedro Soto',
      hostId: HOST_ID,
      maxUses: 1,
      validFrom: new Date(2026, 11, 5, 18, 0).toISOString(),
      validUntil: new Date(2026, 11, 5, 22, 0).toISOString(),
    })
    expect(userApi.getUserOptions).not.toHaveBeenCalled()
  })

  it('con successFeedback="none" (asistente de bienvenida) entrega la visita sin aviso flotante', async () => {
    const user = userEvent.setup()
    const { onSaved } = renderSheet(CREATE, 'none')

    await user.type(nameField(), 'Pedro Soto')
    await submit(user)

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
    expect(toastMock.success).not.toHaveBeenCalled()
  })

  it('al guardar avisa, entrega la visita creada y refresca la lista', async () => {
    const user = userEvent.setup()
    const { onSaved, queryClient } = renderSheet()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    await user.type(nameField(), 'Pedro Soto')
    await submit(user)

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
    expect(onSaved.mock.calls[0]?.[0]).toMatchObject({ visitorName: 'Pedro Soto' })
    expect(onSaved.mock.calls[0]?.[1]).toBe('create')
    expect(toastMock.success).toHaveBeenCalledWith('Visita creada')
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['visits'] }))
  })

  it('un error del servidor se muestra tal cual y el formulario sigue abierto', async () => {
    visitApi.createVisit.mockRejectedValueOnce(new Error('El anfitrión no pertenece a tu familia'))
    const user = userEvent.setup()
    const { onSaved, onClose } = renderSheet()

    await user.type(nameField(), 'Pedro Soto')
    await submit(user)

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('El anfitrión no pertenece a tu familia'))
    expect(onSaved).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Nueva visita' })).toBeInTheDocument()
  })

  it('un doble envío seguido crea una sola visita', async () => {
    let resolve: (visit: Visit) => void = () => undefined
    visitApi.createVisit.mockImplementation(
      () =>
        new Promise<Visit>((res) => {
          resolve = res
        }),
    )
    const user = userEvent.setup()
    renderSheet()
    await user.type(nameField(), 'Pedro Soto')

    const form = screen.getByRole('form', { name: 'Nueva visita' })
    fireEvent.submit(form)
    fireEvent.submit(form)

    await waitFor(() => expect(visitApi.createVisit).toHaveBeenCalledTimes(1))
    await new Promise((done) => setTimeout(done, 20))
    expect(visitApi.createVisit).toHaveBeenCalledTimes(1)

    resolve(makeVisit({ visitorName: 'Pedro Soto' }))
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledTimes(1))
  })

  it('mientras se guarda no se puede cerrar (botones ni Escape); al terminar, sí', async () => {
    let resolve: (visit: Visit) => void = () => undefined
    visitApi.createVisit.mockImplementation(
      () =>
        new Promise<Visit>((res) => {
          resolve = res
        }),
    )
    const user = userEvent.setup()
    const { onClose, onSaved } = renderSheet()
    await user.type(nameField(), 'Pedro Soto')
    await submit(user)
    await waitFor(() => expect(visitApi.createVisit).toHaveBeenCalledTimes(1))

    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    await user.click(screen.getByRole('button', { name: 'Cerrar' }))
    await user.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()

    resolve(makeVisit({ visitorName: 'Pedro Soto' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cerrar' })).toBeEnabled())

    await user.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('tras un error se puede reintentar y cerrar', async () => {
    visitApi.createVisit.mockRejectedValueOnce(new Error('Falló'))
    const user = userEvent.setup()
    const { onClose } = renderSheet()
    await user.type(nameField(), 'Pedro Soto')
    await submit(user)
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Falló'))

    await submit(user)
    await waitFor(() => expect(visitApi.createVisit).toHaveBeenCalledTimes(2))

    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('"Cancelar" y la X cierran', async () => {
    const user = userEvent.setup()
    const { onClose } = renderSheet()

    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    await user.click(screen.getByRole('button', { name: 'Cerrar' }))

    expect(onClose).toHaveBeenCalledTimes(2)
  })
})

describe('VisitFormSheet: validaciones (una sola fuente: el schema)', () => {
  it('sin nombre muestra el error bajo el campo, lo enlaza con aria-describedby y no envía', async () => {
    const user = userEvent.setup()
    renderSheet()

    await submit(user)

    const field = nameField()
    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'))
    const message = screen.getByText('Escribe el nombre de la visita')
    expect(field).toHaveAttribute('aria-describedby', message.id)
    expect(visitApi.createVisit).not.toHaveBeenCalled()
  })

  it('el error aparece al salir del campo, sin esperar al envío', async () => {
    const user = userEvent.setup()
    renderSheet()

    await user.click(nameField())
    await user.tab()

    expect(await screen.findByText('Escribe el nombre de la visita')).toBeInTheDocument()
  })

  it('el fin antes del inicio se rechaza de verdad (la regla se ejecuta)', async () => {
    const user = userEvent.setup()
    renderSheet()

    await user.type(nameField(), 'Pedro Soto')
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '20:00' } })
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '18:00' } })
    await submit(user)

    expect(await screen.findByText('La visita debe terminar después de su inicio')).toBeInTheDocument()
    expect(screen.getByLabelText('Hasta')).toHaveAttribute('aria-invalid', 'true')
    expect(visitApi.createVisit).not.toHaveBeenCalled()
  })

  it('una duración mayor a un año se rechaza', async () => {
    const user = userEvent.setup()
    renderSheet()

    await user.type(nameField(), 'Pedro Soto')
    await user.click(screen.getByRole('button', { name: 'Elegir fechas' }))
    fireEvent.change(screen.getByLabelText('Fecha de fin'), { target: { value: '2028-01-10' } })
    await submit(user)

    expect(await screen.findByText('La visita no puede durar más de un año')).toBeInTheDocument()
    expect(visitApi.createVisit).not.toHaveBeenCalled()
  })

  it('una hora vacía pide indicar cuándo empieza', async () => {
    const user = userEvent.setup()
    renderSheet()

    await user.type(nameField(), 'Pedro Soto')
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '' } })
    await submit(user)

    expect(await screen.findByText('Indica cuándo empieza la visita')).toBeInTheDocument()
    expect(visitApi.createVisit).not.toHaveBeenCalled()
  })
})

describe('VisitFormSheet: vehículo', () => {
  async function chooseVehicle(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: 'En vehículo' }))
    return screen.getByLabelText('Patente') as HTMLInputElement
  }

  it('la patente solo aparece si llega en vehículo', async () => {
    const user = userEvent.setup()
    renderSheet()
    expect(screen.queryByLabelText('Patente')).not.toBeInTheDocument()

    await chooseVehicle(user)
    expect(screen.getByLabelText('Patente')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'A pie' }))
    expect(screen.queryByLabelText('Patente')).not.toBeInTheDocument()
  })

  it('es obligatoria: sin patente no se envía', async () => {
    const user = userEvent.setup()
    renderSheet()
    await chooseVehicle(user)

    await user.type(nameField(), 'Pedro Soto')
    await submit(user)

    expect(await screen.findByText('Ingresa la patente, por ejemplo KJTR42')).toBeInTheDocument()
    expect(screen.getByLabelText('Patente')).toHaveAttribute('aria-invalid', 'true')
    expect(visitApi.createVisit).not.toHaveBeenCalled()
  })

  it('se escribe en mayúsculas y solo con letras y números', async () => {
    const user = userEvent.setup()
    renderSheet()
    const plate = await chooseVehicle(user)

    await user.type(plate, 'kj-tr 42')

    expect(plate).toHaveValue('KJTR42')
  })

  it('con pocos caracteres da un ejemplo al salir del campo', async () => {
    const user = userEvent.setup()
    renderSheet()
    const plate = await chooseVehicle(user)

    await user.type(plate, 'kj')
    await user.tab()

    expect(await screen.findByText('Faltan caracteres, por ejemplo KJTR42')).toBeInTheDocument()
  })

  it('envía la patente normalizada y muestra el pase con la patente', async () => {
    const user = userEvent.setup()
    renderSheet()
    const plate = await chooseVehicle(user)

    await user.type(nameField(), 'Pedro Soto')
    await user.type(plate, 'kjtr42')
    expect(screen.getByText('KJ·TR·42')).toBeInTheDocument()
    expect(screen.getByText(/Si la cámara lee la patente/)).toBeInTheDocument()
    await submit(user)

    await waitFor(() => expect(visitApi.createVisit).toHaveBeenCalledTimes(1))
    expect(lastCreateCall()).toMatchObject({ type: 'vehicular', vehiclePlate: 'KJTR42' })
  })

  it('marca, modelo y color van en la sección plegable', async () => {
    const user = userEvent.setup()
    renderSheet()
    await chooseVehicle(user)

    await user.click(screen.getByRole('button', { name: 'Agregar RUT, teléfono o motivo' }))

    expect(screen.getByLabelText('Marca del vehículo')).toBeVisible()
    expect(screen.getByLabelText('Modelo')).toBeVisible()
    expect(screen.getByLabelText('Color')).toBeVisible()
  })
})

describe('VisitFormSheet: cuándo viene', () => {
  it('"Mañana" cambia el pase y deja las horas de siempre', async () => {
    const user = userEvent.setup()
    renderSheet()

    await user.click(screen.getByRole('button', { name: 'Mañana' }))

    expect(screen.getByRole('button', { name: 'Mañana' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Mañana, 09:00 a 20:00')).toBeInTheDocument()
  })

  it('"Fin de semana" abarca sábado y domingo', async () => {
    const user = userEvent.setup()
    renderSheet()
    await user.type(nameField(), 'Pedro Soto')

    await user.click(screen.getByRole('button', { name: 'Fin de semana' }))
    await submit(user)

    await waitFor(() => expect(visitApi.createVisit).toHaveBeenCalledTimes(1))
    expect(lastCreateCall()).toMatchObject({
      validFrom: new Date(2026, 11, 5, 9, 0).toISOString(),
      validUntil: new Date(2026, 11, 6, 20, 0).toISOString(),
    })
  })

  it('"Elegir fechas" muestra además la fecha de inicio y de fin', async () => {
    const user = userEvent.setup()
    renderSheet()
    expect(screen.queryByLabelText('Fecha de inicio')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Elegir fechas' }))

    expect(screen.getByLabelText('Fecha de inicio')).toHaveValue('2026-12-05')
    expect(screen.getByLabelText('Fecha de fin')).toHaveValue('2026-12-05')
    expect(screen.getByLabelText('Desde')).toBeInTheDocument()
  })

  it('cambiar la hora no la pisa al elegir otro día', async () => {
    const user = userEvent.setup()
    renderSheet()

    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '13:00' } })
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '14:30' } })
    await user.click(screen.getByRole('button', { name: 'Mañana' }))

    expect(screen.getByLabelText('Desde')).toHaveValue('13:00')
    expect(screen.getByLabelText('Hasta')).toHaveValue('14:30')
  })
})

describe('VisitFormSheet: cuántas veces puede entrar', () => {
  it('"Varias" pide la cantidad y la envía', async () => {
    const user = userEvent.setup()
    renderSheet()
    await user.type(nameField(), 'Pedro Soto')

    await user.click(screen.getByRole('button', { name: 'Varias' }))
    const count = screen.getByLabelText('Cantidad de ingresos', { selector: 'input' })
    await user.clear(count)
    await user.type(count, '4')
    await submit(user)

    await waitFor(() => expect(visitApi.createVisit).toHaveBeenCalledTimes(1))
    expect(lastCreateCall().maxUses).toBe(4)
  })

  it('"Varias" sin cantidad no se convierte en "sin límite": pide corregirla', async () => {
    const user = userEvent.setup()
    renderSheet()
    await user.type(nameField(), 'Pedro Soto')

    await user.click(screen.getByRole('button', { name: 'Varias' }))
    await user.clear(screen.getByLabelText('Cantidad de ingresos', { selector: 'input' }))
    await submit(user)

    expect(await screen.findByText('Indica cuántas veces puede entrar (de 1 a 1000)')).toBeInTheDocument()
    expect(visitApi.createVisit).not.toHaveBeenCalled()
  })

  it('"Sin límite" omite el tope al crear', async () => {
    const user = userEvent.setup()
    renderSheet()
    await user.type(nameField(), 'Pedro Soto')

    await user.click(screen.getByRole('button', { name: 'Sin límite' }))
    await submit(user)

    await waitFor(() => expect(visitApi.createVisit).toHaveBeenCalledTimes(1))
    expect(lastCreateCall().maxUses).toBeUndefined()
  })
})

describe('VisitFormSheet: datos opcionales', () => {
  it('RUT, teléfono y motivo parten plegados y se abren con el botón', async () => {
    const user = userEvent.setup()
    renderSheet()

    const toggle = screen.getByRole('button', { name: 'Agregar RUT, teléfono o motivo' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByLabelText('RUT o pasaporte')).not.toBeVisible()

    await user.click(toggle)

    expect(screen.getByRole('button', { name: 'Ocultar RUT, teléfono y motivo' })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(screen.getByLabelText('RUT o pasaporte')).toBeVisible()
    expect(screen.getByLabelText('Teléfono')).toBeVisible()
    expect(screen.getByLabelText('Motivo de la visita')).toBeVisible()
  })

  it('un RUT inválido se avisa y abre la sección si estaba plegada', async () => {
    const user = userEvent.setup()
    renderSheet()
    await user.type(nameField(), 'Pedro Soto')
    await user.click(screen.getByRole('button', { name: 'Agregar RUT, teléfono o motivo' }))
    await user.type(screen.getByLabelText('RUT o pasaporte'), '1')
    await user.click(screen.getByRole('button', { name: 'Ocultar RUT, teléfono y motivo' }))
    await submit(user)

    expect(await screen.findByText('Ingresa un RUT o pasaporte válido')).toBeInTheDocument()
    expect(screen.getByLabelText('RUT o pasaporte')).toBeVisible()
    expect(visitApi.createVisit).not.toHaveBeenCalled()
  })

  it('el RUT se formatea al escribir y viaja con el motivo', async () => {
    const user = userEvent.setup()
    renderSheet()
    await user.type(nameField(), 'Pedro Soto')
    await user.click(screen.getByRole('button', { name: 'Agregar RUT, teléfono o motivo' }))

    await user.type(screen.getByLabelText('RUT o pasaporte'), '123456785')
    await user.type(screen.getByLabelText('Motivo de la visita'), 'Cumpleaños')
    expect(screen.getByLabelText('RUT o pasaporte')).toHaveValue('12.345.678-5')
    await submit(user)

    await waitFor(() => expect(visitApi.createVisit).toHaveBeenCalledTimes(1))
    expect(lastCreateCall()).toMatchObject({ visitorRut: '12.345.678-5', reason: 'Cumpleaños' })
  })
})

describe('VisitFormSheet: anfitrión', () => {
  it('con más de una opción (users.read) muestra el selector con el usuario actual preseleccionado', async () => {
    permissionsState.permissions = ['users.read']
    userApi.getUserOptions.mockResolvedValue([
      { id: '77777777-7777-4777-8777-777777777777', name: 'Nora Mínima', family: { id: 'f-1', name: 'Familia Pérez' } },
      { id: HOST_ID, name: 'Camila Rojas', family: null },
    ])
    const user = userEvent.setup()
    renderSheet()

    const select = await screen.findByRole('combobox', { name: 'Anfitrión' })
    expect(within(select).getByRole('option', { name: 'Nora Mínima · Familia Pérez' })).toBeInTheDocument()
    expect(within(select).getByRole('option', { name: 'Camila Rojas (tú)' })).toBeInTheDocument()
    expect(select).toHaveValue(HOST_ID)

    await user.type(nameField(), 'Pedro Soto')
    await user.selectOptions(select, '77777777-7777-4777-8777-777777777777')
    await submit(user)

    await waitFor(() => expect(visitApi.createVisit).toHaveBeenCalledTimes(1))
    expect(lastCreateCall().hostId).toBe('77777777-7777-4777-8777-777777777777')
  })
})

describe('VisitFormSheet: editar', () => {
  it('precarga la hora local de la visita y la devuelve sin correrla de huso', async () => {
    const visit = makeVisit({ type: 'pedestrian', maxUses: 3 })
    const user = userEvent.setup()
    const { onSaved } = renderSheet({ mode: 'edit', visit })

    expect(screen.getByRole('dialog', { name: 'Editar visita' })).toBeInTheDocument()
    expect(nameField()).toHaveValue('Pedro Soto')
    expect(screen.getByLabelText('Desde')).toHaveValue('09:30')
    expect(screen.getByLabelText('Hasta')).toHaveValue('12:15')
    expect(screen.getByLabelText('Fecha de inicio')).toHaveValue('2026-12-02')
    expect(screen.getByRole('button', { name: 'Varias' })).toHaveAttribute('aria-pressed', 'true')

    await submit(user, 'Guardar cambios')

    await waitFor(() => expect(visitApi.updateVisit).toHaveBeenCalledTimes(1))
    const call = visitApi.updateVisit.mock.calls[0]?.[0]
    expect(call?.id).toBe(visit.id)
    expect(call?.formData.validFrom).toBe(visit.validFrom.toISOString())
    expect(call?.formData.validUntil).toBe(visit.validUntil.toISOString())
    expect(call?.formData.maxUses).toBe(3)
    expect(visitApi.createVisit).not.toHaveBeenCalled()
    expect(toastMock.success).toHaveBeenCalledWith('Cambios guardados')
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
    expect(onSaved.mock.calls[0]?.[1]).toBe('edit')
  })

  it('quitar el límite de ingresos envía maxUses: null', async () => {
    const user = userEvent.setup()
    renderSheet({ mode: 'edit', visit: makeVisit({ maxUses: 3 }) })

    await user.click(screen.getByRole('button', { name: 'Sin límite' }))
    await submit(user, 'Guardar cambios')

    await waitFor(() => expect(visitApi.updateVisit).toHaveBeenCalledTimes(1))
    expect(visitApi.updateVisit.mock.calls[0]?.[0].formData.maxUses).toBeNull()
  })

  it('tras un 409 muestra el mensaje del servidor y refresca la lista', async () => {
    visitApi.updateVisit.mockRejectedValueOnce(new Error('No se puede editar la visita: está activa'))
    const user = userEvent.setup()
    const { queryClient, onSaved } = renderSheet({ mode: 'edit', visit: makeVisit() })
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    await submit(user, 'Guardar cambios')

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith('No se puede editar la visita: está activa'),
    )
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['visits'] }))
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('borrar el RUT y el motivo los envía vacíos para que el servidor los limpie', async () => {
    const user = userEvent.setup()
    renderSheet({ mode: 'edit', visit: makeVisit({ visitorRut: '12.345.678-5', reason: 'Gasfíter' }) })

    await user.clear(screen.getByLabelText('RUT o pasaporte'))
    await user.clear(screen.getByLabelText('Motivo de la visita'))
    await submit(user, 'Guardar cambios')

    await waitFor(() => expect(visitApi.updateVisit).toHaveBeenCalledTimes(1))
    const formData = visitApi.updateVisit.mock.calls[0]?.[0].formData
    expect(formData?.visitorRut).toBe('')
    expect(formData?.reason).toBe('')
  })

  it('al crear, los opcionales vacíos no viajan', async () => {
    const user = userEvent.setup()
    renderSheet()

    await user.type(nameField(), 'Pedro Soto')
    await submit(user)

    await waitFor(() => expect(visitApi.createVisit).toHaveBeenCalledTimes(1))
    const sent = lastCreateCall()
    expect(sent.visitorRut).toBeUndefined()
    expect(sent.reason).toBeUndefined()
  })

  it('marca, modelo y color del vehículo son de solo lectura al editar, con su explicación, y no viajan', async () => {
    const user = userEvent.setup()
    const vehicle = {
      id: '77777777-7777-4777-8777-777777777777',
      plate: 'ABCD12',
      brand: 'Toyota',
      model: 'Corolla',
      color: 'Blanco',
      createdAt: new Date(2026, 11, 1),
      updatedAt: new Date(2026, 11, 1),
    }
    renderSheet({ mode: 'edit', visit: makeVisit({ type: 'vehicular', vehicle }) })

    for (const label of ['Marca del vehículo', 'Modelo', 'Color']) {
      expect(screen.getByLabelText(label)).toHaveAttribute('readonly')
    }
    expect(screen.getByLabelText('Marca del vehículo')).toHaveValue('Toyota')
    expect(screen.getByLabelText('Marca del vehículo')).toHaveAccessibleDescription(
      /no se pueden cambiar al editar/,
    )

    await submit(user, 'Guardar cambios')

    await waitFor(() => expect(visitApi.updateVisit).toHaveBeenCalledTimes(1))
    const formData = visitApi.updateVisit.mock.calls[0]?.[0].formData
    expect(formData?.vehiclePlate).toBe('ABCD12')
    expect(formData?.vehicleBrand).toBeUndefined()
    expect(formData?.vehicleModel).toBeUndefined()
    expect(formData?.vehicleColor).toBeUndefined()
  })

  it('al crear, marca, modelo y color siguen editables', async () => {
    const user = userEvent.setup()
    renderSheet()
    await user.click(screen.getByRole('button', { name: 'En vehículo' }))
    await user.click(screen.getByRole('button', { name: 'Agregar RUT, teléfono o motivo' }))

    expect(screen.getByLabelText('Marca del vehículo')).not.toHaveAttribute('readonly')
    expect(screen.queryByText(/no se pueden cambiar al editar/)).not.toBeInTheDocument()
  })

  it('abre la sección de datos opcionales si la visita ya los trae', () => {
    renderSheet({ mode: 'edit', visit: makeVisit({ visitorRut: '12.345.678-5', reason: 'Gasfíter' }) })

    expect(screen.getByLabelText('RUT o pasaporte')).toBeVisible()
    expect(screen.getByLabelText('RUT o pasaporte')).toHaveValue('12.345.678-5')
    expect(screen.getByLabelText('Motivo de la visita')).toHaveValue('Gasfíter')
  })

  it('el pase de vista previa muestra los ingresos usados', () => {
    renderSheet({ mode: 'edit', visit: makeVisit({ status: 'ready', usedCount: 1, maxUses: 3 }) })

    expect(screen.getByText('1 de 3')).toBeInTheDocument()
    expect(screen.getByText('El código no cambia al guardar.')).toBeInTheDocument()
  })
})

describe('VisitFormSheet: invitar de nuevo', () => {
  it('precarga los datos de la visita anterior con las fechas de hoy y crea una visita nueva', async () => {
    const previous = makeVisit({
      type: 'vehicular',
      visitorName: 'Jorge Mella',
      requestedPlate: 'BBCL21',
      status: 'completed',
      usedCount: 1,
      maxUses: 2,
    })
    const user = userEvent.setup()
    const { onSaved } = renderSheet({ mode: 'invite', visit: previous })

    expect(screen.getByRole('dialog', { name: 'Invitar de nuevo' })).toBeInTheDocument()
    expect(nameField()).toHaveValue('Jorge Mella')
    expect(screen.getByRole('button', { name: 'En vehículo' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('Patente')).toHaveValue('BBCL21')
    expect(screen.getByRole('button', { name: 'Hoy' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('Desde')).toHaveValue('18:00')

    await submit(user)

    await waitFor(() => expect(visitApi.createVisit).toHaveBeenCalledTimes(1))
    expect(lastCreateCall()).toMatchObject({
      visitorName: 'Jorge Mella',
      vehiclePlate: 'BBCL21',
      maxUses: 2,
      validFrom: new Date(2026, 11, 5, 18, 0).toISOString(),
    })
    expect(visitApi.updateVisit).not.toHaveBeenCalled()
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(onSaved.mock.calls[0]?.[1]).toBe('invite')
  })
})

describe('VisitFormSheet: vista previa del pase', () => {
  it('se actualiza mientras se escribe', async () => {
    const user = userEvent.setup()
    renderSheet()

    expect(screen.getByRole('heading', { name: 'ASÍ QUEDA EL PASE' })).toBeInTheDocument()
    expect(screen.getByRole('article', { name: 'Nombre de la visita' })).toBeInTheDocument()
    expect(screen.getByText('Hoy, 18:00 a 22:00')).toBeInTheDocument()
    expect(screen.getByText('1 disponible')).toBeInTheDocument()
    expect(screen.getByText('El código se genera al crear la visita.')).toBeInTheDocument()

    await user.type(nameField(), 'María González')

    expect(screen.getByRole('article', { name: 'María González' })).toBeInTheDocument()
  })

  it('con un rango inválido pide elegir cuándo viene', () => {
    renderSheet()

    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '' } })

    expect(screen.getByText('Elige cuándo viene')).toBeInTheDocument()
  })
})

describe('VisitFormSheet: celular', () => {
  beforeEach(() => {
    mediaState.isDesktop = false
  })

  it('el botón fijo dice "Crear visita y compartir" y no hay "Cancelar" ni columna de vista previa', () => {
    renderSheet()

    expect(screen.getByRole('button', { name: 'Crear visita y compartir' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'ASÍ QUEDA EL PASE' })).not.toBeInTheDocument()
    // La vista previa compacta va arriba, dentro del formulario.
    expect(screen.getByText('ASÍ QUEDA EL PASE')).toBeInTheDocument()
  })

  it('al editar dice "Guardar cambios"', () => {
    renderSheet({ mode: 'edit', visit: makeVisit() })

    expect(screen.getByRole('button', { name: 'Guardar cambios' })).toBeInTheDocument()
  })

  it('es una hoja inferior: se cierra deslizándola hacia abajo', () => {
    const { onClose } = renderSheet()
    const dialog = screen.getByRole('dialog', { name: 'Nueva visita' })
    expect(dialog.querySelector('[data-layout]')).toHaveAttribute('data-layout', 'mobile')

    swipeSheetDown(dialog)

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('mientras se guarda, deslizarla no la cierra: vuelve a su sitio', async () => {
    visitApi.createVisit.mockImplementation(() => new Promise<Visit>(() => undefined))
    const user = userEvent.setup()
    const { onClose } = renderSheet()
    await user.type(nameField(), 'Pedro Soto')
    await submit(user, 'Crear visita y compartir')
    await waitFor(() => expect(visitApi.createVisit).toHaveBeenCalledTimes(1))

    const panel = swipeSheetDown(screen.getByRole('dialog', { name: 'Nueva visita' }))

    expect(onClose).not.toHaveBeenCalled()
    expect(panel.style.transform).toBe('translateY(0px)')
  })

  it('el cuerpo es el único con scroll y no se desborda a los lados; el botón queda en el pie fijo', () => {
    renderSheet()

    const dialog = screen.getByRole('dialog', { name: 'Nueva visita' })
    const body = dialog.querySelector('[data-sheet-body]')
    expect(body).toHaveClass('overflow-y-auto', 'overflow-x-hidden', 'min-w-0')
    expect(dialog.querySelector('footer')).toContainElement(screen.getByRole('button', { name: 'Crear visita y compartir' }))
    // Causa del desborde lateral: el <fieldset> de fechas (min-content por defecto) y los campos de fecha y hora
    // con su ancho intrínseco ensanchaban la hoja. Los dos llevan `min-w-0`.
    expect(screen.getByLabelText('Desde').closest('fieldset')).toHaveClass('min-w-0')
    expect(screen.getByLabelText('Desde')).toHaveClass('min-w-0', 'max-w-full')
  })

  it('los campos de texto tienen 16px (text-base) para que iOS no haga zoom', () => {
    renderSheet()

    expect(nameField()).toHaveClass('text-base')
  })
})

describe('VisitFormSheet: cerrado', () => {
  it('con target null no muestra nada', () => {
    renderWithProviders(<VisitFormSheet target={null} onClose={vi.fn()} onSaved={vi.fn()} />)

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe('VisitFormSheet: Idempotency-Key al crear', () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
  const keyOfCall = (index: number): string | undefined => visitApi.createVisit.mock.calls[index]?.[1]

  it('envía una clave UUID con la creación', async () => {
    const user = userEvent.setup()
    renderSheet()

    await user.type(nameField(), 'Pedro Soto')
    await submit(user)

    await waitFor(() => expect(visitApi.createVisit).toHaveBeenCalledTimes(1))
    expect(keyOfCall(0)).toMatch(UUID)
  })

  it('reintentar tras un error reenvía la MISMA clave, aunque cambien los datos', async () => {
    visitApi.createVisit.mockRejectedValueOnce(new ApiError('Error al crear la visita', null))
    const user = userEvent.setup()
    renderSheet()
    await user.type(nameField(), 'Pedro Soto')
    await submit(user)
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledTimes(1))

    await user.type(nameField(), ' Pérez')
    await submit(user)
    await waitFor(() => expect(visitApi.createVisit).toHaveBeenCalledTimes(2))

    expect(keyOfCall(0)).toMatch(UUID)
    expect(keyOfCall(1)).toBe(keyOfCall(0))
    expect(lastCreateCall().visitorName).toBe('Pedro Soto Pérez')
  })

  it('cerrar y abrir otro formulario usa una clave nueva', async () => {
    visitApi.createVisit.mockRejectedValueOnce(new ApiError('Error al crear la visita', null))
    const user = userEvent.setup()
    const onClose = vi.fn()
    const onSaved = vi.fn()
    const { rerender } = renderWithProviders(<VisitFormSheet target={CREATE} onClose={onClose} onSaved={onSaved} />)
    await user.type(nameField(), 'Pedro Soto')
    await submit(user)
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledTimes(1))

    const reopened: VisitFormTarget = { mode: 'create' }
    rerender(<VisitFormSheet target={reopened} onClose={onClose} onSaved={onSaved} />)
    await user.type(nameField(), 'Pedro Soto')
    await submit(user)
    await waitFor(() => expect(visitApi.createVisit).toHaveBeenCalledTimes(2))

    expect(keyOfCall(1)).toMatch(UUID)
    expect(keyOfCall(1)).not.toBe(keyOfCall(0))
  })

  it('tras crear con éxito, otro envío desde el mismo formulario usa una clave nueva', async () => {
    const user = userEvent.setup()
    renderSheet()
    await user.type(nameField(), 'Pedro Soto')
    await submit(user)
    await waitFor(() => expect(visitApi.createVisit).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Crear visita' })).toBeEnabled())

    await submit(user)
    await waitFor(() => expect(visitApi.createVisit).toHaveBeenCalledTimes(2))

    expect(keyOfCall(1)).not.toBe(keyOfCall(0))
  })

  it('cerrar (target null) y reabrir con la MISMA constante de creación usa una clave nueva', async () => {
    visitApi.createVisit.mockRejectedValueOnce(new ApiError('Error al crear la visita', null))
    const user = userEvent.setup()
    const onClose = vi.fn()
    const onSaved = vi.fn()
    const { rerender } = renderWithProviders(<VisitFormSheet target={CREATE} onClose={onClose} onSaved={onSaved} />)
    await user.type(nameField(), 'Pedro Soto')
    await submit(user)
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledTimes(1))

    rerender(<VisitFormSheet target={null} onClose={onClose} onSaved={onSaved} />)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nueva visita' })).not.toBeInTheDocument())
    rerender(<VisitFormSheet target={CREATE} onClose={onClose} onSaved={onSaved} />)
    await user.type(await screen.findByRole('textbox', { name: 'Nombre de la visita' }), 'Pedro Soto')
    await submit(user)
    await waitFor(() => expect(visitApi.createVisit).toHaveBeenCalledTimes(2))

    expect(keyOfCall(1)).toMatch(UUID)
    expect(keyOfCall(1)).not.toBe(keyOfCall(0))
  })

  it('editar no envía clave', async () => {
    const user = userEvent.setup()
    renderSheet({ mode: 'edit', visit: makeVisit() })

    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }))

    await waitFor(() => expect(visitApi.updateVisit).toHaveBeenCalledTimes(1))
    expect(visitApi.createVisit).not.toHaveBeenCalled()
  })
})

describe('VisitFormSheet: resultado incierto al crear', () => {
  async function failWith(error: Error) {
    visitApi.createVisit.mockRejectedValueOnce(error)
    const user = userEvent.setup()
    const view = renderSheet()
    await user.type(nameField(), 'Pedro Soto')
    await submit(user)
    return view
  }

  it.each([
    ['sin respuesta (red, timeout)', new ApiError('Error al crear la visita', null, null, null, true)],
    ['502', new ApiError('Error al crear la visita', 502)],
    ['503', new ApiError('Error al crear la visita', 503)],
    ['504', new ApiError('Error al crear la visita', 504)],
  ])('%s: avisa que no pudimos confirmar si se guardó', async (_label, error) => {
    const { onSaved } = await failWith(error)

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(UNCERTAIN_SAVE_MESSAGE))
    expect(onSaved).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Nueva visita' })).toBeInTheDocument()
  })

  it.each([
    [400, 'El anfitrión no pertenece a tu familia'],
    [409, 'Ya existe una visita con esos datos'],
  ])('%s con mensaje del servidor: se muestra tal cual', async (status, message) => {
    await failWith(new ApiError(message, status))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(message))
    expect(toastMock.error).not.toHaveBeenCalledWith(UNCERTAIN_SAVE_MESSAGE)
  })

  it('un error local sin estado (no viene de la red) muestra su mensaje, no "No pudimos confirmar"', async () => {
    await failWith(new ApiError('Respuesta con formato inesperado', null))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Respuesta con formato inesperado'))
    expect(toastMock.error).not.toHaveBeenCalledWith(UNCERTAIN_SAVE_MESSAGE)
  })

  it('un 422 (la clave ya se usó con otros datos) muestra el mensaje del servidor, mantiene la clave y refresca la lista', async () => {
    const message = 'Ya se guardó un registro con los datos del primer intento. Revisa tu lista y edítalo desde ahí.'
    visitApi.createVisit.mockRejectedValueOnce(new ApiError(message, 422))
    const user = userEvent.setup()
    const { queryClient } = renderSheet()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await user.type(nameField(), 'Pedro Soto')
    await submit(user)

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(message))
    expect(toastMock.error).not.toHaveBeenCalledWith(UNCERTAIN_SAVE_MESSAGE)
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['visits'] }))

    visitApi.createVisit.mockRejectedValueOnce(new ApiError(message, 422))
    await submit(user)
    await waitFor(() => expect(visitApi.createVisit).toHaveBeenCalledTimes(2))
    expect(visitApi.createVisit.mock.calls[1]?.[1]).toBe(visitApi.createVisit.mock.calls[0]?.[1])
  })

  it.each([IDEMPOTENCY_RECORD_DELETED_MESSAGE, IDEMPOTENCY_EXPIRED_MESSAGE])(
    'un 409 de idempotencia ("%s") muestra el mensaje del servidor y refresca la lista',
    async (message) => {
      visitApi.createVisit.mockRejectedValueOnce(new ApiError(message, 409))
      const user = userEvent.setup()
      const { queryClient } = renderSheet()
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
      await user.type(nameField(), 'Pedro Soto')
      await submit(user)

      await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(message))
      await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['visits'] }))
      expect(toastMock.error).not.toHaveBeenCalledWith(UNCERTAIN_SAVE_MESSAGE)
    },
  )

  it('refresca la lista de visitas para que se vea si quedó creada', async () => {
    visitApi.createVisit.mockRejectedValueOnce(new ApiError('Error al crear la visita', null, null, null, true))
    const user = userEvent.setup()
    const { queryClient } = renderSheet()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    await user.type(nameField(), 'Pedro Soto')
    await submit(user)

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(UNCERTAIN_SAVE_MESSAGE))
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['visits'] }))
  })
})
