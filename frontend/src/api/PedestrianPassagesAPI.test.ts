import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { ApiError } from '@/helpers/httpErrors'
import { updateCameraGuardianPassageLine } from './CameraAPI'
import { getPedestrianPassage, getPedestrianPassageStats, listPedestrianPassages } from './PedestrianPassagesAPI'

const apiMock = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

beforeEach(() => {
  vi.clearAllMocks()
})

function httpError(status: number, data: unknown): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() }
  const response: AxiosResponse = { status, statusText: '', headers: {}, config, data }
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response)
}

const ID = '11111111-1111-4111-8111-111111111111'
const ITEM = {
  id: ID,
  cameraId: 'cam-uuid',
  cameraName: 'Acceso HD',
  direction: 'entry',
  crossedAt: '2026-12-04T23:40:00.000Z',
  hasSnapshot: true,
}

describe('listPedestrianPassages', () => {
  it('envía solo los filtros presentes (offset 0 incluido) y valida la respuesta', async () => {
    apiMock.get.mockResolvedValue({ data: { items: [ITEM], total: 1 } })

    const page = await listPedestrianPassages({
      cameraId: 'cam-uuid',
      direction: 'exit',
      from: '2026-12-04T03:00:00.000Z',
      to: '2026-12-05T02:59:59.999Z',
      limit: 20,
      offset: 0,
    })
    await listPedestrianPassages()

    expect(apiMock.get).toHaveBeenNthCalledWith(1, '/pedestrian-passages', {
      params: {
        cameraId: 'cam-uuid',
        direction: 'exit',
        from: '2026-12-04T03:00:00.000Z',
        to: '2026-12-05T02:59:59.999Z',
        limit: 20,
        offset: 0,
      },
    })
    expect(apiMock.get).toHaveBeenNthCalledWith(2, '/pedestrian-passages', { params: {} })
    expect(page).toEqual({ items: [ITEM], total: 1 })
  })

  it('un 403 sin mensaje del backend se explica', async () => {
    apiMock.get.mockRejectedValue(httpError(403, {}))

    await expect(listPedestrianPassages()).rejects.toMatchObject({
      status: 403,
      message: 'No tienes permiso para ver el registro de personas',
    })
  })
})

describe('getPedestrianPassage', () => {
  it('pide el detalle por id escapado y devuelve el flag de la foto', async () => {
    apiMock.get.mockResolvedValue({ data: ITEM })

    const passage = await getPedestrianPassage(ID)

    expect(apiMock.get).toHaveBeenCalledWith(`/pedestrian-passages/${ID}`)
    expect(passage.hasSnapshot).toBe(true)
  })

  it('ignora la foto en base64 de un backend aún sin actualizar', async () => {
    apiMock.get.mockResolvedValue({ data: { ...ITEM, hasSnapshot: undefined, snapshotJpegB64: '/9j/4AAQ' } })

    const passage = await getPedestrianPassage(ID)

    expect(passage.hasSnapshot).toBe(false)
    expect(passage).not.toHaveProperty('snapshotJpegB64')
  })

  it('una respuesta sin forma de paso es un error, no un registro vacío', async () => {
    apiMock.get.mockResolvedValue({ data: { hola: 'mundo' } })

    await expect(getPedestrianPassage(ID)).rejects.toBeInstanceOf(ApiError)
  })

  it('un 404 se traduce al mensaje del condominio', async () => {
    apiMock.get.mockRejectedValue(httpError(404, {}))

    await expect(getPedestrianPassage(ID)).rejects.toMatchObject({ status: 404 })
  })
})

describe('getPedestrianPassageStats', () => {
  it('envía el rango (y la cámara si hay) y devuelve los contadores', async () => {
    apiMock.get.mockResolvedValue({ data: { entries: 5, exits: 3 } })

    const stats = await getPedestrianPassageStats({ from: 'a', to: 'b', cameraId: 'cam-uuid' })
    await getPedestrianPassageStats({ from: 'a', to: 'b' })

    expect(apiMock.get).toHaveBeenNthCalledWith(1, '/pedestrian-passages/stats', {
      params: { from: 'a', to: 'b', cameraId: 'cam-uuid' },
    })
    expect(apiMock.get).toHaveBeenNthCalledWith(2, '/pedestrian-passages/stats', { params: { from: 'a', to: 'b' } })
    expect(stats).toEqual({ entries: 5, exits: 3 })
  })

  it('contadores con forma inesperada fallan en vez de mostrar ceros', async () => {
    apiMock.get.mockResolvedValue({ data: { entries: 'x' } })

    await expect(getPedestrianPassageStats({ from: 'a', to: 'b' })).rejects.toBeInstanceOf(ApiError)
  })
})

describe('updateCameraGuardianPassageLine', () => {
  const LINE = { from: { x: 0.3, y: 0.6 }, to: { x: 0.7, y: 0.6 }, exitSide: 'left' as const }

  it('PATCH /cameras/:id/guardian-passage-line con { passageLine }', async () => {
    apiMock.patch.mockResolvedValue({ data: {} })

    await updateCameraGuardianPassageLine(ID, LINE)

    expect(apiMock.patch).toHaveBeenCalledWith(`/cameras/${ID}/guardian-passage-line`, { passageLine: LINE })
  })

  it('null desactiva el registro', async () => {
    apiMock.patch.mockResolvedValue({ data: {} })

    await updateCameraGuardianPassageLine(ID, null)

    expect(apiMock.patch).toHaveBeenCalledWith(`/cameras/${ID}/guardian-passage-line`, { passageLine: null })
  })

  it('una línea demasiado corta ni siquiera se envía', async () => {
    await expect(
      updateCameraGuardianPassageLine(ID, { ...LINE, to: { x: 0.31, y: 0.6 } }),
    ).rejects.toThrow(/no es válida/)

    expect(apiMock.patch).not.toHaveBeenCalled()
  })

  it('propaga el mensaje del backend', async () => {
    apiMock.patch.mockRejectedValue(httpError(403, { message: 'Sin permiso' }))

    await expect(updateCameraGuardianPassageLine(ID, LINE)).rejects.toMatchObject({ status: 403, message: 'Sin permiso' })
  })
})
