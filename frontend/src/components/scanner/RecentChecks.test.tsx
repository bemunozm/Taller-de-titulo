import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RecentCheck } from '@/api/VisitAPI'
import { renderWithProviders } from '@/test/renderWithProviders'
import { RecentChecks } from './RecentChecks'

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }))

const visitApi = vi.hoisted(() => ({
  getMyRecentChecks: vi.fn<() => Promise<RecentCheck[]>>(),
}))
vi.mock('@/api/VisitAPI', () => visitApi)

function check(id: string, visitorName: string, kind: RecentCheck['kind'], hours: number, minutes: number): RecentCheck {
  return { id, visitId: `visit-${id}`, visitorName, kind, at: new Date(2026, 11, 5, hours, minutes).toISOString() }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('RecentChecks', () => {
  it('lista lo último que registró la cuenta: hora, nombre y si entró o salió', async () => {
    visitApi.getMyRecentChecks.mockResolvedValue([
      check('1', 'Ana Silva', 'check-in', 17, 52),
      check('2', 'Pedro Soto', 'check-out', 17, 31),
    ])

    renderWithProviders(<RecentChecks />)

    expect(await screen.findByText('Ana Silva')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'LO ÚLTIMO QUE REGISTRASTE' })).toBeInTheDocument()
    const items = screen.getAllByRole('listitem')
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent('17:52')
    expect(items[0]).toHaveTextContent('Ana Silva')
    expect(items[0]).toHaveTextContent('Entró')
    expect(items[1]).toHaveTextContent('17:31')
    expect(items[1]).toHaveTextContent('Pedro Soto')
    expect(items[1]).toHaveTextContent('Salió')
  })

  it('con "limit" recorta la lista', async () => {
    visitApi.getMyRecentChecks.mockResolvedValue([
      check('1', 'Ana Silva', 'check-in', 17, 52),
      check('2', 'Jorge Leiva', 'check-in', 17, 40),
      check('3', 'Pedro Soto', 'check-out', 17, 31),
    ])

    renderWithProviders(<RecentChecks limit={2} />)

    await screen.findByText('Ana Silva')
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    expect(screen.queryByText('Pedro Soto')).not.toBeInTheDocument()
  })

  it('mientras carga avisa a los lectores de pantalla', () => {
    visitApi.getMyRecentChecks.mockImplementation(() => new Promise<RecentCheck[]>(() => undefined))

    renderWithProviders(<RecentChecks />)

    expect(screen.getByRole('status')).toHaveTextContent('Cargando tus últimos registros')
  })

  it('sin registros lo dice con una frase, no con una lista vacía', async () => {
    visitApi.getMyRecentChecks.mockResolvedValue([])

    renderWithProviders(<RecentChecks />)

    expect(await screen.findByText('Todavía no registraste ninguna entrada ni salida.')).toBeInTheDocument()
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
  })

  it('si falla no se confunde con "sin registros" y deja reintentar', async () => {
    visitApi.getMyRecentChecks.mockRejectedValueOnce(new Error('boom'))
    const user = userEvent.setup()

    renderWithProviders(<RecentChecks />)

    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar tus últimos registros.')
    expect(screen.queryByText('Todavía no registraste ninguna entrada ni salida.')).not.toBeInTheDocument()

    visitApi.getMyRecentChecks.mockResolvedValueOnce([check('1', 'Ana Silva', 'check-in', 17, 52)])
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))

    await waitFor(() => expect(screen.getByText('Ana Silva')).toBeInTheDocument())
  })
})
