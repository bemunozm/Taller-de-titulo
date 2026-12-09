import { QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeLogRow } from '@/test/auditFixtures'
import { createTestQueryClient } from '@/test/renderWithProviders'
import { LOGS_PAGE_SIZE, useSameOperation, useSystemLogDetail, useSystemLogFeed, useSystemLogStats } from './useSystemLogs'

const api = vi.hoisted(() => ({
  getLogsByCorrelationId: vi.fn(),
  getSystemLogById: vi.fn(),
  getSystemLogs: vi.fn(),
  getSystemLogStats: vi.fn(),
}))
vi.mock('@/api/LogsAPI', () => api)

/** Un cliente propio por prueba, estable entre renders (un `rerender` no debe vaciar la caché). */
function wrapperFor() {
  const client = createTestQueryClient()
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('useSystemLogFeed', () => {
  it('pide los registros por página, de a ' + LOGS_PAGE_SIZE + ', con los filtros (nivel con varios valores incluido)', async () => {
    const rows = [makeLogRow({ level: 'FATAL' }), makeLogRow({ level: 'ERROR' })]
    api.getSystemLogs.mockResolvedValue({ data: rows, meta: { total: 2, page: 1, limit: LOGS_PAGE_SIZE, totalPages: 1 } })
    const { result } = renderHook(() => useSystemLogFeed({ query: { level: 'ERROR,FATAL' }, enabled: true, watch: false }), { wrapper: wrapperFor() })
    await waitFor(() => expect(result.current.rows).toHaveLength(2))
    expect(api.getSystemLogs).toHaveBeenCalledWith({ level: 'ERROR,FATAL', page: 1, limit: LOGS_PAGE_SIZE })
    expect(result.current.total).toBe(2)
  })

  it('un error de la lista se informa sin reintentar sin fin', async () => {
    api.getSystemLogs.mockRejectedValue(new Error('falla'))
    const { result } = renderHook(() => useSystemLogFeed({ query: {}, enabled: true, watch: false }), { wrapper: wrapperFor() })
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.error?.message).toBe('falla')
  })

  it('deshabilitada no consulta', () => {
    renderHook(() => useSystemLogFeed({ query: {}, enabled: false, watch: false }), { wrapper: wrapperFor() })
    expect(api.getSystemLogs).not.toHaveBeenCalled()
  })
})

describe('useSystemLogStats', () => {
  it('pide el resumen del rango y no lo hace con el período inválido', async () => {
    api.getSystemLogStats.mockResolvedValue({ totalLogs: 9 })
    const { result } = renderHook(() => useSystemLogStats({ startDate: 'a', endDate: 'b' }, true), { wrapper: wrapperFor() })
    await waitFor(() => expect(result.current.data).toEqual({ totalLogs: 9 }))
    expect(api.getSystemLogStats).toHaveBeenCalledWith({ startDate: 'a', endDate: 'b' })
    api.getSystemLogStats.mockClear()
    renderHook(() => useSystemLogStats({}, false), { wrapper: wrapperFor() })
    expect(api.getSystemLogStats).not.toHaveBeenCalled()
  })
})

describe('useSystemLogDetail', () => {
  it('sin id no consulta; con id trae el registro completo', async () => {
    renderHook(() => useSystemLogDetail(null), { wrapper: wrapperFor() })
    expect(api.getSystemLogById).not.toHaveBeenCalled()
    api.getSystemLogById.mockResolvedValue({ id: 'x', stackTrace: 'Error' })
    const { result } = renderHook(() => useSystemLogDetail('x'), { wrapper: wrapperFor() })
    await waitFor(() => expect(result.current.data).toEqual({ id: 'x', stackTrace: 'Error' }))
  })
})

describe('useSameOperation', () => {
  it('sin identificador de seguimiento (o vacío) no consulta', () => {
    renderHook(() => useSameOperation(null), { wrapper: wrapperFor() })
    renderHook(() => useSameOperation(''), { wrapper: wrapperFor() })
    expect(api.getLogsByCorrelationId).not.toHaveBeenCalled()
  })

  it('con identificador trae los demás registros de la operación', async () => {
    api.getLogsByCorrelationId.mockResolvedValue([makeLogRow()])
    const { result } = renderHook(() => useSameOperation('op-1'), { wrapper: wrapperFor() })
    await waitFor(() => expect(result.current.data).toHaveLength(1))
    expect(api.getLogsByCorrelationId).toHaveBeenCalledWith('op-1')
  })
})
