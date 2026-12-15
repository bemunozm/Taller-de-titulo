import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  makeFaceReviewDecisionWire,
  makeFaceReviewItemWire,
  makeFaceReviewMetricsWire,
  makeFaceReviewPersonWire,
  makeFaceReviewProposalWire,
  makeHiddenFaceReviewItemWire,
} from '@/test/faceReviewFixtures'
import { parseFaceReviewPage } from '@/types/faceReview'
import type { FaceReviewPage } from '@/types/faceReview'
import {
  FACE_DUPLICATES_STALE_MS,
  FACE_REVIEW_KEY,
  FACE_REVIEW_STALE_MS,
  faceDuplicatesKey,
  faceReviewMetricsKey,
  faceReviewPassagesKey,
  faceReviewPeopleKey,
  useFaceDuplicates,
  useFaceReviewMetrics,
  useFaceReviewPassages,
  useFaceReviewPeople,
  useReviewFacePassage,
  useRevealFaceProposal,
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

  it('las métricas a ciegas tienen su propia clave; blind=false es lo mismo que no pedirlo', () => {
    expect(faceReviewMetricsKey({ blind: true })).not.toEqual(faceReviewMetricsKey())
    expect(faceReviewMetricsKey({ blind: false })).toEqual(faceReviewMetricsKey())
    expect(faceReviewMetricsKey({ blind: true, from: 'x' })).not.toEqual(faceReviewMetricsKey({ blind: true }))
  })

  it('reason y cameraId: reason no cuenta sin reviewed=true, cameraId sí', () => {
    expect(faceReviewPassagesKey({ reviewed: false, reason: 'low_score' })).toEqual(faceReviewPassagesKey({ reviewed: false }))
    expect(faceReviewPassagesKey({ reason: 'low_score' })).toEqual(faceReviewPassagesKey({}))
    expect(faceReviewPassagesKey({ reviewed: true, reason: 'low_score' })).not.toEqual(faceReviewPassagesKey({ reviewed: true }))
    expect(faceReviewPassagesKey({ cameraId: 'cam-1' })).not.toEqual(faceReviewPassagesKey({}))
  })

  it('el buscador cuelga de la misma raíz y distingue término, límite y condominio', () => {
    expect(faceReviewPeopleKey('ana')[0]).toBe('face-review')
    expect(faceReviewPeopleKey('ana')).not.toEqual(faceReviewPeopleKey('ana b'))
    expect(faceReviewPeopleKey('ana', 5)).not.toEqual(faceReviewPeopleKey('ana'))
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

describe('frescura y foco (cada lectura deja un READ en la auditoría)', () => {
  const observerOptions = (client: QueryClient, key: readonly unknown[]) => client.getQueryCache().find({ queryKey: key })?.observers[0]?.options

  it('listado y métricas: staleTime 30 s y sin refetch al volver el foco ni al remontar', async () => {
    apiMock.get.mockResolvedValueOnce({ data: pageWire(['p1'], 1) })
    apiMock.get.mockResolvedValueOnce({ data: makeFaceReviewMetricsWire() })
    const { client, wrapper } = setup()

    const list = renderHook(() => useFaceReviewPassages({ reviewed: false }), { wrapper })
    const metrics = renderHook(() => useFaceReviewMetrics(), { wrapper })
    await waitFor(() => expect(list.result.current.data).toBeDefined())
    await waitFor(() => expect(metrics.result.current.data).toBeDefined())

    expect(FACE_REVIEW_STALE_MS).toBe(30_000)
    expect(observerOptions(client, faceReviewPassagesKey({ reviewed: false }))).toMatchObject({ staleTime: 30_000, refetchOnWindowFocus: false })
    expect(observerOptions(client, faceReviewMetricsKey())).toMatchObject({ staleTime: 30_000, refetchOnWindowFocus: false })

    act(() => {
      focusManager.setFocused(false)
      focusManager.setFocused(true)
    })
    list.unmount()
    renderHook(() => useFaceReviewPassages({ reviewed: false }), { wrapper })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(apiMock.get).toHaveBeenCalledTimes(2)
    focusManager.setFocused(undefined)
  })

  it('duplicados: staleTime de 5 min y sin refetch al volver el foco', async () => {
    apiMock.get.mockResolvedValueOnce({ data: { items: [], minSimilarity: 0.55, peopleCompared: 3 } })
    const { client, wrapper } = setup()

    const duplicates = renderHook(() => useFaceDuplicates({ minSimilarity: 0.55 }), { wrapper })
    await waitFor(() => expect(duplicates.result.current.data).toBeDefined())

    expect(FACE_DUPLICATES_STALE_MS).toBe(300_000)
    expect(observerOptions(client, faceDuplicatesKey(0.55))).toMatchObject({ staleTime: 300_000, refetchOnWindowFocus: false })
    act(() => {
      focusManager.setFocused(false)
      focusManager.setFocused(true)
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(apiMock.get).toHaveBeenCalledTimes(1)
    focusManager.setFocused(undefined)
  })

  it('la vista puede pasar opciones (enabled, staleTime, refetchOnWindowFocus); un boolean sigue valiendo como enabled', async () => {
    const { client, wrapper } = setup()
    renderHook(() => useFaceReviewPassages({}, { enabled: false }), { wrapper })
    renderHook(() => useFaceReviewMetrics({}, { enabled: false }), { wrapper })
    renderHook(() => useFaceDuplicates({}, { enabled: false }), { wrapper })
    expect(apiMock.get).not.toHaveBeenCalled()

    apiMock.get.mockResolvedValueOnce({ data: makeFaceReviewMetricsWire() })
    const { result } = renderHook(() => useFaceReviewMetrics({ from: '2026-12-01T00:00:00Z' }, { staleTime: 1_000, refetchOnWindowFocus: true }), { wrapper })
    await waitFor(() => expect(result.current.data).toBeDefined())
    expect(observerOptions(client, faceReviewMetricsKey({ from: '2026-12-01T00:00:00Z' }))).toMatchObject({ staleTime: 1_000, refetchOnWindowFocus: true, enabled: true })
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

  it('revisar un paso pendiente baja pendingCount en todos los listados cargados', async () => {
    const { client, wrapper } = setup()
    const withPending = (ids: string[], total: number, pendingCount: number) => parseFaceReviewPage({ ...pageWire(ids, total), pendingCount }, { page: 1, limit: 25 })
    client.setQueryData(faceReviewPassagesKey({}), withPending(['p1', 'p2'], 2, 9))
    client.setQueryData(faceReviewPassagesKey({ reviewed: false }), withPending(['p1', 'p2'], 9, 9))
    client.setQueryData(faceReviewPassagesKey({ reviewed: false, cameraId: 'cam-2' }), withPending(['p3'], 1, 9))
    apiMock.put.mockResolvedValueOnce({ data: reviewed() })
    apiMock.get.mockResolvedValue({ data: makeFaceReviewMetricsWire() })

    const { result } = renderHook(() => useReviewFacePassage(), { wrapper })
    await act(async () => {
      await result.current.mutateAsync({ passageId: 'p1', outcome: 'confirmed', userId: 'u1' })
    })

    expect(client.getQueryData<FaceReviewPage>(faceReviewPassagesKey({}))?.pendingCount).toBe(8)
    const pending = client.getQueryData<FaceReviewPage>(faceReviewPassagesKey({ reviewed: false }))
    expect(pending?.pendingCount).toBe(8)
    expect(pending?.total).toBe(8)
    // Otro listado de pendientes sin ese paso: su pendingCount también baja (es global del condominio).
    expect(client.getQueryData<FaceReviewPage>(faceReviewPassagesKey({ reviewed: false, cameraId: 'cam-2' }))?.pendingCount).toBe(8)
  })

  it('corregir un paso ya revisado NO baja pendingCount', async () => {
    const { client, wrapper } = setup()
    const done = parseFaceReviewPage(
      { items: [JSON.parse(JSON.stringify(reviewed()))], total: 1, page: 1, limit: 25, pendingCount: 4 },
      { page: 1, limit: 25 },
    )
    client.setQueryData(faceReviewPassagesKey({ reviewed: true }), done)
    apiMock.put.mockResolvedValueOnce({ data: reviewed('unknown') })
    apiMock.get.mockResolvedValue({ data: makeFaceReviewMetricsWire() })

    const { result } = renderHook(() => useReviewFacePassage(), { wrapper })
    await act(async () => {
      await result.current.mutateAsync({ passageId: 'p1', outcome: 'unknown' })
    })

    expect(client.getQueryData<FaceReviewPage>(faceReviewPassagesKey({ reviewed: true }))?.pendingCount).toBe(4)
  })

  it('pendingCount null (backend anterior) se queda en null y 0 no baja de 0', async () => {
    const { client, wrapper } = setup()
    client.setQueryData(faceReviewPassagesKey({}), parseFaceReviewPage(pageWire(['p1'], 1), { page: 1, limit: 25 }))
    client.setQueryData(faceReviewPassagesKey({ reviewed: false }), parseFaceReviewPage({ ...pageWire(['p1'], 1), pendingCount: 0 }, { page: 1, limit: 25 }))
    apiMock.put.mockResolvedValueOnce({ data: reviewed() })
    apiMock.get.mockResolvedValue({ data: makeFaceReviewMetricsWire() })

    const { result } = renderHook(() => useReviewFacePassage(), { wrapper })
    await act(async () => {
      await result.current.mutateAsync({ passageId: 'p1', outcome: 'confirmed', userId: 'u1' })
    })

    expect(client.getQueryData<FaceReviewPage>(faceReviewPassagesKey({}))?.pendingCount).toBeNull()
    expect(client.getQueryData<FaceReviewPage>(faceReviewPassagesKey({ reviewed: false }))?.pendingCount).toBe(0)
  })

  it('la revisión deja el paso con la propuesta revelada y proposalSeen en el listado', async () => {
    const { client, wrapper } = setup()
    client.setQueryData(faceReviewPassagesKey({}), parseFaceReviewPage({ items: [makeHiddenFaceReviewItemWire()], total: 1, pendingCount: 1 }, { page: 1, limit: 25 }))
    apiMock.put.mockResolvedValueOnce({ data: makeFaceReviewItemWire({ review: makeFaceReviewDecisionWire({ proposalSeen: false }) }) })
    apiMock.get.mockResolvedValue({ data: makeFaceReviewMetricsWire() })

    const { result } = renderHook(() => useReviewFacePassage(), { wrapper })
    await act(async () => {
      await result.current.mutateAsync({ passageId: 'p1', outcome: 'confirmed', userId: 'u1' })
    })

    const [item] = client.getQueryData<FaceReviewPage>(faceReviewPassagesKey({}))!.items
    expect(item.identification).toMatchObject({ proposalHidden: false, matched: { id: 'u1', name: 'Ana Pérez' } })
    expect(item.review).toMatchObject({ outcome: 'confirmed', proposalSeen: false })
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

describe('useRevealFaceProposal', () => {
  const hiddenPage = (ids: string[], pendingCount = ids.length) =>
    parseFaceReviewPage({ items: ids.map((id) => makeHiddenFaceReviewItemWire({ passageId: id })), total: ids.length, page: 1, limit: 25, pendingCount }, { page: 1, limit: 25 })

  it('no pide nada al montarse, al volver el foco ni al invalidar: solo al llamar a mutate', async () => {
    const { client, wrapper } = setup()
    client.setQueryData(faceReviewPassagesKey({ reviewed: false }), hiddenPage(['p1']))
    const { result } = renderHook(() => useRevealFaceProposal(), { wrapper })

    // Ni montar el hook, ni invalidar la raíz, ni un evento de foco/red lo disparan.
    await act(async () => {
      await client.invalidateQueries({ queryKey: FACE_REVIEW_KEY })
      window.dispatchEvent(new Event('focus'))
      window.dispatchEvent(new Event('online'))
    })

    expect(apiMock.get).not.toHaveBeenCalled()
    expect(result.current.isIdle).toBe(true)
    expect(result.current.data).toBeUndefined()
  })

  it('al revelar pide la propuesta del paso y la deja visible en los listados cargados', async () => {
    const { client, wrapper } = setup()
    client.setQueryData(faceReviewPassagesKey({ reviewed: false }), hiddenPage(['p1', 'p2']))
    client.setQueryData(faceReviewPassagesKey({}), hiddenPage(['p1']))
    client.setQueryData(faceReviewPassagesKey({ reviewed: false, cameraId: 'cam-2' }), hiddenPage(['p9']))
    apiMock.get.mockResolvedValueOnce({ data: makeFaceReviewProposalWire({ passageId: 'p1', matched: { id: 'u7', name: 'Beto' }, score: 0.55, margin: 0.1, votes: 3, frames: 6, reason: 'identified' }) })

    const { result } = renderHook(() => useRevealFaceProposal(), { wrapper })
    let proposal: Awaited<ReturnType<typeof result.current.mutateAsync>> | undefined
    await act(async () => {
      proposal = await result.current.mutateAsync({ passageId: 'p1' })
    })

    expect(apiMock.get).toHaveBeenCalledTimes(1)
    expect(apiMock.get.mock.calls[0][0]).toBe('/biometrics/review/passages/p1/proposal')
    expect(proposal).toMatchObject({ passageId: 'p1', matched: { id: 'u7', name: 'Beto' }, votes: 3 })

    const pending = client.getQueryData<FaceReviewPage>(faceReviewPassagesKey({ reviewed: false }))!
    expect(pending.items[0].identification).toMatchObject({ proposalHidden: false, matched: { id: 'u7', name: 'Beto' }, score: 0.55, margin: 0.1, votes: 3, frames: 6, reason: 'identified' })
    // El otro paso sigue oculto.
    expect(pending.items[1].identification).toMatchObject({ proposalHidden: true, matched: null, reason: null })
    // También en el listado sin filtro; el listado de otra cámara no tenía ese paso y no cambia.
    expect(client.getQueryData<FaceReviewPage>(faceReviewPassagesKey({}))!.items[0].identification.proposalHidden).toBe(false)
    expect(client.getQueryData<FaceReviewPage>(faceReviewPassagesKey({ reviewed: false, cameraId: 'cam-2' }))!.items[0].identification.proposalHidden).toBe(true)
    // Revelar no es revisar: sigue pendiente y el conteo no cambia.
    expect(pending.items[0].review).toBeNull()
    expect(pending.pendingCount).toBe(2)
  })

  it('una propuesta sin nadie (el sistema no identificó) queda como tal, ya no oculta', async () => {
    const { client, wrapper } = setup()
    client.setQueryData(faceReviewPassagesKey({ reviewed: false }), hiddenPage(['p1']))
    apiMock.get.mockResolvedValueOnce({ data: makeFaceReviewProposalWire({ matched: null, score: 0.2, margin: null, reason: 'low_score' }) })

    const { result } = renderHook(() => useRevealFaceProposal(), { wrapper })
    await act(async () => {
      await result.current.mutateAsync({ passageId: 'p1' })
    })

    const [item] = client.getQueryData<FaceReviewPage>(faceReviewPassagesKey({ reviewed: false }))!.items
    expect(item.identification).toMatchObject({ proposalHidden: false, matched: null, reason: 'low_score', score: 0.2 })
  })

  it('pasa organizationId por query', async () => {
    const { wrapper } = setup()
    apiMock.get.mockResolvedValueOnce({ data: makeFaceReviewProposalWire() })
    const { result } = renderHook(() => useRevealFaceProposal(), { wrapper })
    await act(async () => {
      await result.current.mutateAsync({ passageId: 'p1', organizationId: '7c9e6679-7425-40de-944b-e07fc1f90ae7' })
    })
    expect(apiMock.get.mock.calls[0][1].params).toEqual({ organizationId: '7c9e6679-7425-40de-944b-e07fc1f90ae7' })
  })

  it('un error no toca la caché: el paso sigue oculto, y un 404 vuelve a leer el listado montado', async () => {
    const { client, wrapper } = setup()
    apiMock.get.mockResolvedValue({ data: { items: [makeHiddenFaceReviewItemWire()], total: 1, page: 1, limit: 25, pendingCount: 1 } })
    const list = renderHook(() => useFaceReviewPassages({ reviewed: false }), { wrapper })
    await waitFor(() => expect(list.result.current.isSuccess).toBe(true))
    expect(apiMock.get).toHaveBeenCalledTimes(1)

    apiMock.get.mockRejectedValueOnce(http(500, {}))
    const { result } = renderHook(() => useRevealFaceProposal(), { wrapper })
    await act(async () => {
      await result.current.mutateAsync({ passageId: 'p1' }).catch(() => undefined)
    })
    await waitFor(() => expect(result.current.error).toMatchObject({ status: 500 }))
    expect(client.getQueryData<FaceReviewPage>(faceReviewPassagesKey({ reviewed: false }))!.items[0].identification.proposalHidden).toBe(true)
    expect(apiMock.get).toHaveBeenCalledTimes(2)

    apiMock.get.mockRejectedValueOnce(http(404, {}))
    await act(async () => {
      await result.current.mutateAsync({ passageId: 'p1' }).catch(() => undefined)
    })
    await waitFor(() => expect(result.current.error).toMatchObject({ status: 404 }))
    await waitFor(() => expect(apiMock.get).toHaveBeenCalledTimes(4))
  })
})

describe('useFaceReviewPeople', () => {
  it('con menos de 2 caracteres no consulta ni devuelve datos', async () => {
    const { wrapper } = setup()
    const { result, rerender } = renderHook(({ term }) => useFaceReviewPeople(term), { wrapper, initialProps: { term: '' } })
    rerender({ term: 'a' })
    rerender({ term: '  a ' })
    expect(apiMock.get).not.toHaveBeenCalled()
    expect(result.current.data).toBeUndefined()
    expect(result.current.fetchStatus).toBe('idle')
  })

  it('con 2 o más caracteres consulta con el término recortado y parsea', async () => {
    const { wrapper } = setup()
    apiMock.get.mockResolvedValueOnce({ data: { items: [makeFaceReviewPersonWire()] } })

    const { result } = renderHook(() => useFaceReviewPeople('  an ', { limit: 5, organizationId: '7c9e6679-7425-40de-944b-e07fc1f90ae7' }), { wrapper })

    await waitFor(() => expect(result.current.data?.items).toHaveLength(1))
    expect(apiMock.get).toHaveBeenCalledWith('/biometrics/review/people', {
      params: { search: 'an', limit: 5, organizationId: '7c9e6679-7425-40de-944b-e07fc1f90ae7' },
      signal: expect.any(AbortSignal),
    })
    expect(result.current.data?.items[0]).toMatchObject({ userId: 'u1', unit: { identifier: '12' } })
  })

  it('con enabled=false no consulta aunque el término alcance', () => {
    const { wrapper } = setup()
    renderHook(() => useFaceReviewPeople('ana', { enabled: false }), { wrapper })
    expect(apiMock.get).not.toHaveBeenCalled()
  })

  it('conserva la lista anterior mientras llega la del nuevo término, y la suelta si el término deja de alcanzar', async () => {
    const { wrapper } = setup()
    apiMock.get.mockResolvedValueOnce({ data: { items: [makeFaceReviewPersonWire({ name: 'Ana' })] } })
    const { result, rerender } = renderHook(({ term }) => useFaceReviewPeople(term), { wrapper, initialProps: { term: 'an' } })
    await waitFor(() => expect(result.current.data?.items[0].name).toBe('Ana'))

    let release: (value: unknown) => void = () => undefined
    apiMock.get.mockReturnValueOnce(new Promise((resolve) => (release = resolve)))
    rerender({ term: 'ana' })
    expect(result.current.data?.items[0].name).toBe('Ana')
    expect(result.current.isPlaceholderData).toBe(true)
    await act(async () => release({ data: { items: [makeFaceReviewPersonWire({ name: 'Ana Pérez' })] } }))
    await waitFor(() => expect(result.current.data?.items[0].name).toBe('Ana Pérez'))
    expect(result.current.isPlaceholderData).toBe(false)

    rerender({ term: 'a' })
    expect(result.current.data).toBeUndefined()
  })

  it('un error queda como error', async () => {
    const { wrapper } = setup()
    apiMock.get.mockRejectedValueOnce(http(403, {}))
    const { result } = renderHook(() => useFaceReviewPeople('ana'), { wrapper })
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.error).toMatchObject({ status: 403 })
  })
})
