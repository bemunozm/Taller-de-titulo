import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeLogRow } from '@/test/auditFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import { axiosError, routeGet, type Route as TestRoute } from '@/test/traceFixtures'
import type { SystemLogRow } from '@/types/logs'
import { SystemLogsView } from './SystemLogsView'

const http = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: http }))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const download = vi.hoisted(() => ({ saveBlobAsFile: vi.fn() }))
vi.mock('@/helpers/download', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/helpers/download')>()),
  saveBlobAsFile: download.saveBlobAsFile,
}))

vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: () => true, hasAnyPermission: () => true, isSuperAdmin: true }),
}))

const NOW = new Date()
const at = (minutes: number) => new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate(), 0, minutes, 8).toISOString()

const OK = makeLogRow({ createdAt: at(1) })
const BROKEN = makeLogRow({
  createdAt: at(2),
  level: 'ERROR',
  service: 'MEDIAMTX',
  message: 'No se pudo abrir el portón: el módulo no respondió',
  statusCode: 504,
  responseTime: 5012,
  errorMessage: 'El módulo del portón no respondió en 5 segundos.',
  correlationId: 'op-1',
})
const AGENT = makeLogRow({ createdAt: at(3), type: 'AGENT_TOOL_CALL', service: 'OPENAI', message: 'abrir_acceso ejecutada' })

interface Calls {
  list: Array<Record<string, unknown>>
  stats: Array<Record<string, unknown>>
}

function setup(options: { rows?: SystemLogRow[]; extraRoutes?: TestRoute[]; sameOperation?: SystemLogRow[]; stats?: Record<string, unknown> } = {}) {
  const rows = options.rows ?? [AGENT, BROKEN, OK]
  const calls: Calls = { list: [], stats: [] }
  http.get.mockImplementation(
    routeGet([
      ...(options.extraRoutes ?? []),
      [
        '/logs',
        (config) => {
          const params = config?.params ?? {}
          calls.list.push(params)
          if (params.correlationId) return { data: options.sameOperation ?? [BROKEN], meta: { total: 1, page: 1, limit: 50, totalPages: 1 } }
          return { data: rows, meta: { total: rows.length, page: 1, limit: 50, totalPages: 1 } }
        },
      ],
      [
        '/logs/stats',
        (config) => {
          calls.stats.push(config?.params ?? {})
          return { totalLogs: 1204, errorCount: 3, medianResponseTime: 84, byLevel: { INFO: 1200, ERROR: 3, FATAL: 1 }, topErrors: [], ...options.stats }
        },
      ],
      [
        /^\/logs\/[0-9a-f-]{36}$/,
        (_config, url) => {
          const row = rows.find((candidate) => url.endsWith(candidate.id)) ?? BROKEN
          return { ...row, requestData: { a: 1 }, responseData: null, metadata: null, stackTrace: 'Error: x\n  at y', userAgent: 'axios/1.7' }
        },
      ],
    ]),
  )
  return calls
}

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="url">{location.search}</output>
}

function renderView(route = '/settings/logs') {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/settings/logs" element={<SystemLogsView />} />
      </Routes>
      <LocationProbe />
    </>,
    { route },
  )
}

beforeEach(() => {
  http.get.mockReset()
  toastMock.success.mockReset()
  toastMock.error.mockReset()
  toastMock.info.mockReset()
  download.saveBlobAsFile.mockReset()
})

describe('SystemLogsView', () => {
  it('muestra la línea de resumen, los registros con nombres llanos y pide el período de hoy', async () => {
    const calls = setup()
    renderView()
    expect(await screen.findByText('3 errores hoy')).toBeInTheDocument()
    expect(screen.getByText('1.204 registros')).toBeInTheDocument()
    expect(screen.getByText('respuesta típica 84 ms')).toBeInTheDocument()
    expect(screen.getByText('No se pudo abrir el portón: el módulo no respondió')).toBeInTheDocument()
    expect(screen.getAllByText('Video').length).toBeGreaterThan(0)
    expect(screen.getByText('504')).toBeInTheDocument()
    expect(screen.getByText('5,0 s')).toBeInTheDocument()
    expect(calls.list[0]).toMatchObject({ limit: 50, page: 1 })
    expect(calls.list[0]).not.toHaveProperty('level')
    expect(calls.stats[0]).toHaveProperty('startDate')
  })

  it('el nivel no depende solo del color: el error dice "Error"', async () => {
    setup()
    renderView()
    const row = (await screen.findByText('No se pudo abrir el portón: el módulo no respondió')).closest('a') as HTMLElement
    expect(within(row).getByText('Error')).toBeInTheDocument()
  })

  it('"Errores y fatales" pide ERROR,FATAL al servidor y queda en la URL', async () => {
    const calls = setup()
    renderView()
    await screen.findByText('3 errores hoy')
    await userEvent.click(screen.getByRole('button', { name: 'Errores y fatales' }))
    await waitFor(() => expect(calls.list.some((call) => call.level === 'ERROR,FATAL')).toBe(true))
    await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent('level=error'))
  })

  it.each([
    ['Avisos', 'WARN', 'level=warn'],
    ['Información', 'INFO', 'level=info'],
    ['Depuración', 'DEBUG', 'level=debug'],
  ])('el nivel "%s" se pide como %s', async (name, level, url) => {
    const calls = setup()
    renderView()
    await screen.findByText('3 errores hoy')
    await userEvent.click(screen.getByRole('button', { name }))
    await waitFor(() => expect(calls.list.some((call) => call.level === level)).toBe(true))
    await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent(url))
  })

  it('el control de nivel ofrece los cinco niveles (Todos, errores y fatales, avisos, información, depuración)', async () => {
    setup()
    renderView()
    await screen.findByText('3 errores hoy')
    const group = screen.getByRole('group', { name: 'Nivel' })
    expect(within(group).getAllByRole('button').map((button) => button.textContent)).toEqual(['Todos', 'Errores y fatales', 'Avisos', 'Información', 'Depuración'])
  })

  it('con solo errores graves la vista de errores los muestra y no dice "Sin errores"', async () => {
    const fatal = makeLogRow({ createdAt: at(4), level: 'FATAL', message: 'Se cayó la base de datos' })
    setup({ rows: [fatal] })
    renderView('/settings/logs?level=error')
    expect(await screen.findByText('Se cayó la base de datos')).toBeInTheDocument()
    expect(screen.queryByText('Sin errores en este período')).toBeNull()
    expect(within(screen.getByText('Se cayó la base de datos').closest('a') as HTMLElement).getByText('Error grave')).toBeInTheDocument()
  })

  it('sin errores ni fatales dice "Sin errores en este período"', async () => {
    setup({ rows: [] })
    renderView('/settings/logs?level=error')
    expect(await screen.findByText('Sin errores en este período')).toBeInTheDocument()
  })

  describe('resumen del período', () => {
    const insights = {
      totalLogs: 1204,
      errorCount: 7,
      medianResponseTime: 84,
      byLevel: { INFO: 1000, WARN: 190, ERROR: 12, FATAL: 2 },
      topErrors: [
        { message: 'El módulo del portón no respondió', count: 5, lastAt: '2026-12-08T18:30:00.000Z' },
        { message: 'Cámara sin señal', count: 2, lastAt: '2026-12-08T17:10:00.000Z' },
      ],
    }

    it('muestra la distribución por nivel con su leyenda y los errores más comunes', async () => {
      setup({ stats: insights })
      renderView()
      const block = await screen.findByRole('region', { name: 'Resumen del período' })
      expect(within(block).getByRole('img', { name: /Registros por nivel\. Error grave: 2; Error: 12; Aviso: 190; Información: 1\.000/ })).toBeInTheDocument()
      for (const [label, count] of [['Error grave', '2'], ['Error', '12'], ['Aviso', '190'], ['Información', '1.000']]) {
        expect(within(block).getByText(label).closest('li')).toHaveTextContent(count)
      }
      expect(within(block).queryByText('Depuración')).toBeNull()
      const list = within(block).getAllByRole('listitem')
      expect(within(block).getByText('El módulo del portón no respondió')).toBeInTheDocument()
      expect(within(block).getByText('5 veces')).toBeInTheDocument()
      expect(within(block).getByText('2 veces')).toBeInTheDocument()
      expect(within(block).getAllByText(/última vez/)).toHaveLength(2)
      expect(list.length).toBeGreaterThan(2)
    })

    it('un error común filtra la lista por ese mensaje, solo errores y fatales', async () => {
      const calls = setup({ stats: insights })
      renderView()
      const block = await screen.findByRole('region', { name: 'Resumen del período' })
      await userEvent.click(within(block).getByRole('button', { name: /El módulo del portón no respondió/ }))
      await waitFor(() => expect(calls.list.some((call) => call.search === 'El módulo del portón no respondió' && call.level === 'ERROR,FATAL')).toBe(true))
      await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent('level=error'))
      expect(screen.getByTestId('url')).toHaveTextContent('q=')
      expect(screen.getByRole('searchbox', { name: 'Buscar en los mensajes' })).toHaveValue('El módulo del portón no respondió')
    })

    it('sin errores dice que no hubo y sin registros no muestra el bloque', async () => {
      setup({ stats: { ...insights, errorCount: 0, byLevel: { INFO: 4 }, topErrors: [] } })
      const { unmount } = renderView()
      const block = await screen.findByRole('region', { name: 'Resumen del período' })
      expect(within(block).getByText('Sin errores en este período.')).toBeInTheDocument()
      unmount()
      setup({ stats: { ...insights, totalLogs: 0, errorCount: 0, byLevel: {}, topErrors: [] } })
      renderView()
      await screen.findByText('Sin errores hoy')
      expect(screen.queryByRole('region', { name: 'Resumen del período' })).toBeNull()
    })
  })

  it('el servicio y el tipo usan nombres llanos, incluida la acción del asistente', async () => {
    const calls = setup()
    renderView()
    await screen.findByText('3 errores hoy')
    const type = screen.getByRole('combobox', { name: 'Tipo' })
    expect(within(type).getByRole('option', { name: 'Acción del asistente' })).toBeInTheDocument()
    await userEvent.selectOptions(type, 'AGENT_TOOL_CALL')
    await waitFor(() => expect(calls.list.some((call) => call.type === 'AGENT_TOOL_CALL')).toBe(true))
    const service = screen.getByRole('combobox', { name: 'Servicio' })
    expect(within(service).getByRole('option', { name: 'Lector de patentes' })).toBeInTheDocument()
    expect(within(service).getByRole('option', { name: 'Asistente de voz' })).toBeInTheDocument()
  })

  it('abrir un registro muestra el mensaje, el error, la misma operación y los datos técnicos', async () => {
    setup()
    renderView()
    await userEvent.click(await screen.findByRole('link', { name: /No se pudo abrir el portón/ }))
    const panel = await screen.findByRole('complementary', { name: 'Detalle del registro técnico' })
    expect(screen.getByTestId('url')).toHaveTextContent(`item=${BROKEN.id}`)
    expect(within(panel).getByRole('heading', { name: 'No se pudo abrir el portón: el módulo no respondió' })).toBeInTheDocument()
    expect(within(panel).getByText('El módulo del portón no respondió en 5 segundos.')).toBeInTheDocument()
    expect(await within(panel).findByRole('region', { name: 'Misma operación' })).toBeInTheDocument()
    expect(await within(panel).findByText('1 registro')).toBeInTheDocument()
    expect(await within(panel).findByRole('button', { name: 'Datos técnicos' })).toBeInTheDocument()
  })

  it('cerrar el detalle devuelve el foco a la fila', async () => {
    setup()
    renderView()
    const row = await screen.findByRole('link', { name: /No se pudo abrir el portón/ })
    await userEvent.click(row)
    await userEvent.click(await screen.findByRole('button', { name: 'Cerrar detalle' }))
    await waitFor(() => expect(row).toHaveFocus())
  })

  it('un enlace a un registro que ya se limpió lo dice', async () => {
    setup({ extraRoutes: [[/^\/logs\/[0-9a-f-]{36}$/, () => axiosError(404, 'no existe')]] })
    renderView('/settings/logs?item=3f1c2a52-0d0f-4c3e-9d57-1d4c3c2f9a99')
    expect(await screen.findByText('No encontramos este registro')).toBeInTheDocument()
  })

  it('sin errores en el período: buena noticia, no pantalla vacía', async () => {
    setup({ rows: [] })
    renderView('/settings/logs?level=error')
    expect(await screen.findByText('Sin errores en este período')).toBeInTheDocument()
    expect(screen.getByText('Todo respondió bien.')).toBeInTheDocument()
  })

  it('error de carga con "Reintentar"', async () => {
    setup({ extraRoutes: [['/logs', () => axiosError(500, 'caído')]] })
    renderView()
    expect(await screen.findByText('No pudimos cargar los registros')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument()
  })

  it('cargando: esqueleto', async () => {
    http.get.mockImplementation(() => new Promise(() => undefined))
    renderView()
    expect(await screen.findByText('Cargando los registros técnicos')).toBeInTheDocument()
  })

  it('exporta lo filtrado, con la misma confirmación que Auditoría', async () => {
    setup()
    renderView()
    await screen.findByText('3 errores hoy')
    await userEvent.click(screen.getByRole('button', { name: 'Exportar' }))
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Registros exportados'))
    const [blob, filename] = download.saveBlobAsFile.mock.calls[0] as [Blob, string]
    expect(filename).toMatch(/^registros-tecnicos_\d{4}-\d{2}-\d{2}\.csv$/)
    expect(await blob.text()).toContain('Video,Petición recibida,No se pudo abrir el portón')
  })

  it('exportar sin registros avisa', async () => {
    setup({ rows: [] })
    renderView()
    await screen.findByText('No hay registros en este período')
    await userEvent.click(screen.getByRole('button', { name: 'Exportar' }))
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('No hay registros para exportar con estos filtros.'))
  })

  it('un rango inválido no consulta', async () => {
    const calls = setup()
    renderView('/settings/logs?range=custom&from=2026-12-05&to=2026-12-01')
    expect(await screen.findByText('Revisa las fechas')).toBeInTheDocument()
    expect(calls.list).toHaveLength(0)
  })
})
