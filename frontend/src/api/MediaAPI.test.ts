import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { ApiError } from '@/helpers/httpErrors'
import { imageBlob } from '@/test/imageBlob'
import { fetchImageBlob } from './MediaAPI'

const apiMock = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

beforeEach(() => {
  vi.clearAllMocks()
})

function httpError(status: number): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() }
  const response: AxiosResponse = { status, statusText: '', headers: {}, config, data: new Blob(['{}']) }
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response)
}

describe('fetchImageBlob', () => {
  it('pide los bytes con el cliente de la API (credenciales) como blob y propaga la señal', async () => {
    const blob = imageBlob()
    apiMock.get.mockResolvedValue({ data: blob })
    const controller = new AbortController()

    await expect(fetchImageBlob('/anomalies/a-1/snapshot', controller.signal)).resolves.toBe(blob)

    expect(apiMock.get).toHaveBeenCalledWith('/anomalies/a-1/snapshot', {
      responseType: 'blob',
      signal: controller.signal,
    })
  })

  it('rechaza una respuesta que no es una imagen (HTML o JSON con 200)', async () => {
    apiMock.get.mockResolvedValue({ data: new Blob(['<html>'], { type: 'text/html' }) })

    await expect(fetchImageBlob('/x')).rejects.toBeInstanceOf(ApiError)
  })

  it.each([
    [401, 'Tu sesión no permite ver esta imagen'],
    [403, 'No tienes permiso para ver esta imagen'],
    [404, 'La imagen ya no está disponible'],
    [500, 'No se pudo cargar la imagen'],
  ])('un %i se traduce a un mensaje claro con su código', async (status, message) => {
    apiMock.get.mockRejectedValue(httpError(status))

    await expect(fetchImageBlob('/x')).rejects.toMatchObject({ status, message })
  })
})
