import { QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeAuditRow } from '@/test/auditFixtures'
import { createTestQueryClient } from '@/test/renderWithProviders'
import { EMITTED_AUDIT_ACTIONS, EMITTED_AUDIT_MODULES } from '@/types/audit'
import { AUDIT_PAGE_SIZE, useAuditActions, useAuditAreas, useAuditEntry, useAuditFeed, useAuditPeople, useAuditStats } from './useAuditLogs'

const api = vi.hoisted(() => ({
  getAuditCatalog: vi.fn(),
  getAuditLogById: vi.fn(),
  getAuditLogs: vi.fn(),
  getAuditPeople: vi.fn(),
  getAuditStats: vi.fn(),
}))
vi.mock('@/api/AuditAPI', () => api)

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

describe('useAuditAreas y useAuditActions', () => {
  it('ofrecen solo lo que el servidor marca con emisor', async () => {
    api.getAuditCatalog.mockResolvedValue({
      kinds: [],
      modules: [{ module: 'CAMERAS', emitted: true }, { module: 'MEDIAMTX', emitted: false }],
      actions: [{ action: 'LOGIN', emitted: true }, { action: 'ROLE_ASSIGN', emitted: false }],
      entityTypes: [],
    })
    const areas = renderHook(() => useAuditAreas(), { wrapper: wrapperFor() })
    const actions = renderHook(() => useAuditActions(), { wrapper: wrapperFor() })
    await waitFor(() => expect(areas.result.current).toEqual(['CAMERAS']))
    await waitFor(() => expect(actions.result.current).toEqual(['LOGIN']))
  })

  it('sin catálogo (o con uno vacío) usan la lista conocida de lo que tiene emisor', async () => {
    api.getAuditCatalog.mockRejectedValue(new Error('sin red'))
    const areas = renderHook(() => useAuditAreas(), { wrapper: wrapperFor() })
    const actions = renderHook(() => useAuditActions(), { wrapper: wrapperFor() })
    expect(areas.result.current).toBe(EMITTED_AUDIT_MODULES)
    expect(actions.result.current).toBe(EMITTED_AUDIT_ACTIONS)
    expect(EMITTED_AUDIT_ACTIONS).toHaveLength(29)
    expect(EMITTED_AUDIT_MODULES).toHaveLength(15)
  })

  it('un catálogo sin ninguna opción con emisor también cae en la lista conocida', async () => {
    api.getAuditCatalog.mockResolvedValue({ kinds: [], modules: [{ module: 'MEDIAMTX', emitted: false }], actions: [], entityTypes: [] })
    const actions = renderHook(() => useAuditActions(), { wrapper: wrapperFor() })
    await waitFor(() => expect(api.getAuditCatalog).toHaveBeenCalled())
    expect(actions.result.current).toBe(EMITTED_AUDIT_ACTIONS)
  })
})

describe('useAuditStats', () => {
  it('pide los totales con los filtros y reparte la respuesta', async () => {
    api.getAuditStats.mockResolvedValue({ totalLogs: 5 })
    const { result } = renderHook(() => useAuditStats({ startDate: 'a' }, true), { wrapper: wrapperFor() })
    await waitFor(() => expect(result.current.data).toEqual({ totalLogs: 5 }))
    expect(api.getAuditStats).toHaveBeenCalledWith({ startDate: 'a' })
  })

  it('no pide nada mientras el período no sea válido', () => {
    renderHook(() => useAuditStats({}, false), { wrapper: wrapperFor() })
    expect(api.getAuditStats).not.toHaveBeenCalled()
  })

  it('un error no se reintenta: la vista lo muestra enseguida', async () => {
    api.getAuditStats.mockRejectedValue(new Error('falla'))
    const { result } = renderHook(() => useAuditStats({}, true), { wrapper: wrapperFor() })
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(api.getAuditStats).toHaveBeenCalledTimes(1)
  })
})

describe('useAuditPeople', () => {
  it('sin rango no consulta; con rango pide las personas', async () => {
    renderHook(() => useAuditPeople(null), { wrapper: wrapperFor() })
    expect(api.getAuditPeople).not.toHaveBeenCalled()
    api.getAuditPeople.mockResolvedValue([{ id: 'u1', name: 'Carla Rojas' }])
    const { result } = renderHook(() => useAuditPeople({ startDate: 'a', endDate: 'b' }), { wrapper: wrapperFor() })
    await waitFor(() => expect(result.current.data).toEqual([{ id: 'u1', name: 'Carla Rojas' }]))
    expect(api.getAuditPeople).toHaveBeenCalledWith({ startDate: 'a', endDate: 'b' })
  })
})

describe('useAuditEntry', () => {
  it('con la fila ya cargada en la lista no vuelve a pedirla', () => {
    renderHook(() => useAuditEntry('id-1', makeAuditRow({ id: 'id-1' })), { wrapper: wrapperFor() })
    expect(api.getAuditLogById).not.toHaveBeenCalled()
  })

  it('sin id no consulta; con un id que la lista no trae (enlace directo) la pide', async () => {
    renderHook(() => useAuditEntry(null, undefined), { wrapper: wrapperFor() })
    expect(api.getAuditLogById).not.toHaveBeenCalled()
    api.getAuditLogById.mockResolvedValue(null)
    const { result } = renderHook(() => useAuditEntry('id-9', undefined), { wrapper: wrapperFor() })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(api.getAuditLogById).toHaveBeenCalledWith('id-9')
    expect(result.current.data).toBeNull()
  })
})

describe('useAuditFeed', () => {
  it('pide la página por número según la posición, de a ' + AUDIT_PAGE_SIZE, async () => {
    const rows = Array.from({ length: 3 }, (_, index) => makeAuditRow({ createdAt: `2026-12-08T18:0${index}:00.000Z` }))
    api.getAuditLogs.mockResolvedValue({ data: rows, meta: { total: 3, page: 1, limit: AUDIT_PAGE_SIZE, totalPages: 1 } })
    const { result } = renderHook(() => useAuditFeed({ query: { kind: 'gate' }, enabled: true, watch: false }), { wrapper: wrapperFor() })
    await waitFor(() => expect(result.current.rows).toHaveLength(3))
    expect(api.getAuditLogs).toHaveBeenCalledWith({ kind: 'gate', page: 1, limit: AUDIT_PAGE_SIZE })
    expect(result.current.total).toBe(3)
    expect(result.current.hasMore).toBe(false)
  })

  it('deshabilitada (período inválido) no consulta', () => {
    renderHook(() => useAuditFeed({ query: {}, enabled: false, watch: false }), { wrapper: wrapperFor() })
    expect(api.getAuditLogs).not.toHaveBeenCalled()
  })
})
