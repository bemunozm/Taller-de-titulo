import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFaceReviewDecisionWire, makeFaceReviewItemWire, makeFaceReviewMetricsWire } from '@/test/faceReviewFixtures'
import { parseFaceReviewPage } from '@/types/faceReview'
import type { FaceReviewPage } from '@/types/faceReview'
import {
  FACE_REVIEW_KEY,
  faceDuplicatesKey,
  faceReviewMetricsKey,
  faceReviewPassagesKey,
  useFaceDuplicates,
  useFaceReviewMetrics,
  useFaceReviewPassages,
  useReviewFacePassage,
} from './useFaceReview'

const apiMock = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

const http = (status: number, data: unknown) => Object.assign(new Error('x'), { isAxiosError: true, response: { status, data } })

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return { client, wrapper }
}

const pageWire = (ids: string[], total = ids.length) => ({ items: ids.map((id) => makeFaceReviewItemWire({ passageId: id })), total, page: 1, limit: 25 })

beforeEach(() => vi.clearAllMocks())

describe('claves de caché', () => {
  it('cuelgan de su propia raíz y no dependen de claves vacías', () => {
    expect(FACE_REVIEW_KEY[0]).toBe('face-review')
    expect(faceReviewPassagesKey({ reviewed: false })).toEqual(faceReviewPassagesKey({ reviewed: false, reason: undefined, from: '' }))
    expect(faceReviewPassagesKey({ reviewed: false })).not.toEqual(faceReviewPassagesKey({ reviewed: true }))
    expect(faceReviewMetricsKey()).toEqual(faceReviewMetricsKey({ from: undefined }))
    expect(faceDuplicatesKey(0.6)).not.toEqual(faceDuplicatesKey())
  })
})

describe('lecturas', () => {
  it('el listado se lee y se guarda con su clave', async () => {
    apiMock.get.mockResolvedValueOnce({ data: pageWire(['p1', 'p2'], 2) })
    const { client, wrapper } = setup()

    const { result } = renderHook(() => useFaceReviewPassages({ reviewed: false }), { wrapper })

    await waitFor(() => expect(result.current.data?.items).toHaveLength(2))
    expect(client.getQueryData(faceReviewPassagesKey({ reviewed: false }))).toBe(result.current.data)
    expect(apiMock.get.mock.calls[0][1].params).toEqual({ page: 1, limit: 25, reviewed: false })
  })

  it('con enabled=false no pide nada y un error queda como error', async () => {
    const { wrapper } = setup()
    renderHook(() => useFaceReviewPassages({}, false), { wrapper })
    expect(apiMock.get).not.toHaveBeenCalled()

    apiMock.get.mockRejectedValueOnce(http(403, {}))
    const { result } = renderHook(() => useFaceReviewMetrics(), { wrapper })
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.data).toBeUndefined()
  })

  it('métricas y duplicados', async () => {
    apiMock.get.mockResolvedValueOnce({ data: makeFaceReviewMetricsWire() })
    apiMock.get.mockResolvedValueOnce({ data: { items: [], minSimilarity: 0.55, peopleCompared: 3 } })
    const { wrapper } = setup()

    const metrics = renderHook(() => useFaceReviewMetrics(), { wrapper })
    const duplicates = renderHook(() => useFaceDuplicates({ minSimilarity: 0.55 }), { wrapper })

    await waitFor(() => expect(metrics.result.current.data?.totals.reviewed).toBe(10))
    await waitFor(() => expect(duplicates.result.current.data?.peopleCompared).toBe(3))
  })
})

describe('useReviewFacePassage', () => {
  const reviewed = (outcome = 'confirmed') =>
    makeFaceReviewItemWire({ passageId: 'p1', review: makeFaceReviewDecisionWire({ outcome, confirmed: outcome === 'confirmed' ? { id: 'u1', name: 'Ana Pérez' } : null }) })

  it('reemplaza el paso en el listado general y lo quita de pendientes (con su total)', async () => {
    const { client, wrapper } = setup()
    const all = parseFaceReviewPage(pageWire(['p1', 'p2'], 2), { page: 1, limit: 25 })
    const pending = parseFaceReviewPage(pageWire(['p1', 'p2'], 7), { page: 1, limit: 25 })
    client.setQueryData(faceReviewPassagesKey({}), all)
    client.setQueryData(faceReviewPassagesKey({ reviewed: false }), pending)
    apiMock.put.mockResolvedValueOnce({ data: reviewed() })
    apiMock.get.mockResolvedValue({ data: makeFaceReviewMetricsWire() })

    const { result } = renderHook(() => useReviewFacePassage(), { wrapper })
    await act(async () => {
      await result.current.mutateAsync({ passageId: 'p1', outcome: 'confirmed', userId: 'u1' })
    })

    const allAfter = client.getQueryData<FaceReviewPage>(faceReviewPassagesKey({}))
    expect(allAfter?.items.map((item) => item.passageId)).toEqual(['p1', 'p2'])
    expect(allAfter?.items[0].review?.outcome).toBe('confirmed')
    expect(allAfter?.items[1].review).toBeNull()

    const pendingAfter = client.getQueryData<FaceReviewPage>(faceReviewPassagesKey({ reviewed: false }))
    expect(pendingAfter?.items.map((item) => item.passageId)).toEqual(['p2'])
    expect(pendingAfter?.total).toBe(6)
  })

  it('corregir una revisión la reemplaza en el listado de revisados sin volver a leerlo', async () => {
    const { client, wrapper } = setup()
    const done = parseFaceReviewPage({ items: [JSON.parse(JSON.stringify(reviewed()))], total: 1, page: 1, limit: 25 }, { page: 1, limit: 25 })
    client.setQueryData(faceReviewPassagesKey({ reviewed: true }), done)
    apiMock.put.mockResolvedValueOnce({ data: reviewed('unknown') })
    apiMock.get.mockResolvedValue({ data: makeFaceReviewMetricsWire() })

    const { result } = renderHook(() => useReviewFacePassage(), { wrapper })
    await act(async () => {
      await result.current.mutateAsync({ passageId: 'p1', outcome: 'unknown' })
    })

    const after = client.getQueryData<FaceReviewPage>(faceReviewPassagesKey({ reviewed: true }))
    expect(after?.items[0].review?.outcome).toBe('unknown')
    expect(apiMock.get).not.toHaveBeenCalledWith('/biometrics/review/passages', expect.anything())
  })

  it('un listado de revisados que no tenía el paso se vuelve a leer', async () => {
    const { client, wrapper } = setup()
    apiMock.get.mockResolvedValueOnce({ data: pageWire([], 0) })
    const list = renderHook(() => useFaceReviewPassages({ reviewed: true }), { wrapper })
    await waitFor(() => expect(list.result.current.isSuccess).toBe(true))
    apiMock.put.mockResolvedValueOnce({ data: reviewed() })
    apiMock.get.mockResolvedValue({ data: { items: [JSON.parse(JSON.stringify(reviewed()))], total: 1, page: 1, limit: 25 } })

    const { result } = renderHook(() => useReviewFacePassage(), { wrapper })
    await act(async () => {
      await result.current.mutateAsync({ passageId: 'p1', outcome: 'confirmed', userId: 'u1' })
    })

    await waitFor(() => expect(client.getQueryData<FaceReviewPage>(faceReviewPassagesKey({ reviewed: true }))?.items).toHaveLength(1))
  })

  it('vuelve a leer las métricas montadas', async () => {
    const { wrapper } = setup()
    apiMock.get.mockResolvedValue({ data: makeFaceReviewMetricsWire() })
    const metrics = renderHook(() => useFaceReviewMetrics(), { wrapper })
    await waitFor(() => expect(metrics.result.current.isSuccess).toBe(true))
    expect(apiMock.get).toHaveBeenCalledTimes(1)
    apiMock.put.mockResolvedValueOnce({ data: reviewed() })

    const { result } = renderHook(() => useReviewFacePassage(), { wrapper })
    await act(async () => {
      await result.current.mutateAsync({ passageId: 'p1', outcome: 'confirmed', userId: 'u1' })
    })

    await waitFor(() => expect(apiMock.get).toHaveBeenCalledTimes(2))
  })

  it('un 404 deja el error y vuelve a leer el listado montado', async () => {
    const { wrapper } = setup()
    apiMock.get.mockResolvedValue({ data: pageWire(['p1'], 1) })
    const list = renderHook(() => useFaceReviewPassages({ reviewed: false }), { wrapper })
    await waitFor(() => expect(list.result.current.isSuccess).toBe(true))
    apiMock.put.mockRejectedValueOnce(http(404, {}))

    const { result } = renderHook(() => useReviewFacePassage(), { wrapper })
    await act(async () => {
      await result.current.mutateAsync({ passageId: 'p1', outcome: 'unknown' }).catch(() => undefined)
    })

    await waitFor(() => expect(result.current.error).toMatchObject({ status: 404 }))
    await waitFor(() => expect(apiMock.get).toHaveBeenCalledTimes(2))
  })
})
