import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { IDEMPOTENCY_EXPIRED_MESSAGE, IDEMPOTENCY_RECORD_DELETED_MESSAGE } from '@/helpers/idempotency'
import { UNCERTAIN_SAVE_MESSAGE } from '@/helpers/uncertainOutcome'
import { PLATE_LOCKED_HINT, VEHICLE_ESCALATION_FORBIDDEN_MESSAGE } from '@/helpers/vehicleAccess'
import { renderWithProviders } from '@/test/renderWithProviders'
import { makeDetail, makeVehicle, OWNER_ID } from '@/test/vehicleFixtures'
import type { VehicleRoleKey } from '@/test/vehicleRoles'
import type {
  CondominiumOption,
  CreateVehiclePayload,
  UpdateVehiclePayload,
  UserSummary,
  Vehicle,
  VehicleDetail,
} from '@/types/index'
import { VehicleFormSheet, type VehicleFormTarget } from './VehicleFormSheet'

const vehicleApi = vi.hoisted(() => ({
  createVehicle: vi.fn<(payload: CreateVehiclePayload, idempotencyKey?: string) => Promise<Vehicle>>(),
  updateVehicle: vi.fn<(variables: { id: string; formData: UpdateVehiclePayload }) => Promise<Vehicle>>(),
  getVehicleByPlate: vi.fn<(plate: string) => Promise<VehicleDetail>>(),
}))
vi.mock('@/api/VehicleAPI', () => vehicleApi)

const userApi = vi.hoisted(() => ({ getUserOptions: vi.fn<() => Promise<UserSummary[]>>() }))
vi.mock('@/api/UserAPI', () => userApi)

// El selector de condominio (solo super-admin) pide la lista a la API.
const onboardingApi = vi.hoisted(() => ({ listCondominiums: vi.fn(async () => [] as CondominiumOption[]) }))
vi.mock('@/api/OnboardingAPI', () => onboardingApi)

const roleState = vi.hoisted(() => ({ role: 'admin' as VehicleRoleKey, isSuperAdmin: false }))
vi.mock('@/hooks/usePermissions', async () => {
  const { permissionsFor } = await import('@/test/vehicleRoles')
  return { usePermissions: () => ({ ...permissionsFor(roleState.role), isSuperAdmin: roleState.isSuperAdmin }) }
})

const mediaState = vi.hoisted(() => ({ isDesktop: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => mediaState.isDesktop }))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const OWNER: UserSummary = {
  id: '44444444-4444-4444-8444-444444444444',
  name: 'Rosa Residente',
  family: { id: '55555555-5555-4555-8555-555555555555', name: 'Familia Rojas' },
}

const CREATE: VehicleFormTarget = { mode: 'create' }
const SAVED = makeVehicle({ id: '99999999-9999-4999-8999-999999999999', plate: 'ABCD12' })

function renderSheet(target: VehicleFormTarget = CREATE, role: VehicleRoleKey = 'admin', successFeedback?: 'toast' | 'none') {
  roleState.role = role
  const onClose = vi.fn()
  const onSaved = vi.fn()
  const onViewExisting = vi.fn()
  const result = renderWithProviders(
    <VehicleFormSheet target={target} onClose={onClose} onSaved={onSaved} onViewExisting={onViewExisting} successFeedback={successFeedback} />,
  )
  return { ...result, onClose, onSaved, onViewExisting }
}

const plateInput = () => screen.getByLabelText('Patente')
const submitButton = (name: string) => screen.getByRole('button', { name })

beforeEach(() => {
  vi.clearAllMocks()
  roleState.role = 'admin'
  roleState.isSuperAdmin = false
  mediaState.isDesktop = true
  userApi.getUserOptions.mockResolvedValue([OWNER])
  vehicleApi.createVehicle.mockResolvedValue(SAVED)
  vehicleApi.updateVehicle.mockResolvedValue(SAVED)
  vehicleApi.getVehicleByPlate.mockRejectedValue(new ApiError('no', 404))
})

describe('VehicleFormSheet: crear', () => {
  it('abre con la patente vacía, "Residente" elegido y su frase', () => {
    renderSheet()

    expect(screen.getByRole('heading', { name: 'Registrar vehículo' })).toBeInTheDocument()
    expect(plateInput()).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Residente' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('El portón abre solo al reconocer la patente.')).toBeInTheDocument()
  })

  it('con la patente que viene del enlace (?plate=) ya escrita', () => {
    renderSheet({ mode: 'create', plate: 'kj-tr 42' })

    expect(plateInput()).toHaveValue('KJTR42')
    expect(screen.getByText('Formato chileno')).toBeInTheDocument()
  })

  it('con la patente de un enlace el acceso NO viene elegido: hay que elegirlo y no se guarda sin hacerlo', async () => {
    const user = userEvent.setup()
    renderSheet({ mode: 'create', plate: 'KJTR42' })

    for (const name of ['Residente', 'Visitante', 'Servicio']) {
      expect(screen.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'false')
    }
    expect(screen.getByText('Elige cómo entra este vehículo.')).toBeInTheDocument()

    await user.click(submitButton('Registrar vehículo'))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Falta elegir cómo entra')
    expect(screen.getByRole('group', { name: 'Cómo entra' })).toHaveAccessibleDescription(/Falta elegir cómo entra/)
    expect(vehicleApi.createVehicle).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Visitante' }))
    expect(screen.queryByText(/Falta elegir cómo entra/)).not.toBeInTheDocument()
    await user.click(submitButton('Registrar vehículo'))

    await waitFor(() => expect(vehicleApi.createVehicle).toHaveBeenCalledTimes(1))
    expect(vehicleApi.createVehicle.mock.calls[0]?.[0]).toMatchObject({ plate: 'KJTR42', accessLevel: 'visitante' })
  })

  it('abierto desde "Registrar vehículo" (sin patente) mantiene "Residente" elegido', async () => {
    const user = userEvent.setup()
    renderSheet({ mode: 'create' })

    expect(screen.getByRole('button', { name: 'Residente' })).toHaveAttribute('aria-pressed', 'true')
    await user.type(plateInput(), 'ABCD12')
    await user.click(submitButton('Registrar vehículo'))

    await waitFor(() => expect(vehicleApi.createVehicle).toHaveBeenCalledTimes(1))
    expect(vehicleApi.createVehicle.mock.calls[0]?.[0]).toMatchObject({ accessLevel: 'residente' })
  })

  it('envía el contrato: patente limpia, acceso, propietario, tipo y descripción', async () => {
    const user = userEvent.setup()
    const { onSaved } = renderSheet()

    await screen.findByRole('option', { name: 'Rosa Residente · Familia Rojas' })
    await user.type(plateInput(), 'abcd12')
    await user.click(screen.getByRole('button', { name: 'Visitante' }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Propietario' }), OWNER.id)
    await user.click(screen.getByRole('button', { name: 'Moto' }))
    await user.type(screen.getByLabelText('Marca'), 'Yamaha')
    await user.type(screen.getByLabelText('Año'), '2020')
    await user.click(submitButton('Registrar vehículo'))

    await waitFor(() => expect(vehicleApi.createVehicle).toHaveBeenCalledTimes(1))
    expect(vehicleApi.createVehicle.mock.calls[0]?.[0]).toMatchObject({
      plate: 'ABCD12',
      accessLevel: 'visitante',
      ownerId: OWNER.id,
      vehicleType: 'moto',
      brand: 'Yamaha',
      year: 2020,
      active: true,
    })
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(SAVED, 'create'))
    expect(toastMock.success).toHaveBeenCalledWith('Vehículo registrado')
  })

  it('con successFeedback="none" (asistente de bienvenida) guarda y entrega el vehículo sin aviso flotante', async () => {
    const user = userEvent.setup()
    const { onSaved } = renderSheet(CREATE, 'admin', 'none')

    await user.type(plateInput(), 'ABCD12')
    await user.click(submitButton('Registrar vehículo'))

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(SAVED, 'create'))
    expect(toastMock.success).not.toHaveBeenCalled()
  })

  it('sin elegir tipo ni propietario: no envía "" (el backend respondería 400) ni año NaN', async () => {
    const user = userEvent.setup()
    renderSheet()

    await user.type(plateInput(), 'ABCD12')
    await user.click(submitButton('Registrar vehículo'))

    await waitFor(() => expect(vehicleApi.createVehicle).toHaveBeenCalledTimes(1))
    const payload = vehicleApi.createVehicle.mock.calls[0]?.[0]
    expect(payload).toMatchObject({ plate: 'ABCD12', accessLevel: 'residente' })
    expect(payload).not.toHaveProperty('vehicleType')
    expect(payload).not.toHaveProperty('ownerId')
    expect(payload).not.toHaveProperty('organizationId')
    expect(payload?.year).toBeUndefined()
  })

  it('un tipo se puede quitar volviendo a tocarlo', async () => {
    const user = userEvent.setup()
    renderSheet()

    const moto = screen.getByRole('button', { name: 'Moto' })
    await user.click(moto)
    expect(moto).toHaveAttribute('aria-pressed', 'true')
    await user.click(moto)
    expect(moto).toHaveAttribute('aria-pressed', 'false')
  })

  it('una moto (patente de 5) se guarda: el aviso no bloquea', async () => {
    const user = userEvent.setup()
    renderSheet()

    await user.type(plateInput(), 'rwk58')
    await user.click(submitButton('Registrar vehículo'))

    await waitFor(() => expect(vehicleApi.createVehicle).toHaveBeenCalledTimes(1))
    expect(vehicleApi.createVehicle.mock.calls[0]?.[0]).toMatchObject({ plate: 'RWK58' })
  })

  it('con menos de 2 caracteres no envía y lo dice en el campo', async () => {
    const user = userEvent.setup()
    renderSheet()

    await user.type(plateInput(), 'K')
    await user.click(submitButton('Registrar vehículo'))

    expect(await screen.findByText('La patente debe tener entre 2 y 16 letras o números')).toBeInTheDocument()
    expect(vehicleApi.createVehicle).not.toHaveBeenCalled()
  })

  it('un año fuera de rango se rechaza', async () => {
    const user = userEvent.setup()
    renderSheet()

    await user.type(plateInput(), 'ABCD12')
    await user.type(screen.getByLabelText('Año'), '1800')
    await user.click(submitButton('Registrar vehículo'))

    expect(await screen.findByText('Ingresa un año válido')).toBeInTheDocument()
    expect(vehicleApi.createVehicle).not.toHaveBeenCalled()
  })

  it('Cancelar cierra sin guardar', async () => {
    const user = userEvent.setup()
    const { onClose } = renderSheet()

    await user.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(vehicleApi.createVehicle).not.toHaveBeenCalled()
  })
})

describe('VehicleFormSheet: patente duplicada (409)', () => {
  it('el error queda en el campo (sin aviso aparte) y el formulario sigue abierto', async () => {
    vehicleApi.createVehicle.mockRejectedValueOnce(new ApiError('Ya existe un vehículo con esa patente en el condominio', 409))
    const user = userEvent.setup()
    const { onSaved } = renderSheet()

    await user.type(plateInput(), 'ABCD12')
    await user.click(submitButton('Registrar vehículo'))

    expect(await screen.findByText(/Ya está registrada/)).toBeInTheDocument()
    expect(plateInput()).toHaveAttribute('aria-invalid', 'true')
    expect(toastMock.error).not.toHaveBeenCalled()
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('"Ver ese vehículo" abre el que ya la tiene', async () => {
    vehicleApi.createVehicle.mockRejectedValueOnce(new ApiError('dup', 409))
    vehicleApi.getVehicleByPlate.mockResolvedValueOnce(makeDetail({ id: 'existing-id' }))
    const user = userEvent.setup()
    const { onViewExisting } = renderSheet()

    await user.type(plateInput(), 'ABCD12')
    await user.click(submitButton('Registrar vehículo'))
    await user.click(await screen.findByRole('button', { name: /Ver ese vehículo/ }))

    expect(vehicleApi.getVehicleByPlate).toHaveBeenCalledWith('ABCD12')
    expect(onViewExisting).toHaveBeenCalledWith('existing-id')
  })

  it('al corregir la patente el error se va', async () => {
    vehicleApi.createVehicle.mockRejectedValueOnce(new ApiError('dup', 409))
    const user = userEvent.setup()
    renderSheet()

    await user.type(plateInput(), 'ABCD12')
    await user.click(submitButton('Registrar vehículo'))
    await screen.findByText(/Ya está registrada/)
    await user.type(plateInput(), '3')

    expect(screen.queryByText(/Ya está registrada/)).not.toBeInTheDocument()
  })
})

describe('VehicleFormSheet: elegir cómo entra', () => {
  it('la frase cambia con cada opción y el grupo la tiene como descripción', async () => {
    const user = userEvent.setup()
    renderSheet()

    const group = screen.getByRole('group', { name: 'Cómo entra' })
    expect(group).toHaveAccessibleDescription('El portón abre solo al reconocer la patente.')

    await user.click(screen.getByRole('button', { name: 'Visitante' }))
    expect(group).toHaveAccessibleDescription('Abre solo si la patente tiene una visita vigente.')

    await user.click(screen.getByRole('button', { name: 'Servicio' }))
    expect(group).toHaveAccessibleDescription('No abre solo: portería decide cada ingreso.')
  })
})

describe('VehicleFormSheet: editar', () => {
  const EXISTING = makeVehicle({ vehicleType: 'camioneta', accessLevel: 'residente', owner: { id: OWNER.id, name: OWNER.name } })

  it('administración: precarga, permite cambiar el acceso y quitar el propietario; no envía "active"', async () => {
    const user = userEvent.setup()
    const { onSaved } = renderSheet({ mode: 'edit', vehicle: EXISTING })

    expect(plateInput()).toHaveValue('KJTR42')
    expect(plateInput()).not.toHaveAttribute('readonly')
    expect(screen.getByRole('heading', { name: 'Editar vehículo' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Camioneta' })).toHaveAttribute('aria-pressed', 'true')
    await screen.findByRole('option', { name: 'Rosa Residente · Familia Rojas' })
    expect(screen.getByRole('combobox', { name: 'Propietario' })).toHaveValue(OWNER.id)

    await user.click(screen.getByRole('button', { name: 'Servicio' }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Propietario' }), '')
    await user.click(submitButton('Guardar cambios'))

    await waitFor(() => expect(vehicleApi.updateVehicle).toHaveBeenCalledTimes(1))
    const call = vehicleApi.updateVehicle.mock.calls[0]?.[0]
    expect(call?.id).toBe(EXISTING.id)
    expect(call?.formData).toMatchObject({ plate: 'KJTR42', vehicleType: 'camioneta', accessLevel: 'servicio', ownerId: null })
    expect(call?.formData).not.toHaveProperty('active')
    expect(call?.formData).not.toHaveProperty('organizationId')
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(SAVED, 'edit'))
    expect(toastMock.success).toHaveBeenCalledWith('Cambios guardados')
  })

  it('quitar el tipo al editar envía null (limpia la carrocería)', async () => {
    const user = userEvent.setup()
    renderSheet({ mode: 'edit', vehicle: { ...EXISTING, owner: null, ownerId: null } })

    await user.click(screen.getByRole('button', { name: 'Camioneta' }))
    await user.click(submitButton('Guardar cambios'))

    await waitFor(() => expect(vehicleApi.updateVehicle).toHaveBeenCalledTimes(1))
    expect(vehicleApi.updateVehicle.mock.calls[0]?.[0]?.formData).toMatchObject({ vehicleType: null })
  })

  it('residente: la patente es de solo lectura, con su ayuda, y el PUT no lleva patente ni propietario', async () => {
    const user = userEvent.setup()
    renderSheet({ mode: 'edit', vehicle: EXISTING }, 'residente')

    expect(plateInput()).toHaveAttribute('readonly')
    expect(plateInput()).toHaveAccessibleDescription(PLATE_LOCKED_HINT)
    expect(screen.queryByRole('combobox', { name: 'Propietario' })).not.toBeInTheDocument()
    await user.type(plateInput(), 'X')
    await user.click(submitButton('Guardar cambios'))

    await waitFor(() => expect(vehicleApi.updateVehicle).toHaveBeenCalledTimes(1))
    const formData = vehicleApi.updateVehicle.mock.calls[0]?.[0]?.formData
    expect(formData).not.toHaveProperty('plate')
    expect(formData).not.toHaveProperty('ownerId')
  })

  it('residente: puede reducir el acceso pero no volver a subirlo (la opción queda deshabilitada y se explica)', async () => {
    renderSheet({ mode: 'edit', vehicle: { ...EXISTING, accessLevel: 'visitante' } }, 'residente')

    expect(screen.getByRole('button', { name: 'Residente' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Visitante' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Servicio' })).toBeEnabled()
    expect(screen.getByText(/pídeselo a la administración/)).toBeInTheDocument()
  })

  it('residente con acceso de residente: puede mantenerlo', () => {
    renderSheet({ mode: 'edit', vehicle: EXISTING }, 'residente')

    expect(screen.getByRole('button', { name: 'Residente' })).toBeEnabled()
    expect(screen.queryByText(/pídeselo a la administración/)).not.toBeInTheDocument()
  })

  it('un 403 al ampliar el acceso muestra el mensaje claro', async () => {
    vehicleApi.updateVehicle.mockRejectedValueOnce(new ApiError('Forbidden', 403))
    const user = userEvent.setup()
    renderSheet({ mode: 'edit', vehicle: { ...EXISTING, accessLevel: 'visitante' } })

    await user.click(screen.getByRole('button', { name: 'Residente' }))
    await user.click(submitButton('Guardar cambios'))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(VEHICLE_ESCALATION_FORBIDDEN_MESSAGE))
  })

  it('otro 403 muestra el mensaje del backend', async () => {
    vehicleApi.updateVehicle.mockRejectedValueOnce(new ApiError('El propietario no es de tu condominio', 403))
    const user = userEvent.setup()
    renderSheet({ mode: 'edit', vehicle: EXISTING })

    await user.click(submitButton('Guardar cambios'))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('El propietario no es de tu condominio'))
  })

  it('un error refresca la lista (la fila pudo quedar vieja)', async () => {
    vehicleApi.updateVehicle.mockRejectedValueOnce(new ApiError('boom', 500))
    const user = userEvent.setup()
    const { queryClient } = renderSheet({ mode: 'edit', vehicle: EXISTING })
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    await user.click(submitButton('Guardar cambios'))

    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['vehicles'] }))
  })
})

describe('VehicleFormSheet: quién es el propietario', () => {
  it('el residente registra a su nombre sin ver el selector', async () => {
    const user = userEvent.setup()
    renderSheet(CREATE, 'residente')

    expect(screen.queryByRole('combobox', { name: 'Propietario' })).not.toBeInTheDocument()
    expect(userApi.getUserOptions).not.toHaveBeenCalled()
    await user.type(plateInput(), 'ABCD12')
    await user.click(submitButton('Registrar vehículo'))

    await waitFor(() => expect(vehicleApi.createVehicle).toHaveBeenCalledTimes(1))
    expect(vehicleApi.createVehicle.mock.calls[0]?.[0]).toMatchObject({ plate: 'ABCD12', ownerId: OWNER_ID })
  })
})

describe('VehicleFormSheet: super-admin y condominio', () => {
  const ORG_A: CondominiumOption = { id: '77777777-7777-4777-8777-777777777777', name: 'Condominio A', slug: 'a' }
  const ORG_B: CondominiumOption = { id: '88888888-8888-4888-8888-888888888888', name: 'Condominio B', slug: 'b' }
  const OWNER_A: UserSummary = { id: '99999999-9999-4999-8999-999999999999', name: 'Ana A', family: { id: 'f-a', name: 'Familia A', organizationId: ORG_A.id } }
  const OWNER_B: UserSummary = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Beto B', family: { id: 'f-b', name: 'Familia B', organizationId: ORG_B.id } }

  beforeEach(() => {
    roleState.isSuperAdmin = true
    onboardingApi.listCondominiums.mockResolvedValue([ORG_A, ORG_B])
    userApi.getUserOptions.mockResolvedValue([OWNER_A, OWNER_B])
  })

  it('exige el condominio, ofrece solo dueños de ese condominio y lo envía', async () => {
    const user = userEvent.setup()
    renderSheet()

    await user.type(plateInput(), 'ABCD12')
    await user.click(submitButton('Registrar vehículo'))
    expect(await screen.findByText('Selecciona el condominio')).toBeInTheDocument()
    expect(vehicleApi.createVehicle).not.toHaveBeenCalled()
    // Sin condominio elegido no se ofrece ningún dueño de la plataforma.
    expect(screen.queryByRole('option', { name: /Ana A/ })).not.toBeInTheDocument()

    await screen.findByRole('option', { name: ORG_A.name })
    await user.selectOptions(screen.getByRole('combobox', { name: 'Condominio *' }), ORG_A.id)
    expect(await screen.findByRole('option', { name: 'Ana A · Familia A' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /Beto B/ })).not.toBeInTheDocument()

    await user.selectOptions(screen.getByRole('combobox', { name: 'Propietario' }), OWNER_A.id)
    await user.click(submitButton('Registrar vehículo'))

    await waitFor(() => expect(vehicleApi.createVehicle).toHaveBeenCalledTimes(1))
    expect(vehicleApi.createVehicle.mock.calls[0]?.[0]).toMatchObject({
      plate: 'ABCD12',
      ownerId: OWNER_A.id,
      organizationId: ORG_A.id,
    })
  })

  it('al editar no muestra el selector ni envía organizationId (PUT con él → 400)', async () => {
    const user = userEvent.setup()
    renderSheet({ mode: 'edit', vehicle: makeVehicle() })

    expect(screen.queryByRole('combobox', { name: /Condominio/ })).not.toBeInTheDocument()
    await user.click(submitButton('Guardar cambios'))

    await waitFor(() => expect(vehicleApi.updateVehicle).toHaveBeenCalledTimes(1))
    expect(vehicleApi.updateVehicle.mock.calls[0]?.[0]?.formData).not.toHaveProperty('organizationId')
  })

  it('un actor sin super-admin no ve el selector ni envía organizationId', async () => {
    roleState.isSuperAdmin = false
    const user = userEvent.setup()
    renderSheet()

    expect(screen.queryByRole('combobox', { name: /Condominio/ })).not.toBeInTheDocument()
    await user.type(plateInput(), 'ABCD12')
    await user.click(submitButton('Registrar vehículo'))

    await waitFor(() => expect(vehicleApi.createVehicle).toHaveBeenCalledTimes(1))
    expect(vehicleApi.createVehicle.mock.calls[0]?.[0]).not.toHaveProperty('organizationId')
    expect(onboardingApi.listCondominiums).not.toHaveBeenCalled()
  })
})

describe('VehicleFormSheet: celular', () => {
  it('es la misma hoja con sus botones fijos abajo', async () => {
    mediaState.isDesktop = false
    renderSheet()

    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: 'Registrar vehículo' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Cancelar' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Registrar vehículo' })).toBeInTheDocument()
  })
})

describe('VehicleFormSheet: aviso de residente sin propietario', () => {
  const WARNING = 'Sin propietario, el portón no abrirá solo: cada pasada pedirá aprobación.'

  it('Residente sin propietario avisa bajo el selector, sin bloquear el guardado', async () => {
    const user = userEvent.setup()
    renderSheet()
    await screen.findByRole('option', { name: 'Rosa Residente · Familia Rojas' })

    const warning = screen.getByText(WARNING)
    expect(screen.getByRole('combobox', { name: 'Propietario' })).toHaveAccessibleDescription(WARNING)
    expect(warning).toHaveClass('text-warning')

    await user.type(plateInput(), 'ABCD12')
    await user.click(submitButton('Registrar vehículo'))
    await waitFor(() => expect(vehicleApi.createVehicle).toHaveBeenCalledTimes(1))
  })

  it('el aviso desaparece al elegir un propietario y vuelve al quitarlo', async () => {
    const user = userEvent.setup()
    renderSheet()
    await screen.findByRole('option', { name: 'Rosa Residente · Familia Rojas' })

    await user.selectOptions(screen.getByRole('combobox', { name: 'Propietario' }), OWNER.id)
    expect(screen.queryByText(WARNING)).not.toBeInTheDocument()

    await user.selectOptions(screen.getByRole('combobox', { name: 'Propietario' }), '')
    expect(screen.getByText(WARNING)).toBeInTheDocument()
  })

  it.each(['Visitante', 'Servicio'])('con nivel %s no avisa', async (level) => {
    const user = userEvent.setup()
    renderSheet()
    await screen.findByRole('option', { name: 'Rosa Residente · Familia Rojas' })

    await user.click(screen.getByRole('button', { name: level }))

    expect(screen.queryByText(WARNING)).not.toBeInTheDocument()
  })

  it('sin elegir nivel (patente desde un enlace) no avisa', async () => {
    renderSheet({ mode: 'create', plate: 'KJTR42' })
    await screen.findByRole('option', { name: 'Rosa Residente · Familia Rojas' })

    expect(screen.queryByText(WARNING)).not.toBeInTheDocument()
  })

  it('quien no ve todo el condominio no tiene el campo ni el aviso', () => {
    renderSheet(CREATE, 'residente')

    expect(screen.queryByRole('combobox', { name: 'Propietario' })).not.toBeInTheDocument()
    expect(screen.queryByText(WARNING)).not.toBeInTheDocument()
  })
})

describe('VehicleFormSheet: Idempotency-Key al crear', () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
  const keyOfCall = (index: number): string | undefined => vehicleApi.createVehicle.mock.calls[index]?.[1]

  it('envía una clave UUID con la creación', async () => {
    const user = userEvent.setup()
    renderSheet()

    await user.type(plateInput(), 'ABCD12')
    await user.click(submitButton('Registrar vehículo'))

    await waitFor(() => expect(vehicleApi.createVehicle).toHaveBeenCalledTimes(1))
    expect(keyOfCall(0)).toMatch(UUID)
  })

  it('reintentar tras un error reenvía la MISMA clave, aunque cambie la patente', async () => {
    vehicleApi.createVehicle.mockRejectedValueOnce(new ApiError('Error al crear el vehículo', null))
    const user = userEvent.setup()
    renderSheet()
    await user.type(plateInput(), 'ABCD12')
    await user.click(submitButton('Registrar vehículo'))
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledTimes(1))

    await user.clear(plateInput())
    await user.type(plateInput(), 'WXYZ34')
    await user.click(submitButton('Registrar vehículo'))
    await waitFor(() => expect(vehicleApi.createVehicle).toHaveBeenCalledTimes(2))

    expect(keyOfCall(0)).toMatch(UUID)
    expect(keyOfCall(1)).toBe(keyOfCall(0))
  })

  it('cerrar y abrir otro formulario usa una clave nueva', async () => {
    vehicleApi.createVehicle.mockRejectedValueOnce(new ApiError('Error al crear el vehículo', null))
    const user = userEvent.setup()
    const onClose = vi.fn()
    const onSaved = vi.fn()
    const { rerender } = renderWithProviders(<VehicleFormSheet target={CREATE} onClose={onClose} onSaved={onSaved} />)
    await user.type(plateInput(), 'ABCD12')
    await user.click(submitButton('Registrar vehículo'))
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledTimes(1))

    const reopened: VehicleFormTarget = { mode: 'create' }
    rerender(<VehicleFormSheet target={reopened} onClose={onClose} onSaved={onSaved} />)
    await user.type(plateInput(), 'ABCD12')
    await user.click(submitButton('Registrar vehículo'))
    await waitFor(() => expect(vehicleApi.createVehicle).toHaveBeenCalledTimes(2))

    expect(keyOfCall(1)).toMatch(UUID)
    expect(keyOfCall(1)).not.toBe(keyOfCall(0))
  })

  it('cerrar (target null) y reabrir con la MISMA constante de creación usa una clave nueva', async () => {
    vehicleApi.createVehicle.mockRejectedValueOnce(new ApiError('Error al crear el vehículo', null))
    const user = userEvent.setup()
    const onClose = vi.fn()
    const onSaved = vi.fn()
    const { rerender } = renderWithProviders(<VehicleFormSheet target={CREATE} onClose={onClose} onSaved={onSaved} />)
    await user.type(plateInput(), 'ABCD12')
    await user.click(submitButton('Registrar vehículo'))
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledTimes(1))

    rerender(<VehicleFormSheet target={null} onClose={onClose} onSaved={onSaved} />)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    rerender(<VehicleFormSheet target={CREATE} onClose={onClose} onSaved={onSaved} />)
    await user.type(await screen.findByRole('textbox', { name: /patente/i }), 'ABCD12')
    await user.click(submitButton('Registrar vehículo'))
    await waitFor(() => expect(vehicleApi.createVehicle).toHaveBeenCalledTimes(2))

    expect(keyOfCall(1)).toMatch(UUID)
    expect(keyOfCall(1)).not.toBe(keyOfCall(0))
  })
})

describe('VehicleFormSheet: resultado incierto al crear', () => {
  async function failWith(error: Error) {
    vehicleApi.createVehicle.mockRejectedValueOnce(error)
    const user = userEvent.setup()
    const view = renderSheet()
    await user.type(plateInput(), 'ABCD12')
    await user.click(submitButton('Registrar vehículo'))
    return view
  }

  it.each([
    ['sin respuesta (red, timeout)', new ApiError('Error al crear el vehículo', null, null, null, true)],
    ['502', new ApiError('Error al crear el vehículo', 502)],
    ['504', new ApiError('Error al crear el vehículo', 504)],
  ])('%s: avisa que no pudimos confirmar si se guardó y refresca la lista', async (_label, error) => {
    vehicleApi.createVehicle.mockRejectedValueOnce(error)
    const user = userEvent.setup()
    const { onSaved, queryClient } = renderSheet()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await user.type(plateInput(), 'ABCD12')
    await user.click(submitButton('Registrar vehículo'))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(UNCERTAIN_SAVE_MESSAGE))
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['vehicles'] }))
    expect(onSaved).not.toHaveBeenCalled()
    expect(screen.queryByText(/Ya está registrada/)).not.toBeInTheDocument()
  })

  it('un error local sin estado (no viene de la red) muestra su mensaje, no "No pudimos confirmar"', async () => {
    await failWith(new ApiError('Respuesta con formato inesperado', null))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Respuesta con formato inesperado'))
    expect(toastMock.error).not.toHaveBeenCalledWith(UNCERTAIN_SAVE_MESSAGE)
  })

  it('un 422 (la clave ya se usó con otros datos) muestra el mensaje del servidor, mantiene la clave y refresca la lista', async () => {
    const message = 'Ya se guardó un registro con los datos del primer intento. Revisa tu lista y edítalo desde ahí.'
    vehicleApi.createVehicle.mockRejectedValueOnce(new ApiError(message, 422))
    const user = userEvent.setup()
    const { queryClient } = renderSheet()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await user.type(plateInput(), 'ABCD12')
    await user.click(submitButton('Registrar vehículo'))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(message))
    expect(toastMock.error).not.toHaveBeenCalledWith(UNCERTAIN_SAVE_MESSAGE)
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['vehicles'] }))

    vehicleApi.createVehicle.mockRejectedValueOnce(new ApiError(message, 422))
    await user.click(submitButton('Registrar vehículo'))
    await waitFor(() => expect(vehicleApi.createVehicle).toHaveBeenCalledTimes(2))
    expect(vehicleApi.createVehicle.mock.calls[1]?.[1]).toBe(vehicleApi.createVehicle.mock.calls[0]?.[1])
  })

  it('un 400 con mensaje del servidor se muestra tal cual', async () => {
    await failWith(new ApiError('Revisa los datos: tipo de vehículo o nivel de acceso no válido', 400))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Revisa los datos: tipo de vehículo o nivel de acceso no válido'))
    expect(toastMock.error).not.toHaveBeenCalledWith(UNCERTAIN_SAVE_MESSAGE)
  })

  it.each([IDEMPOTENCY_RECORD_DELETED_MESSAGE, IDEMPOTENCY_EXPIRED_MESSAGE])(
    'un 409 de idempotencia ("%s") muestra el mensaje del servidor, refresca la lista y no es patente duplicada',
    async (message) => {
      vehicleApi.createVehicle.mockRejectedValueOnce(new ApiError(message, 409))
      const user = userEvent.setup()
      const { queryClient } = renderSheet()
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
      await user.type(plateInput(), 'ABCD12')
      await user.click(submitButton('Registrar vehículo'))

      await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(message))
      await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['vehicles'] }))
      expect(screen.queryByText(/Ya está registrada/)).not.toBeInTheDocument()
      expect(toastMock.error).not.toHaveBeenCalledWith(UNCERTAIN_SAVE_MESSAGE)
    },
  )

  it('un 409 sigue siendo patente duplicada, no resultado incierto', async () => {
    await failWith(new ApiError('dup', 409))

    expect(await screen.findByText(/Ya está registrada/)).toBeInTheDocument()
    expect(toastMock.error).not.toHaveBeenCalled()
  })
})
