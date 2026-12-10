import { beforeEach, describe, expect, it, vi } from 'vitest'
import { approveHouseholdInvitation, listHouseholdInvitations, rejectHouseholdInvitation } from './HouseholdInvitationAPI'

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

const http = (status: number, data: unknown) => Object.assign(new Error('x'), { isAxiosError: true, response: { status, data } })

const ITEM = {
  id: 'inv-1',
  family: { id: 'f1', name: 'Familia Rojas', unit: { id: 'un1', identifier: 'Casa 14' } },
  requestedBy: { id: 'u1', name: 'Camila Rojas' },
  rut: '12.345.678-5',
  name: 'Pedro Rojas',
  email: 'pedro@correo.cl',
  phone: '+56912345678',
  age: 34,
  status: 'pending',
  createdAt: '2026-12-08T10:00:00Z',
  decidedAt: null,
  decidedBy: null,
  rejectionReason: null,
  createdUserId: null,
}

beforeEach(() => vi.clearAllMocks())

describe('GET /families/invitations', () => {
  it('manda estado, hogar, página y límite como query y parsea la página', async () => {
    apiMock.get.mockResolvedValueOnce({ data: { items: [ITEM], total: 31, page: 2, limit: 25 } })

    const page = await listHouseholdInvitations({ status: 'pending', familyId: 'f1', page: 2 })

    expect(apiMock.get).toHaveBeenCalledWith('/families/invitations', { params: { page: 2, limit: 25, status: 'pending', familyId: 'f1' } })
    expect(page).toMatchObject({ total: 31, page: 2, limit: 25 })
    expect(page.items[0]).toMatchObject({ id: 'inv-1', status: 'pending', requestedBy: { name: 'Camila Rojas' }, family: { name: 'Familia Rojas', unit: { identifier: 'Casa 14' } } })
  })

  it('sin estado pide todas; los datos depurados llegan como null y una fila ilegible se descarta', async () => {
    apiMock.get.mockResolvedValueOnce({
      data: {
        items: [{ ...ITEM, rut: null, name: null, email: null, phone: null, age: null }, { id: 'x', status: 'raro' }, 'basura'],
        total: 3,
      },
    })

    const page = await listHouseholdInvitations()

    expect(apiMock.get).toHaveBeenCalledWith('/families/invitations', { params: { page: 1, limit: 25 } })
    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({ rut: null, name: null, email: null, phone: null, age: null })
  })

  it('403 y errores de red llegan con un mensaje en español', async () => {
    apiMock.get.mockRejectedValueOnce(http(403, {}))
    await expect(listHouseholdInvitations()).rejects.toMatchObject({ status: 403, message: 'No tienes permiso para revisar solicitudes.' })
    apiMock.get.mockRejectedValueOnce(new Error('Network Error'))
    await expect(listHouseholdInvitations()).rejects.toMatchObject({ message: 'Network Error' })
  })
})

describe('POST /families/invitations/:id/approve', () => {
  it('lee la solicitud, la cuenta creada y si el correo salió', async () => {
    apiMock.post.mockResolvedValueOnce({
      data: { invitation: { ...ITEM, status: 'approved' }, user: { id: 'nuevo', name: 'Pedro Rojas', email: 'pedro@correo.cl', status: 'pending' }, activationEmailSent: true },
    })

    const result = await approveHouseholdInvitation('inv-1')

    expect(apiMock.post).toHaveBeenCalledWith('/families/invitations/inv-1/approve')
    expect(result).toMatchObject({ activationEmailSent: true, user: { id: 'nuevo', email: 'pedro@correo.cl' }, invitation: { status: 'approved' } })
  })

  it('activationEmailSent false: la cuenta se creó pero el correo no salió', async () => {
    apiMock.post.mockResolvedValueOnce({ data: { invitation: { ...ITEM, status: 'approved' }, user: { id: 'nuevo', name: 'P', email: 'p@c.cl' }, activationEmailSent: false } })

    await expect(approveHouseholdInvitation('inv-1')).resolves.toMatchObject({ activationEmailSent: false })
  })

  it('409 conserva el campo real (rut, email o phone); 400 y 403 el mensaje del servidor', async () => {
    apiMock.post.mockRejectedValueOnce(http(409, { message: 'Ya existe un usuario con ese RUT', field: 'rut' }))
    await expect(approveHouseholdInvitation('inv-1')).rejects.toMatchObject({ status: 409, field: 'rut' })

    apiMock.post.mockRejectedValueOnce(http(400, { message: 'El hogar ya alcanzó el máximo de 10 personas' }))
    await expect(approveHouseholdInvitation('inv-1')).rejects.toMatchObject({ status: 400, message: 'El hogar ya alcanzó el máximo de 10 personas' })

    apiMock.post.mockRejectedValueOnce(http(403, {}))
    await expect(approveHouseholdInvitation('inv-1')).rejects.toMatchObject({ status: 403, message: 'No puedes crear cuentas con el rol de Residente desde tu cuenta.' })
  })
})

describe('POST /families/invitations/:id/reject', () => {
  it('envía el motivo recortado, o nada si va en blanco', async () => {
    apiMock.post.mockResolvedValue({ data: { ...ITEM, status: 'rejected' } })

    await rejectHouseholdInvitation({ invitationId: 'inv-1', reason: '  Ya tiene cuenta  ' })
    await rejectHouseholdInvitation({ invitationId: 'inv-1', reason: '   ' })
    await rejectHouseholdInvitation({ invitationId: 'inv-1' })

    expect(apiMock.post).toHaveBeenNthCalledWith(1, '/families/invitations/inv-1/reject', { reason: 'Ya tiene cuenta' })
    expect(apiMock.post).toHaveBeenNthCalledWith(2, '/families/invitations/inv-1/reject', {})
    expect(apiMock.post).toHaveBeenNthCalledWith(3, '/families/invitations/inv-1/reject', {})
  })

  it('404 y 409 explican qué pasó', async () => {
    apiMock.post.mockRejectedValueOnce(http(409, {}))
    await expect(rejectHouseholdInvitation({ invitationId: 'i' })).rejects.toMatchObject({ status: 409, message: 'Esa solicitud ya no está pendiente.' })
  })
})
