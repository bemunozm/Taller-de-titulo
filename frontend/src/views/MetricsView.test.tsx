import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useLocation } from 'react-router-dom'
import { overviewFixture, responseData } from '@/test/metricsFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { ResponseTimeExport } from '@/types/metrics'
import { MetricsView } from './MetricsView'

const api = vi.hoisted(() => ({
  getMetricsOverview: vi.fn(),
  getResponseTimeExport: vi.fn(),
  getPlateReadRateExport: vi.fn(),
  getGateResponseExport: vi.fn(),
}))
vi.mock('@/api/DashboardAPI', () => ({ default: api }))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const download = vi.hoisted(() => ({ saveBlobAsFile: vi.fn() }))
vi.mock('@/helpers/download', () => ({ saveBlobAsFile: download.saveBlobAsFile }))

vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: () => true,
    hasAnyPermission: () => true,
    hasAllPermissions: () => true,
    hasRole: () => true,
    hasAnyRole: () => true,
    isSuperAdmin: false,
    userPermissions: [],
    user: undefined,
    isLoading: false,
  }),
}))

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="search">{location.search}</div>
}

function renderView(route = '/metrics') {
  return renderWithProviders(
    <>
      <MetricsView />
      <LocationProbe />
    </>,
    { route },
  )
}

function exportResult(overrides: Partial<ResponseTimeExport> = {}): ResponseTimeExport {
  return {
    range: { from: 'a', to: 'b', timezone: 'America/Santiago' },
    rows: [
      {
        attemptId: 'a1',
        detectionId: 'd1',
        cameraId: 'c1',
        cameraName: 'Portón 1',
        detectionCreatedAt: '2026-12-08T02:30:05Z',
        plateMasked: 'AB**12',
        decidedAt: '2026-12-08T02:30:06Z',
        decision: 'Permitido',
        outcome: 'openedAlone',
        method: 'Automático',
        responseTimeMs: 0,
        withinTarget: true,
        detConfidence: 0.9,
        ocrConfidence: 0.8,
      },
    ],
    total: 1,
    truncated: false,
    ...overrides,
  }
}

const NOW = new Date('2026-12-08T02:30:00Z')

beforeEach(() => {
  vi.clearAllMocks()
  vi.useRealTimers()
  api.getMetricsOverview.mockResolvedValue(overviewFixture())
})

describe('MetricsView: carga y período', () => {
  it('por defecto pide 30 días en horario de Chile (cruzada la medianoche UTC) y muestra todas las secciones', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    renderView()

    expect(await screen.findByRole('heading', { name: '¿El sistema decide a tiempo?' })).toBeInTheDocument()
    expect(api.getMetricsOverview).toHaveBeenCalledTimes(1)
    expect(api.getMetricsOverview).toHaveBeenCalledWith('2026-11-08T03:00:00.000Z', '2026-12-08T02:30:00.000Z')
    expect(screen.getByRole('heading', { level: 1, name: 'Métricas' })).toBeInTheDocument()
    expect(screen.getByText('Cómo anduvo el condominio en el período.')).toBeInTheDocument()
    for (const name of ['Qué pasó con cada pasada', 'Movimiento por día', 'Horas con más movimiento', 'Por cámara', 'Visitas', 'Alertas del Guardián']) {
      expect(screen.getByRole('heading', { name })).toBeInTheDocument()
    }
    expect(screen.getByText('Actualizado a las 15:32 · Horario de Chile')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '30 días' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('muestra un esqueleto con la cabecera y el selector mientras carga', () => {
    api.getMetricsOverview.mockReturnValue(new Promise(() => undefined))
    renderView()
    expect(screen.getByRole('status')).toHaveTextContent('Cargando métricas')
    expect(screen.getByRole('heading', { level: 1, name: 'Métricas' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Período' })).toBeInTheDocument()
  })

  it('"Hoy" pide desde la medianoche de Chile y queda en la URL; cambiar de período no vacía la página', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('heading', { name: '¿El sistema decide a tiempo?' })

    api.getMetricsOverview.mockReturnValue(new Promise(() => undefined))
    await user.click(screen.getByRole('button', { name: 'Hoy' }))

    expect(screen.getByTestId('search')).toHaveTextContent('?range=today')
    expect(api.getMetricsOverview).toHaveBeenLastCalledWith('2026-12-07T03:00:00.000Z', '2026-12-08T02:30:00.000Z')
    // Lo anterior sigue a la vista mientras llega lo nuevo.
    expect(screen.getByText('Movimiento por día')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Actualizando métricas')
    expect(screen.getByRole('button', { name: 'Hoy' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('volver al período por defecto deja la URL limpia', async () => {
    const user = userEvent.setup()
    renderView('/metrics?range=7d')
    await screen.findByRole('heading', { name: '¿El sistema decide a tiempo?' })
    expect(screen.getByRole('button', { name: '7 días' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: '30 días' }))
    expect(screen.getByTestId('search')).toBeEmptyDOMElement()
  })

  it('el enlace de alertas lleva el mismo período', async () => {
    renderView('/metrics?range=7d')
    expect(await screen.findByRole('link', { name: 'Ver alertas' })).toHaveAttribute('href', '/traceability?tab=alerts&range=7days')
  })
})

describe('MetricsView: período "Otro"', () => {
  it('pide dos fechas, avisa el tope de 90 días y las fechas invertidas antes de aplicar', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('heading', { name: '¿El sistema decide a tiempo?' })

    await user.click(screen.getByRole('button', { name: 'Otro' }))
    const form = screen.getByRole('form', { name: 'Elegir fechas' })
    const from = within(form).getByLabelText('Desde')
    const to = within(form).getByLabelText('Hasta')
    const apply = within(form).getByRole('button', { name: 'Aplicar' })

    // Parte de lo que se estaba mirando.
    expect(from).toHaveValue('2026-11-08')
    expect(to).toHaveValue('2026-12-07')

    await user.clear(from)
    await user.type(from, '2026-08-01')
    expect(within(form).getByRole('alert')).toHaveTextContent('Máximo 90 días.')
    expect(apply).toBeDisabled()

    await user.clear(from)
    await user.type(from, '2026-12-05')
    await user.clear(to)
    await user.type(to, '2026-12-01')
    expect(within(form).getByRole('alert')).toHaveTextContent('La fecha final es anterior a la inicial.')
    expect(apply).toBeDisabled()
    expect(screen.getByTestId('search')).toBeEmptyDOMElement()
  })

  it('aplica un período válido: queda en la URL y se consulta el día completo de Chile', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('heading', { name: '¿El sistema decide a tiempo?' })

    await user.click(screen.getByRole('button', { name: 'Otro' }))
    const form = screen.getByRole('form', { name: 'Elegir fechas' })
    await user.clear(within(form).getByLabelText('Desde'))
    await user.type(within(form).getByLabelText('Desde'), '2026-10-01')
    await user.clear(within(form).getByLabelText('Hasta'))
    await user.type(within(form).getByLabelText('Hasta'), '2026-10-31')
    await user.click(within(form).getByRole('button', { name: 'Aplicar' }))

    expect(screen.getByTestId('search')).toHaveTextContent('?range=custom&from=2026-10-01&to=2026-10-31')
    expect(api.getMetricsOverview).toHaveBeenLastCalledWith('2026-10-01T03:00:00.000Z', '2026-11-01T02:59:59.999Z')
  })

  it('una URL con un período inválido muestra el motivo y no consulta', () => {
    renderView('/metrics?range=custom&from=2026-12-05&to=2026-12-01')
    expect(screen.getByRole('heading', { name: 'Elige un período válido' })).toBeInTheDocument()
    expect(screen.getAllByText('La fecha final es anterior a la inicial.').length).toBeGreaterThan(0)
    expect(api.getMetricsOverview).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Exportar' })).toBeDisabled()
  })
})

describe('MetricsView: estados', () => {
  it('una sección fallida no tumba el resto y se puede reintentar', async () => {
    const user = userEvent.setup()
    api.getMetricsOverview.mockResolvedValue(overviewFixture({ daily: { ok: false } }))
    renderView()
    await screen.findByRole('heading', { name: 'Movimiento por día' })

    expect(screen.getAllByText('No pudimos cargar esta parte.')).toHaveLength(1)
    expect(screen.getByText('De 1.284 pasadas')).toBeInTheDocument()
    expect(screen.getByText('Punta: 08:00 a 09:00')).toBeInTheDocument()

    api.getMetricsOverview.mockResolvedValue(overviewFixture())
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    await waitFor(() => expect(screen.queryByText('No pudimos cargar esta parte.')).not.toBeInTheDocument())
    expect(api.getMetricsOverview).toHaveBeenCalledTimes(2)
  })

  it('sin pasadas el bloque protagonista dice que todavía no hay datos', async () => {
    const empty = responseData({
      measured: 0,
      withinTarget: 0,
      complianceRate: null,
      typicalMs: null,
      slowestMs: null,
      buckets: responseData().buckets.map((bucket) => ({ ...bucket, count: 0 })),
    })
    api.getMetricsOverview.mockResolvedValue(overviewFixture({ response: { ok: true, data: empty } }))
    renderView()
    expect(await screen.findByText('Todavía no hay pasadas en este período.')).toBeInTheDocument()
  })

  it('error total: conserva la cabecera y el selector, y reintenta', async () => {
    const user = userEvent.setup()
    api.getMetricsOverview.mockRejectedValueOnce(new Error('Network Error'))
    renderView()

    expect(await screen.findByText('No pudimos cargar las métricas.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Métricas' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Período' })).toBeInTheDocument()
    // Nada del mensaje técnico llega a la vista.
    expect(screen.queryByText(/Network Error/)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByRole('heading', { name: '¿El sistema decide a tiempo?' })).toBeInTheDocument()
  })
})

describe('MetricsView: refresco', () => {
  it('un período que incluye hoy se refresca cada 60 s', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'], now: NOW })
    renderView()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10)
    })
    expect(api.getMetricsOverview).toHaveBeenCalledTimes(1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(api.getMetricsOverview).toHaveBeenCalledTimes(2)
  })

  it('un período pasado no se refresca', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'], now: NOW })
    renderView('/metrics?range=custom&from=2026-10-01&to=2026-10-31')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(180_000)
    })
    expect(api.getMetricsOverview).toHaveBeenCalledTimes(1)
  })
})

describe('MetricsView: exportar', () => {
  async function loadAndExport() {
    const user = userEvent.setup()
    renderView()
    await screen.findByRole('heading', { name: '¿El sistema decide a tiempo?' })
    await user.click(screen.getByRole('button', { name: 'Exportar' }))
  }

  it('descarga el CSV con BOM, el 0 preservado y la hora de Chile', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    api.getResponseTimeExport.mockResolvedValue(exportResult())
    await loadAndExport()

    await waitFor(() => expect(download.saveBlobAsFile).toHaveBeenCalledTimes(1))
    expect(api.getResponseTimeExport).toHaveBeenCalledWith('2026-11-08T03:00:00.000Z', '2026-12-08T02:30:00.000Z')
    const [blob, filename] = download.saveBlobAsFile.mock.calls[0] as [Blob, string]
    expect(filename).toBe('pasadas_2026-11-08_a_2026-12-07.csv')
    const bytes = new Uint8Array(await blob.arrayBuffer())
    // BOM UTF-8: EF BB BF.
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf])
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
    // Fechada por la decisión (23:30:06), con la patente enmascarada, el id de la pasada y el tiempo en segundos.
    expect(text).toContain('a1,d1,2026-12-07 23:30:06,2026-12-07 23:30:05,AB**12,Portón 1,Abrió solo,Permitido,Automático,0,0,Sí,90,80')
    expect(text).not.toMatch(/ABCD12/)
    expect(toastMock.success).toHaveBeenCalledWith('Registros exportados')
  })

  it('sin registros avisa y no descarga', async () => {
    api.getResponseTimeExport.mockResolvedValue(exportResult({ rows: [], total: 0 }))
    await loadAndExport()
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('No hay registros para exportar en este período.'))
    expect(download.saveBlobAsFile).not.toHaveBeenCalled()
  })

  it('truncado: descarga lo que hay y avisa cuántas se exportaron de cuántas', async () => {
    api.getResponseTimeExport.mockResolvedValue(exportResult({ total: 6200, truncated: true }))
    await loadAndExport()
    await waitFor(() =>
      expect(toastMock.info).toHaveBeenCalledWith('Se exportaron los primeros 1 de 6.200. Acota el período para el resto.'),
    )
    expect(download.saveBlobAsFile).toHaveBeenCalledTimes(1)
    expect(toastMock.success).not.toHaveBeenCalled()
  })

  it('si falla, avisa sin detalles técnicos', async () => {
    api.getResponseTimeExport.mockRejectedValue(new Error('boom'))
    await loadAndExport()
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('No pudimos exportar. Inténtalo de nuevo.'))
    expect(download.saveBlobAsFile).not.toHaveBeenCalled()
  })
})


describe('MetricsView: métricas LPR de la tesis', () => {
  it('muestra "Lectura de patentes" y "Respuesta del portón" además de "Decisión del sistema"', async () => {
    renderView()

    expect(await screen.findByRole('heading', { name: 'Lectura de patentes' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Respuesta del portón' })).toBeInTheDocument()
    const hero = screen.getByRole('heading', { name: '¿El sistema decide a tiempo?' }).closest('section') as HTMLElement
    expect(hero).toHaveTextContent('Decisión del sistema')
    expect(hero).toHaveTextContent('desde que la patente queda confirmada hasta que el sistema decide')
  })

  it('un servidor que aún no envía las secciones nuevas no rompe la página', async () => {
    const { plateReadRate, gateResponse, ...old } = overviewFixture()
    void plateReadRate
    void gateResponse
    api.getMetricsOverview.mockResolvedValue(old)
    renderView()

    expect(await screen.findByRole('heading', { name: '¿El sistema decide a tiempo?' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Lectura de patentes' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Respuesta del portón' })).not.toBeInTheDocument()
  })

  it('si una sección nueva falla, la otra y el resto siguen y ofrece reintentar', async () => {
    api.getMetricsOverview.mockResolvedValue(overviewFixture({ plateReadRate: { ok: false } }))
    renderView()

    await screen.findByRole('heading', { name: 'Respuesta del portón' })
    expect(screen.getByRole('heading', { name: 'Lectura de patentes' })).toBeInTheDocument()
    expect(screen.getAllByText('No pudimos cargar esta parte.')).toHaveLength(1)
    expect(screen.getByRole('heading', { name: 'Movimiento por día' })).toBeInTheDocument()
  })

  it('exporta la lectura de patentes con su CSV (sin patente) y su nombre de archivo', async () => {
    api.getPlateReadRateExport.mockResolvedValue({
      range: { from: 'a', to: 'b', timezone: 'America/Santiago' },
      rows: [
        {
          crossingId: 'x1',
          crossedAt: '2026-12-08T15:30:05Z',
          cameraId: 'c1',
          cameraName: 'Portón 1',
          direction: 'entry',
          readBy: 'none',
          readingCameraId: null,
          readingCameraName: null,
          daytime: true,
        },
      ],
      total: 1,
      truncated: false,
    })
    const user = userEvent.setup()
    renderView()

    await user.click(await screen.findByRole('button', { name: 'Exportar lectura de patentes' }))

    await waitFor(() => expect(download.saveBlobAsFile).toHaveBeenCalledTimes(1))
    const [blob, filename] = download.saveBlobAsFile.mock.calls[0] as [Blob, string]
    expect(filename).toMatch(/^lectura_patentes_\d{4}-\d{2}-\d{2}_a_\d{4}-\d{2}-\d{2}\.csv$/)
    expect(await blob.text()).toContain('x1,2026-12-08 12:30:05,Portón 1,Entrada,Sin patente leída,,Diurno')
    expect(api.getResponseTimeExport).not.toHaveBeenCalled()
    expect(toastMock.success).toHaveBeenCalledWith('Registros exportados')
  })

  it('exporta la respuesta del portón; sin filas avisa y no descarga', async () => {
    api.getGateResponseExport.mockResolvedValue({ range: { from: 'a', to: 'b', timezone: 'America/Santiago' }, rows: [], total: 0, truncated: false })
    const user = userEvent.setup()
    renderView()

    await user.click(await screen.findByRole('button', { name: 'Exportar respuesta del portón' }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('No hay registros para exportar en este período.'))
    expect(download.saveBlobAsFile).not.toHaveBeenCalled()
  })

  it('si la exportación falla lo dice sin descargar nada', async () => {
    api.getGateResponseExport.mockRejectedValue(new Error('boom'))
    const user = userEvent.setup()
    renderView()

    await user.click(await screen.findByRole('button', { name: 'Exportar respuesta del portón' }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('No pudimos exportar. Inténtalo de nuevo.'))
    expect(download.saveBlobAsFile).not.toHaveBeenCalled()
  })
})
