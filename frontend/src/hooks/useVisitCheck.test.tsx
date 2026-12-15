import { QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestQueryClient } from '@/test/renderWithProviders'
import type { Visit } from '@/types/index'
import { useVisitCheck } from './useVisitCheck'

const visitApi = vi.hoisted(() => ({
  checkInVisit: vi.fn<(id: string) => Promise<Visit>>(),
  checkOutVisit: vi.fn<(id: string) => Promise<Visit>>(),
}))
vi.mock('@/api/VisitAPI', () => visitApi)

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

function makeVisit(id: string, visitorName: string): Visit {
  return {
    id,
    type: 'pedestrian',
    status: 'pending',
    visitorName,
    usedCount: 0,
    maxUses: 1,
    qrCode: null,
    validFrom: new Date(2026, 11, 5, 17, 0),
    validUntil: new Date(2026, 11, 5, 23, 0),
    createdAt: new Date(2026, 11, 4, 21, 0),
    updatedAt: new Date(2026, 11, 4, 21, 0),
  }
}

const ANA = makeVisit('aaaaaaaa-aaaa-4aaa-8aaa-000000000001', 'Ana Díaz')
const PEDRO = makeVisit('aaaaaaaa-aaaa-4aaa-8aaa-000000000002', 'Pedro Soto')

interface Deferred {
  promise: Promise<Visit>
  resolve: (visit: Visit) => void
  reject: (error: Error) => void
}

function defer(): Deferred {
  let resolve: Deferred['resolve'] = () => undefined
  let reject: Deferred['reject'] = () => undefined
  const promise = new Promise<Visit>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function renderCheck() {
  const queryClient = createTestQueryClient()
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  return { ...renderHook(() => useVisitCheck(), { wrapper }), invalidate }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('useVisitCheck', () => {
  it('un doble envío de la misma visita hace una sola petición', async () => {
    const pending = defer()
    visitApi.checkInVisit.mockReturnValue(pending.promise)
    const { result } = renderCheck()

    let first: Promise<void> = Promise.resolve()
    let second: Promise<void> = Promise.resolve()
    act(() => {
      first = result.current.run('check-in', ANA)
      second = result.current.run('check-in', ANA)
    })

    await waitFor(() => expect(visitApi.checkInVisit).toHaveBeenCalledTimes(1))
    await act(async () => {
      await second
    })
    expect(visitApi.checkInVisit).toHaveBeenCalledTimes(1)
    expect(result.current.isBusy(ANA.id)).toBe(true)

    await act(async () => {
      pending.resolve(ANA)
      await Promise.all([first, second])
    })

    expect(visitApi.checkInVisit).toHaveBeenCalledTimes(1)
    expect(toastMock.success).toHaveBeenCalledTimes(1)
    expect(toastMock.success).toHaveBeenCalledWith('Entrada registrada: Ana Díaz')
    expect(result.current.isBusy(ANA.id)).toBe(false)
  })

  it('panel y fila a la vez (entrada y salida de la misma visita): la segunda se ignora', async () => {
    const pending = defer()
    visitApi.checkInVisit.mockReturnValue(pending.promise)
    const { result } = renderCheck()

    let first: Promise<void> = Promise.resolve()
    act(() => {
      first = result.current.run('check-in', ANA)
    })
    await act(async () => {
      await result.current.run('check-out', ANA)
    })

    expect(visitApi.checkOutVisit).not.toHaveBeenCalled()

    await act(async () => {
      pending.resolve(ANA)
      await first
    })
  })

  it('dos visitas simultáneas quedan ambas ocupadas y se liberan por separado', async () => {
    const forAna = defer()
    const forPedro = defer()
    visitApi.checkInVisit.mockImplementation((id) => (id === ANA.id ? forAna.promise : forPedro.promise))
    const { result } = renderCheck()

    let anaRun: Promise<void> = Promise.resolve()
    let pedroRun: Promise<void> = Promise.resolve()
    act(() => {
      anaRun = result.current.run('check-in', ANA)
      pedroRun = result.current.run('check-in', PEDRO)
    })

    await waitFor(() => expect(visitApi.checkInVisit).toHaveBeenCalledTimes(2))
    expect(result.current.isBusy(ANA.id)).toBe(true)
    expect(result.current.isBusy(PEDRO.id)).toBe(true)

    await act(async () => {
      forAna.resolve(ANA)
      await anaRun
    })

    expect(result.current.isBusy(ANA.id)).toBe(false)
    expect(result.current.isBusy(PEDRO.id)).toBe(true)

    await act(async () => {
      forPedro.resolve(PEDRO)
      await pedroRun
    })

    expect(result.current.isBusy(PEDRO.id)).toBe(false)
    expect(toastMock.success).toHaveBeenCalledWith('Entrada registrada: Ana Díaz')
    expect(toastMock.success).toHaveBeenCalledWith('Entrada registrada: Pedro Soto')
  })

  it('un error 409 muestra el mensaje del servidor, refresca la lista y libera la visita', async () => {
    visitApi.checkInVisit.mockRejectedValue(new Error('No se puede registrar la entrada: la visita está cancelada'))
    const { result, invalidate } = renderCheck()

    await act(async () => {
      await result.current.run('check-in', ANA)
    })

    expect(toastMock.error).toHaveBeenCalledWith('No se puede registrar la entrada: la visita está cancelada')
    expect(toastMock.success).not.toHaveBeenCalled()
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['visits'] }))
    expect(result.current.isBusy(ANA.id)).toBe(false)
  })

  it('tras un error la misma visita puede volver a intentarse', async () => {
    visitApi.checkOutVisit.mockRejectedValueOnce(new Error('')).mockResolvedValueOnce(ANA)
    const { result } = renderCheck()

    await act(async () => {
      await result.current.run('check-out', ANA)
    })
    expect(toastMock.error).toHaveBeenCalledWith('No se pudo registrar la salida. Inténtalo de nuevo.')

    await act(async () => {
      await result.current.run('check-out', ANA)
    })

    expect(visitApi.checkOutVisit).toHaveBeenCalledTimes(2)
    expect(toastMock.success).toHaveBeenCalledWith('Salida registrada: Ana Díaz')
  })
})
