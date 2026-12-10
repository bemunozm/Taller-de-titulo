import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import type { UpdateFamilyPayload } from '@/types/index'
import {
  addMemberToFamily,
  addMembersToFamily,
  cancelHouseholdInvitation,
  getAvailableUsers,
  getMyFamily,
  inviteFamilyMember,
  listFamilies,
  removeMemberFromFamily,
  resendFamilyMemberActivation,
  restoreFamily,
  setFamilyHead,
  toUpdateFamilyBody,
  updateFamily,
} from './FamilyAPI'

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

beforeEach(() => {
  vi.clearAllMocks()
})

const ID = '11111111-1111-4111-8111-111111111111'

describe('PATCH /families/:id (UpdateFamilyDto)', () => {
  it('solo envía los campos permitidos aunque el llamador pase de más', async () => {
    apiMock.patch.mockResolvedValueOnce({ data: {} })
    // Simula un objeto con extras en tiempo de ejecución (p.ej. la familia entera).
    const withExtras = {
      name: 'Familia Rojas',
      active: true,
      digitalConciergeEnabled: true,
      organizationId: '22222222-2222-4222-8222-222222222222',
      members: [],
      unit: null,
    } as UpdateFamilyPayload

    await updateFamily({ id: ID, formData: withExtras })

    expect(apiMock.patch).toHaveBeenCalledWith(`/families/${ID}`, {
      name: 'Familia Rojas',
      active: true,
      digitalConciergeEnabled: true,
    })
  })

  it('omite los campos ausentes y conserva false', () => {
    expect(toUpdateFamilyBody({ active: false, digitalConciergeEnabled: false, unitId: undefined })).toEqual({
      active: false,
      digitalConciergeEnabled: false,
    })
  })

  it('unitId null viaja como null (quita la unidad) y description null borra la descripción', async () => {
    apiMock.patch.mockResolvedValueOnce({ data: {} })

    await updateFamily({ id: ID, formData: { unitId: null, description: null } })

    const body = apiMock.patch.mock.calls[0]?.[1] as Record<string, unknown>
    expect(body).toEqual({ unitId: null, description: null })
    expect('unitId' in body).toBe(true)
  })

  it('un 409 llega como ApiError con su código y el mensaje del servidor', async () => {
    apiMock.patch.mockRejectedValueOnce(
      Object.assign(new Error('x'), {
        isAxiosError: true,
        response: { status: 409, data: { message: 'La familia no tiene unidad asignada: el conserje digital atiende por unidad.' } },
      }),
    )

    const error = await updateFamily({ id: ID, formData: { digitalConciergeEnabled: true } }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(409)
    expect((error as ApiError).message).toMatch(/atiende por unidad/)
  })
})

describe('listado y miembros', () => {
  it('GET /families manda búsqueda, estado y página como query', async () => {
    apiMock.get.mockResolvedValueOnce({ data: { items: [], total: 0, counts: {}, page: 2, limit: 25 } })

    await listFamilies({ status: 'with-unit', search: 'rojas', page: 2, limit: 25 })

    expect(apiMock.get).toHaveBeenCalledWith('/families', { params: { status: 'with-unit', search: 'rojas', page: 2, limit: 25 } })
  })

  it('agregar uno, agregar varios, quitar y restaurar usan sus endpoints', async () => {
    apiMock.post.mockResolvedValue({ data: {} })
    apiMock.delete.mockResolvedValue({ data: {} })

    await addMemberToFamily({ familyId: ID, userId: 'u1' })
    await addMembersToFamily({ familyId: ID, userIds: ['u1', 'u2'] })
    await removeMemberFromFamily({ familyId: ID, userId: 'u1' })
    await restoreFamily(ID)

    expect(apiMock.post).toHaveBeenNthCalledWith(1, `/families/${ID}/members`, { userId: 'u1' })
    expect(apiMock.post).toHaveBeenNthCalledWith(2, `/families/${ID}/members/bulk`, { userIds: ['u1', 'u2'] })
    expect(apiMock.delete).toHaveBeenCalledWith(`/families/${ID}/members/u1`)
    expect(apiMock.post).toHaveBeenNthCalledWith(3, `/families/${ID}/restore`)
  })

  it('candidatos a miembro: búsqueda y tope en el servidor', async () => {
    apiMock.get.mockResolvedValueOnce({ data: [] })

    await getAvailableUsers({ search: 'nic', limit: 20 })

    expect(apiMock.get).toHaveBeenCalledWith('/families/available-users', { params: { search: 'nic', limit: 20 } })
  })
})

const http = (status: number, data: unknown) => Object.assign(new Error('x'), { isAxiosError: true, response: { status, data } })

describe('Mi hogar (residente)', () => {
  const HOUSEHOLD = {
    id: ID,
    name: 'Familia Rojas',
    unit: { id: 'un1', identifier: 'Casa 14', type: 'Casa', number: '14' },
    headUserId: 'u1',
    canInvite: true,
    maxMembers: 4,
    currentMembers: 3,
    pendingInvitations: 1,
    invitations: [
      { id: 'i1', name: 'Luz Rojas', email: 'luz@correo.cl', status: 'pending', createdAt: '2026-12-08T10:00:00Z', decidedAt: null, rejectionReason: null },
      { id: 'i2', name: 'Ana', email: 'ana@correo.cl', status: 'rejected', createdAt: '2026-12-01T10:00:00Z', decidedAt: '2026-12-02T10:00:00Z', rejectionReason: 'Ya tiene cuenta' },
    ],
    members: [
      { id: 'u1', name: 'Camila', email: null, status: 'active', isHead: true },
      { id: 'u2', name: 'Pedro', email: 'p@correo.cl', status: 'pending', isHead: false },
    ],
  }

  it('GET /families/mine devuelve el hogar con el conteo del servidor y las solicitudes', async () => {
    apiMock.get.mockResolvedValueOnce({ data: HOUSEHOLD })

    const household = await getMyFamily()

    expect(apiMock.get).toHaveBeenCalledWith('/families/mine')
    expect(household).toMatchObject({ id: ID, headUserId: 'u1', canInvite: true, maxMembers: 4, currentMembers: 3, pendingInvitations: 1 })
    expect(household?.members.map((member) => [member.id, member.status, member.isHead, member.email])).toEqual([
      ['u1', 'active', true, null],
      ['u2', 'pending', false, 'p@correo.cl'],
    ])
    expect(household?.invitations.map((invitation) => [invitation.id, invitation.status, invitation.rejectionReason])).toEqual([
      ['i1', 'pending', null],
      ['i2', 'rejected', 'Ya tiene cuenta'],
    ])
  })

  it('es tolerante: campos ausentes toman valores seguros y se descartan entradas ilegibles', async () => {
    apiMock.get.mockResolvedValueOnce({
      data: {
        id: ID,
        members: [{ id: 'u1', name: 'Camila' }, { nombre: 'sin id' }, null],
        invitations: [{ id: 'i1', status: 'estado-raro' }, { id: 'i2', status: 'cancelled' }],
      },
    })

    const household = await getMyFamily()

    expect(household).toMatchObject({ headUserId: null, canInvite: false, maxMembers: null, pendingInvitations: 0 })
    expect(household?.members).toEqual([{ id: 'u1', name: 'Camila', email: null, status: 'active', isHead: false }])
    // Un estado desconocido descarta la solicitud: no se muestra con un estado inventado.
    expect(household?.invitations.map((invitation) => invitation.id)).toEqual(['i2'])
    // Sin currentMembers el respaldo cuenta miembros vigentes más solicitudes pendientes.
    expect(household?.currentMembers).toBe(1)
  })

  it('para quien no es titular las solicitudes llegan vacías y el conteo sigue siendo el del servidor', async () => {
    apiMock.get.mockResolvedValueOnce({ data: { ...HOUSEHOLD, invitations: [], pendingInvitations: 2, currentMembers: 4 } })

    const household = await getMyFamily()

    expect(household?.invitations).toEqual([])
    expect(household).toMatchObject({ pendingInvitations: 2, currentMembers: 4 })
  })

  it('sin familia (404) devuelve null y otro error se propaga', async () => {
    apiMock.get.mockRejectedValueOnce(http(404, {}))
    await expect(getMyFamily()).resolves.toBeNull()

    apiMock.get.mockRejectedValueOnce(http(500, { message: 'Falla' }))
    await expect(getMyFamily()).rejects.toMatchObject({ status: 500, message: 'Falla' })
  })
})

describe('solicitud de invitación (POST /families/mine/invitations)', () => {
  const PAYLOAD = { rut: '12.345.678-5', name: 'Pedro', email: 'p@correo.cl' }

  it('envía el cuerpo del contrato (sin roleIds, familyId ni isHouseholdHead) y lee el 201', async () => {
    apiMock.post.mockResolvedValueOnce({ data: { id: 'inv-1', status: 'pending', name: 'Pedro', email: 'p@correo.cl', createdAt: '2026-12-09T10:00:00Z' } })

    const result = await inviteFamilyMember(PAYLOAD)

    expect(apiMock.post).toHaveBeenCalledWith('/families/mine/invitations', PAYLOAD)
    expect(result).toEqual({ id: 'inv-1', email: 'p@correo.cl' })
  })

  it('no depende de activationEmailSent ni de user.id: ya no existen en la respuesta', async () => {
    apiMock.post.mockResolvedValueOnce({ data: {} })

    await expect(inviteFamilyMember(PAYLOAD)).resolves.toEqual({ id: null, email: null })
  })

  it('400 (RUT inválido u hogar lleno) y 409 con field llegan con el mensaje del servidor', async () => {
    apiMock.post.mockRejectedValueOnce(http(400, { message: 'El RUT no es válido' }))
    await expect(inviteFamilyMember(PAYLOAD)).rejects.toMatchObject({ status: 400, message: 'El RUT no es válido' })

    apiMock.post.mockRejectedValueOnce(http(409, { message: 'Ya hay una solicitud con ese correo', field: 'email' }))
    await expect(inviteFamilyMember(PAYLOAD)).rejects.toMatchObject({ status: 409, field: 'email', message: 'Ya hay una solicitud con ese correo' })
  })

  it('403 sin mensaje: texto propio; 429: texto de demasiados intentos', async () => {
    apiMock.post.mockRejectedValueOnce(http(403, {}))
    await expect(inviteFamilyMember(PAYLOAD)).rejects.toMatchObject({ status: 403, message: 'Solo el titular del hogar puede invitar a otras personas.' })

    apiMock.post.mockRejectedValueOnce(http(429, { message: 'ThrottlerException: Too Many Requests' }))
    await expect(inviteFamilyMember(PAYLOAD)).rejects.toMatchObject({ status: 429, message: 'Enviaste muchas solicitudes. Inténtalo de nuevo en una hora.' })
  })

  it('429 con un mensaje legible del servidor lo conserva', async () => {
    apiMock.post.mockRejectedValueOnce(http(429, { message: 'Alcanzaste el límite de solicitudes por hora.' }))
    await expect(inviteFamilyMember(PAYLOAD)).rejects.toMatchObject({ status: 429, message: 'Alcanzaste el límite de solicitudes por hora.' })
  })
})

describe('cancelar una solicitud (DELETE /families/mine/invitations/:id)', () => {
  it('usa el endpoint y lee la respuesta', async () => {
    apiMock.delete.mockResolvedValueOnce({ data: { id: 'inv-1', status: 'cancelled', decidedAt: '2026-12-09T10:00:00Z' } })

    await expect(cancelHouseholdInvitation('inv-1')).resolves.toEqual({ id: 'inv-1', decidedAt: '2026-12-09T10:00:00Z' })
    expect(apiMock.delete).toHaveBeenCalledWith('/families/mine/invitations/inv-1')
  })

  it('403, 404 y 409 explican qué pasó', async () => {
    apiMock.delete.mockRejectedValueOnce(http(403, {}))
    await expect(cancelHouseholdInvitation('i')).rejects.toMatchObject({ status: 403, message: 'Solo el titular del hogar puede cancelar solicitudes.' })

    apiMock.delete.mockRejectedValueOnce(http(404, {}))
    await expect(cancelHouseholdInvitation('i')).rejects.toMatchObject({ status: 404, message: 'Esa solicitud ya no existe.' })

    apiMock.delete.mockRejectedValueOnce(http(409, {}))
    await expect(cancelHouseholdInvitation('i')).rejects.toMatchObject({ status: 409, message: 'Esa solicitud ya no está pendiente, así que no se puede cancelar.' })
  })
})

describe('reenviar la activación y titular', () => {
  it('reenviar la activación y cambiar el titular usan sus endpoints', async () => {
    apiMock.post.mockResolvedValueOnce({ data: {} })
    apiMock.patch.mockResolvedValueOnce({ data: {} })

    await resendFamilyMemberActivation('u2')
    await setFamilyHead({ familyId: ID, userId: 'u2' })
    apiMock.patch.mockResolvedValueOnce({ data: {} })
    await setFamilyHead({ familyId: ID, userId: null })

    expect(apiMock.post).toHaveBeenCalledWith('/families/mine/members/u2/resend-activation')
    expect(apiMock.patch).toHaveBeenNthCalledWith(1, `/families/${ID}/head`, { userId: 'u2' })
    expect(apiMock.patch).toHaveBeenNthCalledWith(2, `/families/${ID}/head`, { userId: null })
  })

  it('un 429 con el mensaje del servidor lo muestra tal cual (dice qué tope se alcanzó)', async () => {
    apiMock.post.mockRejectedValueOnce(http(429, { message: 'Ya se enviaron 3 correos a esta cuenta en las últimas 24 horas.' }))

    await expect(resendFamilyMemberActivation('u2')).rejects.toMatchObject({
      status: 429,
      message: 'Ya se enviaron 3 correos a esta cuenta en las últimas 24 horas.',
    })
  })

  it('un 429 del limitador de la ruta no muestra su texto técnico', async () => {
    apiMock.post.mockRejectedValueOnce(http(429, { message: 'ThrottlerException: Too Many Requests' }))

    await expect(resendFamilyMemberActivation('u2')).rejects.toMatchObject({
      status: 429,
      message: 'Demasiados intentos. Espera un momento e intenta de nuevo.',
    })
  })

  it('409 y 503 traen un mensaje útil', async () => {
    apiMock.post.mockRejectedValueOnce(http(409, {}))
    await expect(resendFamilyMemberActivation('u2')).rejects.toMatchObject({ message: 'Esa cuenta ya está activa o fue deshabilitada.' })
    apiMock.post.mockRejectedValueOnce(http(503, {}))
    await expect(resendFamilyMemberActivation('u2')).rejects.toMatchObject({ message: 'No pudimos enviar el correo. Inténtalo de nuevo en unos minutos.' })
  })
})
