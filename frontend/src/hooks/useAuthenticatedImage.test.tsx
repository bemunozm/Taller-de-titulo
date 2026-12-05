import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { ApiError } from '@/helpers/httpErrors'
import { mediaQueryKey } from '@/helpers/mediaPaths'
import { imageBlob } from '@/test/imageBlob'
import { createTestQueryClient } from '@/test/renderWithProviders'
import { useAuthenticatedImage } from './useAuthenticatedImage'

const mediaApi = vi.hoisted(() => ({
  fetchImageBlob: vi.fn<(path: string, signal?: AbortSignal) => Promise<Blob>>(),
}))
vi.mock('@/api/MediaAPI', () => mediaApi)

const PATH = '/anomalies/a-1/snapshot'
const OTHER_PATH = '/anomalies/a-2/snapshot'

const originalCreate = URL.createObjectURL
const originalRevoke = URL.revokeObjectURL
let created: string[]
let revoked: string[]

beforeEach(() => {
  vi.clearAllMocks()
  created = []
  revoked = []
  URL.createObjectURL = () => {
    const url = `blob:test/${created.length + 1}`
    created.push(url)
    return url
  }
  URL.revokeObjectURL = (url: string) => {
    revoked.push(url)
  }
  mediaApi.fetchImageBlob.mockImplementation(async () => imageBlob())
})

afterEach(() => {
  URL.createObjectURL = originalCreate
  URL.revokeObjectURL = originalRevoke
})

function setup(initialPath: string | null, client: QueryClient = createTestQueryClient()) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  const hook = renderHook(({ path }: { path: string | null }) => useAuthenticatedImage(path), {
    wrapper,
    initialProps: { path: initialPath },
  })
  return { ...hook, client, wrapper }
}

describe('useAuthenticatedImage', () => {
  it('sin ruta (el flag dice que no hay imagen) no pide nada y queda en "empty"', () => {
    const { result } = setup(null)

    expect(result.current).toMatchObject({ status: 'empty', src: null, blob: null })
    expect(mediaApi.fetchImageBlob).not.toHaveBeenCalled()
    expect(created).toEqual([])
  })

  it('pide la ruta con el cliente HTTP y entrega un object URL', async () => {
    const { result } = setup(PATH)

    expect(result.current.status).toBe('loading')
    await waitFor(() => expect(result.current.status).toBe('ready'))

    expect(mediaApi.fetchImageBlob).toHaveBeenCalledTimes(1)
    expect(mediaApi.fetchImageBlob.mock.calls[0]?.[0]).toBe(PATH)
    expect(result.current.src).toBe('blob:test/1')
    expect(result.current.blob).toBeInstanceOf(Blob)
  })

  it('revoca el object URL al desmontar', async () => {
    const { result, unmount } = setup(PATH)
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(revoked).toEqual([])

    unmount()

    expect(revoked).toEqual(['blob:test/1'])
  })

  it('al cambiar de imagen revoca la anterior y nunca sirve una URL ya revocada', async () => {
    const { result, rerender } = setup(PATH)
    await waitFor(() => expect(result.current.src).toBe('blob:test/1'))

    rerender({ path: OTHER_PATH })
    // Entre el cambio y la nueva carga no hay imagen mostrada: nunca la URL revocada.
    expect(result.current.src).not.toBe('blob:test/1')
    await waitFor(() => expect(result.current.status).toBe('ready'))

    expect(revoked).toContain('blob:test/1')
    expect(result.current.src).toBe('blob:test/2')
    expect(mediaApi.fetchImageBlob.mock.calls.map(([path]) => path)).toEqual([PATH, OTHER_PATH])
  })

  it('al pasar a "sin imagen" revoca la URL y deja de mostrar', async () => {
    const { result, rerender } = setup(PATH)
    await waitFor(() => expect(result.current.status).toBe('ready'))

    rerender({ path: null })

    expect(result.current).toMatchObject({ status: 'empty', src: null })
    await waitFor(() => expect(revoked).toEqual(['blob:test/1']))
  })

  it('un fallo es "error" y retry vuelve a pedirla', async () => {
    mediaApi.fetchImageBlob.mockRejectedValueOnce(new ApiError('Sin conexión', null))
    const { result } = setup(PATH)

    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.error?.message).toBe('Sin conexión')
    expect(result.current.src).toBeNull()

    act(() => result.current.retry())

    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(mediaApi.fetchImageBlob).toHaveBeenCalledTimes(2)
  })

  it('un 404 (imagen eliminada por la retención) es "not-found", sin reintentos automáticos', async () => {
    mediaApi.fetchImageBlob.mockRejectedValue(new ApiError('La imagen ya no está disponible', 404))
    const { result } = setup(PATH)

    await waitFor(() => expect(result.current.status).toBe('not-found'))
    expect(mediaApi.fetchImageBlob).toHaveBeenCalledTimes(1)
  })

  it('volver a una imagen ya vista no la descarga de nuevo, y cada consumidor tiene su propia URL', async () => {
    const client = createTestQueryClient()
    const first = setup(PATH, client)
    await waitFor(() => expect(first.result.current.status).toBe('ready'))
    const second = setup(PATH, client)
    await waitFor(() => expect(second.result.current.status).toBe('ready'))

    expect(mediaApi.fetchImageBlob).toHaveBeenCalledTimes(1)
    expect(first.result.current.src).not.toBe(second.result.current.src)

    // Desmontar uno no invalida la URL del otro.
    first.unmount()
    expect(revoked).toEqual([first.result.current.src])
    expect(second.result.current.status).toBe('ready')
    second.unmount()
    expect(revoked).toHaveLength(2)
  })

  it('refresca tras invalidar la caché aunque la ruta sea la misma (foto de perfil)', async () => {
    const first = imageBlob('image/jpeg')
    const second = imageBlob('image/png')
    mediaApi.fetchImageBlob.mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    const { result, client } = setup('/users/u-1/profile-picture')
    await waitFor(() => expect(result.current.blob).toBe(first))
    expect(result.current.src).toBe('blob:test/1')

    await act(async () => {
      await client.invalidateQueries({ queryKey: mediaQueryKey('/users/u-1/profile-picture') })
    })

    await waitFor(() => expect(result.current.blob).toBe(second))
    await waitFor(() => expect(result.current.src).toBe('blob:test/2'))
    expect(revoked).toContain('blob:test/1')
    expect(mediaApi.fetchImageBlob).toHaveBeenCalledTimes(2)
  })
})
