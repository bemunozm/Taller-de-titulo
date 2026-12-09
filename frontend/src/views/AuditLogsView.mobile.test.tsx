import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeAuditRow } from '@/test/auditFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import { routeGet } from '@/test/traceFixtures'
import { AuditLogsView } from './AuditLogsView'

const http = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: http }))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: () => true, hasAnyPermission: () => true, isSuperAdmin: false }),
}))

const ROW = makeAuditRow({
  createdAt: new Date().toISOString(),
  oldValue: { id: 'c', enableLpr: false },
  newValue: { id: 'c', enableLpr: true },
})

/** Celular: ninguna media query de escritorio coincide. */
function stubMobile() {
  vi.stubGlobal(
    'matchMedia',
    (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }),
  )
}

beforeEach(() => {
  stubMobile()
  http.get.mockImplementation(
    routeGet([
      ['/audit', () => ({ data: [ROW], meta: { total: 1, page: 1, limit: 40, totalPages: 1 } })],
      ['/audit/stats', () => ({ totalLogs: 312, people: 9, manualOpenings: 14, failedLogins: null, moduleStats: [], topUsers: [] })],
      ['/audit/people', () => [{ id: 'user-1', name: 'Carla Rojas' }]],
      ['/audit/catalog', () => ({ kinds: [], modules: [], actions: [], entityTypes: [] })],
    ]),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function renderView(route = '/settings/audit') {
  return renderWithProviders(
    <Routes>
      <Route path="/settings/audit" element={<AuditLogsView />} />
    </Routes>,
    { route },
  )
}

describe('AuditLogsView en celular', () => {
  it('los filtros viven en una hoja con los mismos controles, y el punto avisa que hay filtros activos', async () => {
    renderView('/settings/audit?kind=gate')
    await screen.findByText('Mostrando 1 de 1')
    const button = screen.getByRole('button', { name: 'Filtros' })
    expect(button.querySelector('span[aria-hidden="true"].bg-accent')).not.toBeNull()
    await userEvent.click(button)
    const sheet = await screen.findByRole('dialog')
    expect(within(sheet).getByRole('combobox', { name: 'Persona' })).toBeInTheDocument()
    expect(within(sheet).getByRole('combobox', { name: 'Área' })).toBeInTheDocument()
    expect(within(sheet).getByRole('combobox', { name: 'Acción' })).toBeInTheDocument()
    expect(within(sheet).getByRole('group', { name: 'Tipo de registro' })).toBeInTheDocument()
    expect(within(sheet).getByRole('switch', { name: 'Incluir consultas' })).toBeInTheDocument()
    expect(within(sheet).getByRole('button', { name: 'Limpiar' })).toBeInTheDocument()
    // El botón cuenta lo que muestra la lista (con el tipo elegido), no los totales del período.
    expect(await within(sheet).findByRole('button', { name: 'Ver 1 acción' })).toBeInTheDocument()
    expect(within(sheet).getByText(/buscar una patente en el historial de accesos/)).toBeInTheDocument()
  })

  it('sin filtros activos el botón no lleva punto', async () => {
    renderView()
    await screen.findByText('Mostrando 1 de 1')
    expect(screen.getByRole('button', { name: 'Filtros' }).querySelector('span.bg-accent')).toBeNull()
  })

  it('la fila abre una página completa con "Volver" y el botón de la cámara', async () => {
    renderView()
    await userEvent.click(await screen.findByRole('link', { name: /Carla Rojas cambió la cámara Portón 1/ }))
    const page = await screen.findByRole('dialog')
    expect(within(page).getByRole('button', { name: /Volver/ })).toBeInTheDocument()
    expect(within(page).getByRole('heading', { name: 'Carla Rojas cambió la cámara Portón 1' })).toBeInTheDocument()
    expect(within(page).getByRole('link', { name: /Ver todo lo que pasó con esta cámara/ })).toBeInTheDocument()
    await userEvent.click(within(page).getByRole('button', { name: /Volver/ }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})
