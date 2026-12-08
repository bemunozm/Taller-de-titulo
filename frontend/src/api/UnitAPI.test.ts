import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { createBulkUnits, createUnit, deleteUnit, getUnitById, listUnits, restoreUnit, updateUnit } from './UnitAPI'

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

beforeEach(() => {
  vi.clearAllMocks()
})

describe('UnitAPI', () => {
  it('GET /units devuelve la página con conteos y manda los filtros como query', async () => {
    const page = { items: [], total: 0, counts: { all: 0, occupied: 0, available: 0, inactive: 0, deleted: 0 }, page: 1, limit: 25 }
    apiMock.get.mockResolvedValueOnce({ data: page })

    expect(await listUnits({ status: 'available', search: 'A-2', page: 1, limit: 25 })).toEqual(page)
    expect(apiMock.get).toHaveBeenCalledWith('/units', { params: { status: 'available', search: 'A-2', page: 1, limit: 25 } })
  })

  it('detalle, crear, crear varias, editar, eliminar y restaurar pegan en sus rutas', async () => {
    apiMock.get.mockResolvedValue({ data: {} })
    apiMock.post.mockResolvedValue({ data: {} })
    apiMock.patch.mockResolvedValue({ data: {} })
    apiMock.delete.mockResolvedValue({ data: { message: 'ok' } })

    await getUnitById('u1')
    await createUnit({ number: '1' })
    await createBulkUnits({ numberFrom: 1, numberTo: 3 })
    await updateUnit({ id: 'u1', formData: { floor: null } })
    await deleteUnit('u1')
    await restoreUnit('u1')

    expect(apiMock.get).toHaveBeenCalledWith('/units/u1')
    expect(apiMock.post).toHaveBeenNthCalledWith(1, '/units', { number: '1' })
    expect(apiMock.post).toHaveBeenNthCalledWith(2, '/units/bulk', { numberFrom: 1, numberTo: 3 })
    expect(apiMock.patch).toHaveBeenCalledWith('/units/u1', { floor: null })
    expect(apiMock.delete).toHaveBeenCalledWith('/units/u1')
    expect(apiMock.post).toHaveBeenNthCalledWith(3, '/units/u1/restore')
  })

  it('un 409 llega como ApiError con su código (desactivar una unidad ocupada)', async () => {
    apiMock.patch.mockRejectedValueOnce(
      Object.assign(new Error('x'), {
        isAxiosError: true,
        response: { status: 409, data: { message: 'No se puede desactivar ni eliminar la unidad 14 porque vive la familia "Rojas".' } },
      }),
    )

    const error = await updateUnit({ id: 'u1', formData: { active: false } }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(409)
  })
})
