import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import type { UpdateFamilyPayload } from '@/types/index'
import {
  addMemberToFamily,
  addMembersToFamily,
  getAvailableUsers,
  listFamilies,
  removeMemberFromFamily,
  restoreFamily,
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
