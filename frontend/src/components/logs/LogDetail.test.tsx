import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { makeLogRow } from '@/test/auditFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { SystemLogDetail } from '@/types/logs'
import { LogDetailPane } from './LogDetail'

const api = vi.hoisted(() => ({
  getSystemLogById: vi.fn(),
  getLogsByCorrelationId: vi.fn(),
}))
vi.mock('@/api/LogsAPI', () => api)

const BROKEN = makeLogRow({
  level: 'ERROR',
  service: 'MEDIAMTX',
  type: 'MEDIAMTX_API',
  message: 'No se pudo abrir el portón: el módulo no respondió',
  statusCode: 504,
  responseTime: 5012,
  errorMessage: 'El módulo del portón no respondió en 5 segundos.',
  correlationId: 'op-1',
})

function detailOf(row = BROKEN): SystemLogDetail {
  return { ...row, requestData: { a: 1 }, responseData: null, metadata: null, stackTrace: 'Error: x\n  at y', userAgent: 'axios/1.7' }
}

const onClose = vi.fn()
const hrefFor = (id: string) => `/settings/logs?item=${id}`

function renderPane(initial = BROKEN) {
  return renderWithProviders(<LogDetailPane id={initial.id} initial={initial} onClose={onClose} hrefFor={hrefFor} />)
}

beforeEach(() => {
  vi.clearAllMocks()
  api.getSystemLogById.mockResolvedValue(detailOf())
  api.getLogsByCorrelationId.mockResolvedValue([BROKEN])
})

describe('LogDetailPane', () => {
  it('muestra al instante lo que la lista ya trae: mensaje, nivel en palabras, servicio, tipo, tiempo y código', () => {
    api.getSystemLogById.mockReturnValue(new Promise(() => undefined))
    renderPane()
    const pane = screen.getByRole('complementary', { name: 'Detalle del registro técnico' })
    expect(within(pane).getByRole('heading', { name: 'No se pudo abrir el portón: el módulo no respondió' })).toBeInTheDocument()
    // El nivel ("Error") aparece como etiqueta y también titula la sección del error.
    expect(within(pane).getAllByText('Error').length).toBeGreaterThanOrEqual(1)
    expect(within(pane).getByText('Video')).toBeInTheDocument()
    expect(within(pane).getByText('Servidor de video')).toBeInTheDocument()
    expect(within(pane).getByText('5,0 s · código 504')).toBeInTheDocument()
    expect(within(pane).getByText('El módulo del portón no respondió en 5 segundos.')).toBeInTheDocument()
    // Los datos técnicos esperan al registro completo.
    expect(within(pane).queryByRole('button', { name: 'Datos técnicos' })).toBeNull()
  })

  it('con el registro completo agrega los datos técnicos (petición, seguimiento, navegador)', async () => {
    renderPane()
    const technical = await screen.findByRole('button', { name: 'Datos técnicos' })
    await userEvent.click(technical)
    expect(await screen.findByText('Servicio (código)')).toBeInTheDocument()
    expect(screen.getByText('MEDIAMTX')).toBeInTheDocument()
    expect(screen.getByText('GET /visits')).toBeInTheDocument()
    expect(screen.getByText('axios/1.7')).toBeInTheDocument()
  })

  it('"Misma operación" lista los otros registros con el mismo identificador y marca el actual', async () => {
    const other = makeLogRow({ level: 'WARN', message: 'Reintento del módulo', correlationId: 'op-1' })
    api.getLogsByCorrelationId.mockResolvedValue([BROKEN, other])
    renderPane()
    const section = await screen.findByRole('region', { name: 'Misma operación' })
    await within(section).findByText('2 registros')
    const links = within(section).getAllByRole('link')
    expect(links).toHaveLength(2)
    expect(links[0]).toHaveAttribute('aria-current', 'true')
    expect(links[1]).toHaveAttribute('href', hrefFor(other.id))
    expect(within(section).getByText('Reintento del módulo')).toBeInTheDocument()
    expect(api.getLogsByCorrelationId).toHaveBeenCalledWith('op-1')
  })

  it('sin identificador de seguimiento no hay "Misma operación"', () => {
    renderPane(makeLogRow({ correlationId: null, errorMessage: null }))
    expect(screen.queryByRole('region', { name: 'Misma operación' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Error' })).toBeNull()
  })

  it('si falla la búsqueda de la misma operación lo dice sin tapar el resto', async () => {
    api.getLogsByCorrelationId.mockRejectedValue(new Error('falla'))
    renderPane()
    expect(await screen.findByText('No se pudieron cargar los otros registros.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: BROKEN.message })).toBeInTheDocument()
  })

  it('sin la fila de la lista espera el registro y lo muestra cuando llega', async () => {
    renderWithProviders(<LogDetailPane id={BROKEN.id} initial={undefined} onClose={onClose} hrefFor={hrefFor} />)
    expect(screen.getByRole('status')).toHaveTextContent('Cargando el registro…')
    expect(await screen.findByRole('heading', { name: BROKEN.message })).toBeInTheDocument()
  })

  it('un registro que ya no existe (404) lo explica y permite volver a la lista', async () => {
    api.getSystemLogById.mockRejectedValue(new ApiError('Ese registro ya no existe.', 404))
    renderWithProviders(<LogDetailPane id={BROKEN.id} initial={undefined} onClose={onClose} hrefFor={hrefFor} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('No encontramos este registro')
    expect(screen.getByText(/se limpian con el tiempo/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Volver a la lista' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('otro error al cargar ofrece reintentar', async () => {
    api.getSystemLogById.mockRejectedValueOnce(new ApiError('Solo el super administrador puede ver los registros técnicos', 403))
    renderWithProviders(<LogDetailPane id={BROKEN.id} initial={undefined} onClose={onClose} hrefFor={hrefFor} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar los registros')
    api.getSystemLogById.mockResolvedValue(detailOf())
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: BROKEN.message })).toBeInTheDocument())
  })

  it('cierra con el botón del panel', async () => {
    renderPane()
    await userEvent.click(await screen.findByRole('button', { name: /Cerrar|Volver/ }))
    expect(onClose).toHaveBeenCalled()
  })
})
