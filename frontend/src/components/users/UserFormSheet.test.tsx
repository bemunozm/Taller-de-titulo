import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { renderWithProviders } from '@/test/renderWithProviders'
import { CAMILA, FAMILY_ID, makePage, makeUser, ROLE_ADMIN_ID, ROLE_CONCIERGE_ID, ROLE_RESIDENT_ID, ROLES, SELF, SELF_ID } from '@/test/userFixtures'
import type { CondominiumOption, CreateUserByAdminPayload, UserUpdateData } from '@/types/index'
import type { CreateUserResult, FamilyOption, ListUsersParams, ResendActivationResult, UserListItem, UserPage } from '@/types/userAdmin'
import { UserFormSheet, type UserFormTarget } from './UserFormSheet'

const userApi = vi.hoisted(() => ({
  createUser: vi.fn<(payload: CreateUserByAdminPayload) => Promise<CreateUserResult>>(),
  updateUser: vi.fn<(variables: { id: string; formData: UserUpdateData }) => Promise<{ affected: number }>>(),
  getFamilyOptions: vi.fn<() => Promise<FamilyOption[]>>(),
  getUsers: vi.fn<(params?: ListUsersParams) => Promise<UserPage>>(),
  resendActivation: vi.fn<(id: string) => Promise<ResendActivationResult>>(),
}))
vi.mock('@/api/UserAPI', () => userApi)

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn() } }))

const roleApi = vi.hoisted(() => ({ listRoles: vi.fn() }))
vi.mock('@/api/RoleAPI', () => roleApi)

const onboardingApi = vi.hoisted(() => ({ listCondominiums: vi.fn<() => Promise<CondominiumOption[]>>() }))
vi.mock('@/api/OnboardingAPI', () => onboardingApi)

const session = vi.hoisted(() => ({ isSuperAdmin: false, permissions: [] as string[], userId: '' }))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (permission: string) => session.permissions.includes(permission),
    isSuperAdmin: session.isSuperAdmin,
    userPermissions: session.permissions,
    user: { id: session.userId },
  }),
}))

vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => true }))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const ORG_ID = '99999999-9999-4999-8999-999999999999'
const FAMILIES: FamilyOption[] = [
  { id: FAMILY_ID, organizationId: ORG_ID, name: 'Familia Rojas Pérez', active: true, unit: { id: 'u-1', identifier: 'Casa 14' } },
  { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', organizationId: ORG_ID, name: 'Familia Castro', active: true, unit: { id: 'u-2', identifier: 'A-304' } },
  { id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', organizationId: 'otro-condominio', name: 'Familia Ajena', active: true, unit: null },
]

const ADMIN_PERMISSIONS = ['users.read', 'users.update', 'users.create', 'roles.read', 'visits.read']

function renderSheet(target: UserFormTarget) {
  const onClose = vi.fn()
  const onSaved = vi.fn()
  const onViewExisting = vi.fn()
  const { queryClient } = renderWithProviders(<UserFormSheet target={target} onClose={onClose} onSaved={onSaved} onViewExisting={onViewExisting} />)
  return { onClose, onSaved, onViewExisting, queryClient }
}

const CREATE: UserFormTarget = { mode: 'create' }
const editing = (user: UserListItem): UserFormTarget => ({ mode: 'edit', user })

async function fillCreateForm() {
  await userEvent.type(screen.getByLabelText('Nombre completo'), 'Nicolás Castro')
  await userEvent.type(screen.getByLabelText('RUT'), '123456785')
  await userEvent.type(screen.getByLabelText('Correo'), 'nicolas.castro@correo.cl')
  await userEvent.click(await screen.findByRole('button', { name: 'Residente' }))
}

/** Residente sin familia: el formulario pregunta antes de crear y aquí se confirma "Crear sin hogar". */
async function submitCreateWithoutHousehold() {
  await userEvent.click(screen.getByRole('button', { name: 'Crear y enviar el correo' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Crear sin hogar' }))
}

beforeEach(() => {
  vi.clearAllMocks()
  session.isSuperAdmin = false
  session.permissions = ADMIN_PERMISSIONS
  session.userId = SELF_ID
  roleApi.listRoles.mockResolvedValue(ROLES)
  userApi.getFamilyOptions.mockResolvedValue(FAMILIES)
  userApi.getUsers.mockResolvedValue(makePage([]))
  userApi.createUser.mockResolvedValue({ user: makeUser({ id: 'nuevo' }), activationEmailSent: true })
  userApi.updateUser.mockResolvedValue({ affected: 1 })
  onboardingApi.listCondominiums.mockResolvedValue([{ id: ORG_ID, name: 'Condominio Los Aromos', slug: 'aromos' }])
})

describe('UserFormSheet: crear', () => {
  it('abre con el título del diseño, el aviso de que no hay contraseña y solo los roles que el actor puede asignar', async () => {
    renderSheet(CREATE)

    expect(screen.getByRole('heading', { name: 'Nuevo usuario' })).toBeInTheDocument()
    expect(screen.getByText('La cuenta se crea sin contraseña. La persona la elige desde el correo que le enviamos.')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Residente' })).toHaveAttribute('aria-pressed', 'false')
    // Administrador y Conserje tienen permisos que este actor no tiene.
    expect(screen.queryByRole('button', { name: 'Administrador' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Conserje' })).not.toBeInTheDocument()
    expect(screen.getByText('Solo aparecen los roles que tú puedes asignar.')).toBeInTheDocument()
  })

  it('enviar vacío muestra los errores en español, cada uno ligado a su campo', async () => {
    renderSheet(CREATE)

    await userEvent.click(screen.getByRole('button', { name: 'Crear y enviar el correo' }))

    expect(await screen.findByText('Escribe el nombre completo.')).toBeInTheDocument()
    expect(screen.getByText('Escribe el RUT.')).toBeInTheDocument()
    expect(screen.getByText('Escribe el correo.')).toBeInTheDocument()
    expect(screen.getByText('Elige al menos un rol.')).toBeInTheDocument()
    const name = screen.getByLabelText('Nombre completo')
    expect(name).toHaveAttribute('aria-invalid', 'true')
    expect(name.getAttribute('aria-describedby')).toBe(screen.getByText('Escribe el nombre completo.').id)
    expect(userApi.createUser).not.toHaveBeenCalled()
  })

  it('valida RUT, teléfono y edad con mensajes en español', async () => {
    renderSheet(CREATE)
    await fillCreateForm()
    await userEvent.clear(screen.getByLabelText('RUT'))
    await userEvent.type(screen.getByLabelText('RUT'), '123456789')
    await userEvent.type(screen.getByLabelText('Teléfono'), '123')
    await userEvent.type(screen.getByLabelText('Edad'), '15')
    await userEvent.click(screen.getByRole('button', { name: 'Crear y enviar el correo' }))

    expect(await screen.findByText('Ese RUT no es válido. Ejemplo: 12.345.678-5.')).toBeInTheDocument()
    expect(screen.getByText('Escribe un teléfono válido, por ejemplo +56 9 1234 5678 o 22 345 6789.')).toBeInTheDocument()
    expect(screen.getByText('La edad mínima es 16 años.')).toBeInTheDocument()
    expect(userApi.createUser).not.toHaveBeenCalled()
  })

  it('envía solo lo que tiene valor y avisa con la cuenta abierta', async () => {
    const { onSaved } = renderSheet(CREATE)
    await fillCreateForm()
    await userEvent.type(screen.getByLabelText('Teléfono'), '9 8123 4567')
    await userEvent.type(screen.getByLabelText('Edad'), '30')
    await userEvent.selectOptions(screen.getByLabelText('Familia'), FAMILY_ID)

    await userEvent.click(screen.getByRole('button', { name: 'Crear y enviar el correo' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('nuevo', 'create'))
    expect(userApi.createUser).toHaveBeenCalledWith({
      name: 'Nicolás Castro',
      email: 'nicolas.castro@correo.cl',
      rut: '12.345.678-5',
      roleIds: [ROLE_RESIDENT_ID],
      phone: '+56981234567',
      age: 30,
      familyId: FAMILY_ID,
    })
    expect(toastMock.success).toHaveBeenCalledWith('Cuenta creada. Le enviamos el correo para que cree su contraseña.')
  })

  it('si el correo de activación no salió: avisa, deja reenviarlo y recién entonces abre la cuenta', async () => {
    userApi.createUser.mockResolvedValue({ user: makeUser({ id: 'nuevo', status: 'pending' }), activationEmailSent: false })
    userApi.resendActivation.mockResolvedValue({ activationEmailSent: true, activationEmailSentAt: '2026-12-07T12:00:00.000Z' })
    const { onSaved } = renderSheet(CREATE)
    await fillCreateForm()

    await submitCreateWithoutHousehold()

    expect(await screen.findByText('La cuenta se creó, pero no pudimos enviar el correo')).toBeInTheDocument()
    expect(onSaved).not.toHaveBeenCalled()
    expect(toastMock.success).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: 'Reenviar el correo' }))
    expect(userApi.resendActivation).toHaveBeenCalledWith('nuevo')
    expect(await screen.findByText('Correo enviado')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Ver la cuenta' }))
    expect(onSaved).toHaveBeenCalledWith('nuevo', 'create')
  })

  it('si el reenvío falla desde el aviso, lo dice ahí mismo', async () => {
    userApi.createUser.mockResolvedValue({ user: makeUser({ id: 'nuevo' }), activationEmailSent: false })
    userApi.resendActivation.mockRejectedValue(new ApiError('No pudimos enviar el correo. Inténtalo de nuevo en unos minutos.', 503))
    renderSheet(CREATE)
    await fillCreateForm()
    await submitCreateWithoutHousehold()

    await userEvent.click(await screen.findByRole('button', { name: 'Reenviar el correo' }))

    expect(await screen.findByText('No pudimos enviar el correo. Inténtalo de nuevo en unos minutos.')).toBeInTheDocument()
  })

  it('correo repetido (409): el error queda en su campo, con el enlace a la cuenta que lo tiene', async () => {
    userApi.createUser.mockRejectedValue(new ApiError('El correo ya está en uso', 409, 'email'))
    userApi.getUsers.mockResolvedValue(makePage([makeUser({ id: 'existente', email: 'nicolas.castro@correo.cl' })]))
    const { onViewExisting } = renderSheet(CREATE)
    await fillCreateForm()

    await submitCreateWithoutHousehold()

    const message = await screen.findByText('Ya existe una cuenta con ese correo.')
    expect(screen.getByLabelText('Correo')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('Correo').getAttribute('aria-describedby')).toBe(message.id)
    await userEvent.click(await screen.findByRole('button', { name: 'Ver esa cuenta' }))
    expect(onViewExisting).toHaveBeenCalledWith('existente')
    expect(toastMock.error).not.toHaveBeenCalled()
  })

  it('RUT y teléfono repetidos: cada error en su campo', async () => {
    userApi.createUser.mockRejectedValue(new ApiError('El RUT ya está registrado', 409, 'rut'))
    renderSheet(CREATE)
    await fillCreateForm()
    await submitCreateWithoutHousehold()

    expect(await screen.findByText('Ya existe una cuenta con ese RUT.')).toBeInTheDocument()
    expect(screen.getByLabelText('RUT')).toHaveAttribute('aria-invalid', 'true')
  })

  it('otro error del servidor: aviso con su mensaje y el formulario sigue abierto', async () => {
    userApi.createUser.mockRejectedValue(new ApiError('No puedes crear este usuario con esos roles o en ese condominio', 403))
    const { onSaved } = renderSheet(CREATE)
    await fillCreateForm()

    await submitCreateWithoutHousehold()

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('No puedes crear este usuario con esos roles o en ese condominio'))
    expect(onSaved).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: 'Nuevo usuario' })).toBeInTheDocument()
  })

  it('super administrador: elige condominio (obligatorio), ve todos los roles y las familias de ese condominio', async () => {
    session.isSuperAdmin = true
    userApi.createUser.mockResolvedValue({ user: makeUser({ id: 'nuevo' }), activationEmailSent: true })
    renderSheet(CREATE)

    expect(await screen.findByRole('button', { name: 'Administrador' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Conserje' })).toBeInTheDocument()
    expect(screen.getByLabelText('Condominio')).toBeInTheDocument()
    expect(screen.getByText('Elige primero un condominio')).toBeInTheDocument()

    await userEvent.type(screen.getByLabelText('Nombre completo'), 'Nicolás Castro')
    await userEvent.type(screen.getByLabelText('RUT'), '123456785')
    await userEvent.type(screen.getByLabelText('Correo'), 'nicolas.castro@correo.cl')
    await userEvent.click(screen.getByRole('button', { name: 'Residente' }))
    await userEvent.click(screen.getByRole('button', { name: 'Crear y enviar el correo' }))
    expect(await screen.findByText('Elige el condominio de la cuenta.')).toBeInTheDocument()
    expect(userApi.createUser).not.toHaveBeenCalled()

    await userEvent.selectOptions(await screen.findByLabelText('Condominio'), 'Condominio Los Aromos')
    expect(screen.queryByRole('option', { name: /Familia Ajena/ })).not.toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Familia Castro · A-304' })).toBeInTheDocument()
    await submitCreateWithoutHousehold()

    await waitFor(() => expect(userApi.createUser).toHaveBeenCalledWith(expect.objectContaining({ organizationId: ORG_ID })))
  })

  it('un actor que no es super administrador nunca envía el condominio', async () => {
    renderSheet(CREATE)
    await fillCreateForm()
    await submitCreateWithoutHousehold()

    await waitFor(() => expect(userApi.createUser).toHaveBeenCalled())
    expect(userApi.createUser.mock.calls[0][0]).not.toHaveProperty('organizationId')
    expect(screen.queryByLabelText('Condominio')).not.toBeInTheDocument()
  })
})

describe('UserFormSheet: editar', () => {
  it('abre con los datos de la cuenta, el correo bloqueado y el título de edición', async () => {
    renderSheet(editing(CAMILA))

    expect(screen.getByRole('heading', { name: 'Editar usuario' })).toBeInTheDocument()
    expect(screen.getByLabelText('Nombre completo')).toHaveValue('Camila Rojas')
    expect(screen.getByLabelText('RUT')).toHaveValue('15.234.567-4')
    expect(screen.getByLabelText('Teléfono')).toHaveValue('+56 9 8123 4567')
    expect(screen.getByLabelText('Edad')).toHaveValue('38')
    expect(screen.getByLabelText('Correo')).toHaveAttribute('readonly')
    expect(screen.getByText('Solo el super administrador puede cambiar el correo de otra persona.')).toBeInTheDocument()
    expect(screen.queryByText('La cuenta se crea sin contraseña. La persona la elige desde el correo que le enviamos.')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByLabelText('Familia')).toHaveValue(FAMILY_ID))
    expect(await screen.findByRole('button', { name: 'Residente' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('el super administrador sí puede cambiar el correo', () => {
    session.isSuperAdmin = true
    renderSheet(editing(CAMILA))

    expect(screen.getByLabelText('Correo')).not.toHaveAttribute('readonly')
  })

  it('en la propia cuenta el correo queda bloqueado, también para el super administrador, y remite a Mi perfil', () => {
    session.isSuperAdmin = true
    renderSheet(editing(makeUser({ id: SELF_ID })))

    expect(screen.getByLabelText('Correo')).toHaveAttribute('readonly')
    expect(screen.getByText('Tu propio correo se cambia desde Mi perfil.')).toBeInTheDocument()
    expect(screen.queryByText('Solo el super administrador puede cambiar el correo de otra persona.')).not.toBeInTheDocument()
  })

  it('el super administrador no envía el correo de su propia cuenta al guardar otros cambios', async () => {
    session.isSuperAdmin = true
    const own = makeUser({ id: SELF_ID, name: 'Sofía Admin' })
    const { onSaved } = renderSheet(editing(own))
    await waitFor(() => expect(screen.getByLabelText('Familia')).toBeInTheDocument())

    await userEvent.clear(screen.getByLabelText('Nombre completo'))
    await userEvent.type(screen.getByLabelText('Nombre completo'), 'Sofía Administradora')
    await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(SELF_ID, 'edit'))
    expect(userApi.updateUser.mock.calls[0]?.[0].formData).toEqual({ name: 'Sofía Administradora' })
  })

  it('vaciar familia, teléfono y edad envía null (y solo eso)', async () => {
    const { onSaved } = renderSheet(editing(CAMILA))
    await waitFor(() => expect(screen.getByLabelText('Familia')).toHaveValue(FAMILY_ID))

    await userEvent.selectOptions(screen.getByLabelText('Familia'), '')
    await userEvent.clear(screen.getByLabelText('Teléfono'))
    await userEvent.clear(screen.getByLabelText('Edad'))
    await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(CAMILA.id, 'edit'))
    expect(userApi.updateUser).toHaveBeenCalledWith({ id: CAMILA.id, formData: { familyId: null, phone: null, age: null } })
    expect(toastMock.success).toHaveBeenCalledWith('Cambios guardados')
  })

  it('sin cambios no pide nada al servidor', async () => {
    const { onSaved } = renderSheet(editing(CAMILA))
    await waitFor(() => expect(screen.getByLabelText('Familia')).toHaveValue(FAMILY_ID))

    await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(CAMILA.id, 'edit'))
    expect(userApi.updateUser).not.toHaveBeenCalled()
  })

  it('cambiar de rol envía los roles; cambiar el nombre, solo el nombre', async () => {
    const two = makeUser({ roles: [{ id: ROLE_RESIDENT_ID, name: 'Residente' }] })
    session.isSuperAdmin = true
    renderSheet(editing(two))
    await userEvent.click(await screen.findByRole('button', { name: 'Administrador' }))
    await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }))

    await waitFor(() => expect(userApi.updateUser).toHaveBeenCalled())
    expect(userApi.updateUser.mock.calls[0][0].formData).toEqual({ roleIds: [ROLE_RESIDENT_ID, ROLE_ADMIN_ID] })
  })

  it('tus propios roles no se tocan: se ven fijos con el motivo y nunca viajan', async () => {
    session.permissions = ['users.read', 'users.update', 'users.create', 'condominium.view-all', 'visits.read', 'roles.read']
    renderSheet(editing(SELF))

    expect(screen.getByText('No puedes cambiar tus propios roles. Pídeselo a otro administrador.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Administrador' })).toBeDisabled()
    await userEvent.clear(screen.getByLabelText('Nombre completo'))
    await userEvent.type(screen.getByLabelText('Nombre completo'), 'Benjamín M.')
    await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }))

    await waitFor(() => expect(userApi.updateUser).toHaveBeenCalled())
    expect(userApi.updateUser.mock.calls[0][0].formData).toEqual({ name: 'Benjamín M.' })
  })

  it('teléfono repetido al editar: el error queda en el campo', async () => {
    userApi.updateUser.mockRejectedValue(new ApiError('El teléfono ya existe', 409, 'phone'))
    renderSheet(editing(CAMILA))
    await userEvent.clear(screen.getByLabelText('Teléfono'))
    await userEvent.type(screen.getByLabelText('Teléfono'), '9 1111 2222')

    await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }))

    expect(await screen.findByText('Ya existe una cuenta con ese teléfono.')).toBeInTheDocument()
    expect(screen.getByLabelText('Teléfono')).toHaveAttribute('aria-invalid', 'true')
  })

  it.each([
    ['un móvil escrito con espacios', '9 8123 4567', '+56981234567'],
    ['un fijo chileno sin prefijo', '22 345 6789', '+56223456789'],
  ])('teléfono repetido (%s): busca la cuenta con el teléfono normalizado y "Ver esa cuenta" funciona', async (_label, typed, normalized) => {
    // Como el servidor: solo encuentra la cuenta si se le busca con el teléfono tal como está guardado.
    const existing = makeUser({ id: 'existente', phone: normalized })
    userApi.getUsers.mockImplementation(async (params) => makePage(params?.search === normalized ? [existing] : []))
    userApi.createUser.mockRejectedValue(new ApiError('El teléfono ya existe', 409, 'phone'))
    const { onViewExisting } = renderSheet(CREATE)
    await fillCreateForm()
    await userEvent.type(screen.getByLabelText('Teléfono'), typed)

    await submitCreateWithoutHousehold()

    expect(await screen.findByText('Ya existe una cuenta con ese teléfono.')).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('button', { name: 'Ver esa cuenta' }))
    expect(onViewExisting).toHaveBeenCalledWith('existente')
    expect(userApi.getUsers).toHaveBeenCalledWith({ search: normalized, status: 'all', limit: 10 })
  })

  it('un fijo chileno sin prefijo se guarda normalizado al crear', async () => {
    renderSheet(CREATE)
    await fillCreateForm()
    await userEvent.type(screen.getByLabelText('Teléfono'), '22 345 6789')

    await submitCreateWithoutHousehold()

    await waitFor(() => expect(userApi.createUser).toHaveBeenCalled())
    expect(userApi.createUser.mock.calls[0][0].phone).toBe('+56223456789')
  })

  it('"Cancelar" cierra la hoja', async () => {
    const { onClose } = renderSheet(editing(CAMILA))

    await userEvent.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(onClose).toHaveBeenCalled()
  })
})

describe('UserFormSheet: cambios sin guardar', () => {
  it('sin cambios, Cancelar cierra sin preguntar', async () => {
    const { onClose } = renderSheet(CREATE)

    await userEvent.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  it('con cambios, Cancelar y Escape preguntan; "Seguir editando" conserva lo escrito', async () => {
    const { onClose } = renderSheet(CREATE)
    await userEvent.type(screen.getByLabelText('Nombre completo'), 'Nicolás Castro')

    await userEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(screen.getByRole('alertdialog', { name: '¿Salir sin guardar?' })).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()

    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Seguir editando' }))
    expect(screen.getByLabelText('Nombre completo')).toHaveValue('Nicolás Castro')

    await userEvent.keyboard('{Escape}')
    expect(await screen.findByRole('alertdialog', { name: '¿Salir sin guardar?' })).toBeInTheDocument()
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Salir sin guardar' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('al editar, cambiar un rol cuenta como cambio sin guardar', async () => {
    const { onClose } = renderSheet(editing(CAMILA))
    await userEvent.click(await screen.findByRole('button', { name: 'Residente' }))

    await userEvent.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(screen.getByRole('alertdialog', { name: '¿Salir sin guardar?' })).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('UserFormSheet: caché', () => {
  it('cambiar la familia de alguien deja al día unidades, familias, usuarios y la portada de Configuración', async () => {
    const { queryClient, onSaved } = renderSheet(editing(CAMILA))
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await screen.findByRole('option', { name: /Familia Castro/ })
    await userEvent.selectOptions(screen.getByLabelText('Familia'), 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee')

    await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    const keys = invalidate.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey))
    for (const key of [['units'], ['families'], ['users'], ['settings-summary', 'units'], ['settings-summary', 'families'], ['settings-summary', 'users']]) {
      expect(keys).toContain(JSON.stringify(key))
    }
  })
})

describe('UserFormSheet: titular del hogar', () => {
  const HEAD_LABEL = 'Es el titular de este hogar'

  it('la casilla no aparece sin familia elegida y sí aparece al elegirla, con su ayuda', async () => {
    renderSheet(CREATE)
    await screen.findByRole('option', { name: /Familia Rojas Pérez/ })

    expect(screen.queryByRole('checkbox', { name: HEAD_LABEL })).not.toBeInTheDocument()

    await userEvent.selectOptions(screen.getByLabelText('Familia'), FAMILY_ID)

    const checkbox = screen.getByRole('checkbox', { name: new RegExp(HEAD_LABEL) })
    expect(checkbox).not.toBeChecked()
    expect(checkbox).toHaveAccessibleDescription('Podrá invitar a los demás miembros de su hogar.')

    await userEvent.selectOptions(screen.getByLabelText('Familia'), '')
    expect(screen.queryByRole('checkbox', { name: new RegExp(HEAD_LABEL) })).not.toBeInTheDocument()
  })

  it('al crear con la casilla marcada envía isHouseholdHead junto con la familia', async () => {
    renderSheet(CREATE)
    await fillCreateForm()
    await screen.findByRole('option', { name: /Familia Rojas Pérez/ })
    await userEvent.selectOptions(screen.getByLabelText('Familia'), FAMILY_ID)
    await userEvent.click(screen.getByRole('checkbox', { name: new RegExp(HEAD_LABEL) }))

    await userEvent.click(screen.getByRole('button', { name: 'Crear y enviar el correo' }))

    await waitFor(() => expect(userApi.createUser).toHaveBeenCalledTimes(1))
    expect(userApi.createUser.mock.calls[0]?.[0]).toMatchObject({ familyId: FAMILY_ID, isHouseholdHead: true })
  })

  it('con familia pero sin marcar no envía el campo; marcarla y quitar la familia tampoco', async () => {
    renderSheet(CREATE)
    await fillCreateForm()
    await screen.findByRole('option', { name: /Familia Rojas Pérez/ })
    await userEvent.selectOptions(screen.getByLabelText('Familia'), FAMILY_ID)
    await userEvent.click(screen.getByRole('checkbox', { name: new RegExp(HEAD_LABEL) }))
    await userEvent.selectOptions(screen.getByLabelText('Familia'), '')

    await submitCreateWithoutHousehold()

    await waitFor(() => expect(userApi.createUser).toHaveBeenCalledTimes(1))
    expect(userApi.createUser.mock.calls[0]?.[0]).not.toHaveProperty('isHouseholdHead')
    expect(userApi.createUser.mock.calls[0]?.[0]).not.toHaveProperty('familyId')
  })

  it('al editar no aparece (el titular se cambia desde la familia)', async () => {
    renderSheet(editing(CAMILA))
    await screen.findByRole('option', { name: /Familia Rojas Pérez/ })

    expect(screen.queryByRole('checkbox', { name: new RegExp(HEAD_LABEL) })).not.toBeInTheDocument()
  })
})

describe('UserFormSheet: residente sin hogar', () => {
  const NO_HOUSEHOLD_HINT = 'Sin un hogar asignado, esta persona no verá su casa, sus vehículos ni las invitaciones del asistente.'
  const CREATE_BUTTON = { name: 'Crear y enviar el correo' }

  async function fillAccount() {
    await userEvent.type(screen.getByLabelText('Nombre completo'), 'Nicolás Castro')
    await userEvent.type(screen.getByLabelText('RUT'), '123456785')
    await userEvent.type(screen.getByLabelText('Correo'), 'nicolas.castro@correo.cl')
  }

  it('un rol de residente sin familia muestra "Recomendado" y la ayuda bajo el campo; con familia vuelve la ayuda normal', async () => {
    renderSheet(CREATE)
    await screen.findByRole('option', { name: /Familia Rojas Pérez/ })
    expect(screen.queryByText(NO_HOUSEHOLD_HINT)).not.toBeInTheDocument()
    expect(screen.getByText('Opcional. Define en qué casa vive.')).toBeInTheDocument()

    await userEvent.click(await screen.findByRole('button', { name: 'Residente' }))

    expect(screen.getByText(NO_HOUSEHOLD_HINT)).toBeInTheDocument()
    expect(screen.getByText('Recomendado')).toBeInTheDocument()
    expect(screen.getByLabelText('Familia')).toHaveAccessibleDescription(NO_HOUSEHOLD_HINT)

    await userEvent.selectOptions(screen.getByLabelText('Familia'), FAMILY_ID)
    expect(screen.queryByText(NO_HOUSEHOLD_HINT)).not.toBeInTheDocument()
    expect(screen.queryByText('Recomendado')).not.toBeInTheDocument()
  })

  it('al guardar sin familia pregunta en el lugar y no envía todavía', async () => {
    renderSheet(CREATE)
    await fillAccount()
    await userEvent.click(await screen.findByRole('button', { name: 'Residente' }))

    await userEvent.click(screen.getByRole('button', CREATE_BUTTON))

    const prompt = await screen.findByRole('group', { name: '¿Crear la cuenta sin hogar?' })
    expect(prompt).toHaveFocus()
    expect(within(prompt).getByRole('button', { name: 'Elegir hogar' })).toBeInTheDocument()
    expect(userApi.createUser).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: '¿Crear la cuenta sin hogar?' })).not.toBeInTheDocument()
  })

  it('"Elegir hogar" cierra la pregunta y enfoca el campo de familia', async () => {
    renderSheet(CREATE)
    await fillAccount()
    await userEvent.click(await screen.findByRole('button', { name: 'Residente' }))
    await userEvent.click(screen.getByRole('button', CREATE_BUTTON))

    await userEvent.click(await screen.findByRole('button', { name: 'Elegir hogar' }))

    expect(screen.queryByRole('group', { name: '¿Crear la cuenta sin hogar?' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Familia')).toHaveFocus()
    expect(userApi.createUser).not.toHaveBeenCalled()
  })

  it('"Crear sin hogar" envía la cuenta sin familiaId', async () => {
    const { onSaved } = renderSheet(CREATE)
    await fillAccount()
    await userEvent.click(await screen.findByRole('button', { name: 'Residente' }))
    await userEvent.click(screen.getByRole('button', CREATE_BUTTON))

    await userEvent.click(await screen.findByRole('button', { name: 'Crear sin hogar' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('nuevo', 'create'))
    expect(userApi.createUser).toHaveBeenCalledTimes(1)
    expect(userApi.createUser.mock.calls[0]?.[0]).toMatchObject({ roleIds: [ROLE_RESIDENT_ID] })
    expect(userApi.createUser.mock.calls[0]?.[0]).not.toHaveProperty('familyId')
  })

  it('si elige una familia después de la pregunta, la pregunta desaparece y se envía directo', async () => {
    renderSheet(CREATE)
    await fillAccount()
    await userEvent.click(await screen.findByRole('button', { name: 'Residente' }))
    await userEvent.click(screen.getByRole('button', CREATE_BUTTON))
    await screen.findByRole('group', { name: '¿Crear la cuenta sin hogar?' })

    await userEvent.selectOptions(screen.getByLabelText('Familia'), FAMILY_ID)
    expect(screen.queryByRole('group', { name: '¿Crear la cuenta sin hogar?' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', CREATE_BUTTON))

    await waitFor(() => expect(userApi.createUser).toHaveBeenCalledTimes(1))
    expect(userApi.createUser.mock.calls[0]?.[0]).toMatchObject({ familyId: FAMILY_ID })
  })

  it('un residente con familia se envía directo, sin pregunta', async () => {
    renderSheet(CREATE)
    await fillAccount()
    await userEvent.click(await screen.findByRole('button', { name: 'Residente' }))
    await userEvent.selectOptions(screen.getByLabelText('Familia'), FAMILY_ID)

    await userEvent.click(screen.getByRole('button', CREATE_BUTTON))

    await waitFor(() => expect(userApi.createUser).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('group', { name: '¿Crear la cuenta sin hogar?' })).not.toBeInTheDocument()
  })

  it('un rol de personal sin familia se envía directo, sin ayuda ni pregunta', async () => {
    session.permissions = [...ADMIN_PERMISSIONS, 'condominium.view-all']
    renderSheet(CREATE)
    await fillAccount()
    await userEvent.click(await screen.findByRole('button', { name: 'Conserje' }))
    expect(screen.queryByText(NO_HOUSEHOLD_HINT)).not.toBeInTheDocument()
    expect(screen.queryByText('Recomendado')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', CREATE_BUTTON))

    await waitFor(() => expect(userApi.createUser).toHaveBeenCalledTimes(1))
    expect(userApi.createUser.mock.calls[0]?.[0]).toMatchObject({ roleIds: [ROLE_CONCIERGE_ID] })
    expect(screen.queryByRole('group', { name: '¿Crear la cuenta sin hogar?' })).not.toBeInTheDocument()
  })

  it('con un rol de residente y otro de personal a la vez se trata como personal', async () => {
    session.permissions = [...ADMIN_PERMISSIONS, 'condominium.view-all']
    renderSheet(CREATE)
    await fillAccount()
    await userEvent.click(await screen.findByRole('button', { name: 'Residente' }))
    await userEvent.click(screen.getByRole('button', { name: 'Conserje' }))

    expect(screen.queryByText(NO_HOUSEHOLD_HINT)).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', CREATE_BUTTON))
    await waitFor(() => expect(userApi.createUser).toHaveBeenCalledTimes(1))
  })

  it('al editar, un residente sin familia ve la ayuda pero guardar no pregunta nada', async () => {
    renderSheet(editing(makeUser({ family: null })))
    expect(await screen.findByText(NO_HOUSEHOLD_HINT)).toBeInTheDocument()

    await userEvent.clear(screen.getByLabelText('Edad'))
    await userEvent.type(screen.getByLabelText('Edad'), '40')
    await userEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }))

    await waitFor(() => expect(userApi.updateUser).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('group', { name: '¿Crear la cuenta sin hogar?' })).not.toBeInTheDocument()
  })
})
