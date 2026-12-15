import { QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { createTestQueryClient } from '@/test/renderWithProviders'
import { TRACE_PAGE_SIZE, useTraceFeed } from './useTraceFeed'

interface Item {
  id: string
  at: string
}

const BASE = Date.UTC(2026, 11, 5, 18, 0, 0)
const item = (n: number): Item => ({ id: `i-${n}`, at: new Date(BASE - n * 60_000).toISOString() })
const getId = (row: Item) => row.id
const getTime = (row: Item) => row.at

/** Servidor simulado: lista de más reciente a más antigua, paginada por offset como la API real. */
function makeServer(initial: Item[]) {
  const state = { items: initial }
  const fetchPage = vi.fn(async (offset: number, limit: number) => ({
    items: state.items.slice(offset, offset + limit),
    total: state.items.length,
  }))
  return { state, fetchPage }
}

function renderFeed(fetchPage: (offset: number, limit: number) => Promise<{ items: Item[]; total: number }>, probeInterval: number | false = false) {
  const client = createTestQueryClient()
  const Wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return renderHook(() => useTraceFeed<Item>({ queryKey: ['feed'], fetchPage, getId, getTime, probeInterval }), { wrapper: Wrapper })
}

describe('useTraceFeed', () => {
  it('no repite filas cuando entran registros nuevos entre una página y la siguiente', async () => {
    const server = makeServer(Array.from({ length: 30 }, (_, index) => item(index + 1)))
    const { result } = renderFeed(server.fetchPage)
    await waitFor(() => expect(result.current.rows).toHaveLength(TRACE_PAGE_SIZE))

    // Entran 3 registros arriba: con offset 20, la página siguiente repite las últimas 3 filas de la primera.
    server.state.items = [item(-3), item(-2), item(-1), ...server.state.items]
    act(() => result.current.fetchMore())

    await waitFor(() => expect(server.fetchPage).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(result.current.isFetchingMore).toBe(false))
    const ids = result.current.rows.map(getId)
    expect(new Set(ids).size).toBe(ids.length)
    // Las 30 originales, cada una una sola vez (las 3 nuevas quedan fuera: se anuncian aparte).
    expect(ids).toHaveLength(30)
  })

  it('la revisión periódica pide una sola fila y avisa el número real aunque supere lo cargado', async () => {
    const server = makeServer(Array.from({ length: 25 }, (_, index) => item(index + 1)))
    const { result } = renderFeed(server.fetchPage, 40)
    await waitFor(() => expect(result.current.rows).toHaveLength(TRACE_PAGE_SIZE))
    expect(result.current.pendingCount).toBe(0)

    // Llegan 30 registros: más que las 20 filas cargadas.
    server.state.items = [...Array.from({ length: 30 }, (_, index) => item(-(index + 1))), ...server.state.items]

    await waitFor(() => expect(result.current.pendingCount).toBe(30))
    expect(result.current.rows).toHaveLength(TRACE_PAGE_SIZE)
    expect(result.current.rows[0].id).toBe('i-1')
    const calls = server.fetchPage.mock.calls
    expect(calls.filter(([offset, limit]) => offset === 0 && limit === TRACE_PAGE_SIZE)).toHaveLength(1)
    expect(calls.some(([offset, limit]) => offset === 0 && limit === 1)).toBe(true)
  })

  it('tocar el aviso trae lo nuevo una sola vez y lo muestra arriba', async () => {
    const server = makeServer(Array.from({ length: 5 }, (_, index) => item(index + 1)))
    const { result } = renderFeed(server.fetchPage, 40)
    await waitFor(() => expect(result.current.rows).toHaveLength(5))

    server.state.items = [item(-2), item(-1), ...server.state.items]
    await waitFor(() => expect(result.current.pendingCount).toBe(2))

    act(() => result.current.revealPending())

    await waitFor(() => expect(result.current.rows).toHaveLength(7))
    expect(result.current.rows[0].id).toBe('i--2')
    expect(result.current.pendingCount).toBe(0)
    expect(result.current.total).toBe(7)
  })
})
