import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { getVehicle, getVehicleByPlate, getVehiclePassages, getVehicles, getVehicleStats, listVehicles } from './VehicleAPI'

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

beforeEach(() => {
  vi.resetAllMocks()
})

function httpError(status: number, data: unknown): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() }
  const response: AxiosResponse = { status, statusText: '', headers: {}, config, data }
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response)
}

const ID = '33333333-3333-4333-8333-333333333333'

const WIRE_VEHICLE = {
  id: ID,
  organizationId: '22222222-2222-4222-8222-222222222222',
  plate: 'KJTR42',
  brand: 'Toyota',
  model: 'Corolla',
  color: 'Blanco',
  year: 2021,
  vehicleType: 'auto',
  accessLevel: 'residente',
  active: true,
  createdAt: '2026-03-12T15:00:00.000Z',
  updatedAt: '2026-03-12T15:00:00.000Z',
  ownerId: '11111111-1111-4111-8111-111111111111',
  owner: { id: '11111111-1111-4111-8111-111111111111', name: 'Camila Rojas' },
  lastPassage: { at: '2026-12-05T21:04:00.000Z', direction: 'entry' },
  household: 'Casa 14',
  hasActiveVisit: false,
}

describe('listVehicles', () => {
  it('sin filtros solo envía lo presente: un parámetro vacío sería un 400', async () => {
    apiMock.get.mockResolvedValueOnce({ data: { items: [], total: 0 } })

    await listVehicles({ search: '', limit: 20, offset: 0 })

    expect(apiMock.get).toHaveBeenCalledWith('/vehicles', { params: { limit: 20, offset: 0 } })
  })

  it('envía búsqueda, grupo, estado y orden', async () => {
    apiMock.get.mockResolvedValueOnce({ data: { items: [], total: 0 } })

    await listVehicles({ search: 'kj', group: 'visits', active: false, sort: 'plate', limit: 20, offset: 40 })

    expect(apiMock.get).toHaveBeenCalledWith('/vehicles', {
      params: { limit: 20, offset: 40, search: 'kj', group: 'visits', active: false, sort: 'plate' },
    })
  })

  it('valida la respuesta: fechas a Date y último paso, casa y visita con su forma', async () => {
    apiMock.get.mockResolvedValueOnce({ data: { items: [WIRE_VEHICLE], total: 48 } })

    const { items, total } = await listVehicles()

    expect(total).toBe(48)
    expect(items[0]).toMatchObject({ plate: 'KJTR42', household: 'Casa 14', hasActiveVisit: false })
    expect(items[0]?.createdAt).toBeInstanceOf(Date)
    expect(items[0]?.lastPassage).toEqual({ at: '2026-12-05T21:04:00.000Z', direction: 'entry' })
  })

  it('un servidor sin los campos nuevos no rompe la lista', async () => {
    const legacy: Record<string, unknown> = { ...WIRE_VEHICLE }
    delete legacy.lastPassage
    delete legacy.household
    delete legacy.hasActiveVisit
    apiMock.get.mockResolvedValueOnce({ data: { items: [legacy], total: 1 } })

    const { items } = await listVehicles()

    expect(items[0]).toMatchObject({ lastPassage: null, household: null, hasActiveVisit: false })
  })

  it('una dirección desconocida se lee como "unknown"', async () => {
    apiMock.get.mockResolvedValueOnce({
      data: { items: [{ ...WIRE_VEHICLE, lastPassage: { at: 'x', direction: 'sideways' } }], total: 1 },
    })

    const { items } = await listVehicles()

    expect(items[0]?.lastPassage?.direction).toBe('unknown')
  })

  it('un 400 llega como ApiError con su código', async () => {
    apiMock.get.mockRejectedValueOnce(httpError(400, { message: 'sort inválido' }))

    await expect(listVehicles()).rejects.toMatchObject({ status: 400, message: 'sort inválido' })
  })
})

describe('getVehicles (paneles del inicio)', () => {
  it('pide hasta 100 y devuelve solo los vehículos', async () => {
    apiMock.get.mockResolvedValueOnce({ data: { items: [WIRE_VEHICLE], total: 1 } })

    const vehicles = await getVehicles()

    expect(apiMock.get).toHaveBeenCalledWith('/vehicles', { params: { limit: 100 } })
    expect(vehicles).toHaveLength(1)
    expect(vehicles[0]?.plate).toBe('KJTR42')
  })
})

describe('getVehicleStats / getVehicle / getVehicleByPlate / getVehiclePassages', () => {
  it('totales', async () => {
    apiMock.get.mockResolvedValueOnce({ data: { total: 48, residents: 38, visits: 6, service: 4, inactive: 3 } })

    await expect(getVehicleStats()).resolves.toEqual({ total: 48, residents: 38, visits: 6, service: 4, inactive: 3 })
    expect(apiMock.get).toHaveBeenCalledWith('/vehicles/stats')
  })

  it('detalle con la visita vigente', async () => {
    apiMock.get.mockResolvedValueOnce({
      data: { ...WIRE_VEHICLE, activeVisit: { id: 'v1', visitorName: 'María', validUntil: '2026-12-05T22:00:00.000Z' } },
    })

    const vehicle = await getVehicle(ID)

    expect(apiMock.get).toHaveBeenCalledWith(`/vehicles/${ID}`)
    expect(vehicle.activeVisit).toEqual({ id: 'v1', visitorName: 'María', validUntil: '2026-12-05T22:00:00.000Z' })
  })

  it('últimos pasos: un backend anterior sin `reason` se lee como null; uno nuevo conserva el motivo', async () => {
    const legacy = { attemptId: 'a1', at: '2026-12-05T21:04:00.000Z', direction: 'exit', cameraName: null, decision: 'Permitido' }
    const next = { ...legacy, attemptId: 'a2', reason: 'Apertura cancelada: sin señal de la cámara de seguridad del portón' }
    apiMock.get.mockResolvedValue({ data: { items: [legacy, next], last30Days: 2 } })

    const passages = await getVehiclePassages(ID)

    expect(passages.items.map((item) => item.reason)).toEqual([null, next.reason])
  })

  it('por patente: se codifica y un 404 llega con su código', async () => {
    apiMock.get.mockRejectedValueOnce(httpError(404, {}))

    await expect(getVehicleByPlate('KJ/TR 42')).rejects.toMatchObject({ status: 404 })
    expect(apiMock.get).toHaveBeenCalledWith('/vehicles/plate/KJ%2FTR%2042')
  })

  it('últimos pasos: el límite viaja solo si se pide', async () => {
    const data = {
      items: [{ attemptId: 'a1', at: '2026-12-05T21:04:00.000Z', direction: 'exit', cameraName: null, decision: 'Permitido', reason: null }],
      last30Days: 14,
    }
    apiMock.get.mockResolvedValue({ data })

    const passages = await getVehiclePassages(ID, 3)
    await getVehiclePassages(ID)

    expect(apiMock.get).toHaveBeenNthCalledWith(1, `/vehicles/${ID}/passages`, { params: { limit: 3 } })
    expect(apiMock.get).toHaveBeenNthCalledWith(2, `/vehicles/${ID}/passages`, { params: undefined })
    expect(passages).toEqual(data)
  })
})
