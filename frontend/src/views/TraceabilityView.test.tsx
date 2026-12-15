import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes, useLocation, useNavigationType } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccessAttempt, AnomalyListItem } from '@/api/DetectionsAPI'
import type { PedestrianPassage } from '@/types/pedestrianPassage'
import { renderWithProviders } from '@/test/renderWithProviders'
import {
  axiosError,
  CAMERAS_ROUTE,
  IMAGE_ROUTE,
  makeAnomalyItem,
  makeAttempt,
  makePassage,
  routeGet,
  type Route as TestRoute,
} from '@/test/traceFixtures'
import { TraceabilityView } from './TraceabilityView'

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: http }))

const permissions = vi.hoisted(() => ({ granted: [] as string[] }))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (permission: string) => permissions.granted.includes(permission),
    hasAnyPermission: (...wanted: string[]) => wanted.some((permission) => permissions.granted.includes(permission)),
    isSuperAdmin: false,
  }),
}))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const download = vi.hoisted(() => ({ saveBlobAsFile: vi.fn() }))
vi.mock('@/helpers/download', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/helpers/download')>()),
  saveBlobAsFile: download.saveBlobAsFile,
}))

// --- Datos de prueba ---

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

function attempts(count: number, startId = 1): AccessAttempt[] {
  return Array.from({ length: count }, (_, index) => {
    const n = startId + index
    const base = makeAttempt()
    return makeAttempt({
      id: `att-${String(n).padStart(3, '0')}`,
      createdAt: minutesAgo(index + 1),
      detection: { ...base.detection, id: `det-${n}`, plate: `AB${String(1000 + n).slice(-4)}`, createdAt: minutesAgo(index + 1) },
    })
  })
}

const alertItem = (n: number, overrides: Partial<AnomalyListItem> = {}) =>
  makeAnomalyItem({ id: `alert-${n}`, timestamp: minutesAgo(n * 5), ...overrides })

const person = (n: number, overrides: Partial<PedestrianPassage> = {}) => makePassage({ id: `person-${n}`, crossedAt: minutesAgo(n * 3), ...overrides })

interface Page<T> {
  items: T[]
  total: number
}

function paged<T>(all: () => T[]) {
  return (config?: { params?: Record<string, unknown> }): Page<T> => {
    const params = config?.params ?? {}
    const offset = Number(params.offset ?? 0)
    const limit = Number(params.limit ?? 50)
    const data = all()
    return { items: data.slice(offset, offset + limit), total: data.length }
  }
}

interface Server {
  attempts: AccessAttempt[]
  alerts: AnomalyListItem[]
  people: PedestrianPassage[]
  openAlerts: number
  extra: TestRoute[]
}

const server: Server = { attempts: [], alerts: [], people: [], openAlerts: 0, extra: [] }

function installServer() {
  http.get.mockImplementation(
    routeGet([
      ...server.extra,
      ['/detections/plates/attempts/stats', () => ({ total: 128, denied: 6, pending: 1 })],
      [/^\/detections\/plates\/attempts\/[^/]+$/, (_config, url) => server.attempts.find((attempt) => url.endsWith(attempt.id)) ?? axiosError(404, 'No existe')],
      ['/detections/plates/attempts', paged(() => server.attempts)],
      [
        '/anomalies',
        (config) => {
          if (config?.params?.status === 'open' && config.params.limit === 1) return { items: [], total: server.openAlerts }
          return paged(() => server.alerts)(config)
        },
      ],
      [/^\/anomalies\/[^/]+$/, (_config, url) => server.alerts.find((alert) => url.endsWith(alert.id)) ?? axiosError(404, 'No existe')],
      ['/pedestrian-passages/stats', () => ({ entries: 86, exits: 79 })],
      [/^\/pedestrian-passages\/[^/]+$/, (_config, url) => server.people.find((passage) => url.endsWith(passage.id)) ?? axiosError(404, 'No existe')],
      ['/pedestrian-passages', paged(() => server.people)],
      CAMERAS_ROUTE,
      IMAGE_ROUTE,
    ]),
  )
}

function LocationProbe() {
  const location = useLocation()
  const navigationType = useNavigationType()
  return (
    <output data-testid="location" data-nav={navigationType}>{`${location.pathname}${location.search}`}</output>
  )
}
const navigationType = () => screen.getByTestId('location').getAttribute('data-nav')

function renderView(route = '/traceability') {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/traceability" element={<TraceabilityView />} />
        <Route path="/traceability/:id" element={<TraceabilityView routeTab="vehicles" />} />
        <Route path="/traceability/anomalies/:id" element={<TraceabilityView routeTab="alerts" />} />
        <Route path="/traceability/people/:id" element={<TraceabilityView routeTab="people" />} />
      </Routes>
      <LocationProbe />
    </>,
    { route },
  )
}

const currentUrl = () => screen.getByTestId('location').textContent ?? ''
const urlParams = () => new URL(currentUrl(), 'http://x').searchParams

/** Parámetros de la última petición a un endpoint. */
function lastParams(url: string): Record<string, unknown> {
  const calls = http.get.mock.calls.filter(([called]) => called === url)
  return (calls[calls.length - 1]?.[1] as { params?: Record<string, unknown> } | undefined)?.params ?? {}
}

function stubViewport(isDesktop: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      matches: isDesktop,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  permissions.granted = []
  server.attempts = attempts(5)
  server.alerts = [alertItem(1), alertItem(2, { status: 'reviewed', suspicionLevel: 'LOW' })]
  server.people = [person(1), person(2, { direction: 'exit' })]
  server.openAlerts = 2
  server.extra = []
  installServer()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

// --- Vehículos ---

describe('TraceabilityView: encabezado y vehículos', () => {
  it('título, "En vivo", las tres pestañas y nada de lo anterior (tarjetas, Volver a Configuraciones)', async () => {
    renderView()

    expect(screen.getByRole('heading', { level: 1, name: 'Trazabilidad' })).toBeInTheDocument()
    expect(await screen.findAllByRole('link')).toHaveLength(5)
    expect(screen.getByText('En vivo')).toBeInTheDocument()
    const tabs = screen.getByRole('group', { name: 'Qué registros ver' })
    expect(within(tabs).getByRole('button', { name: 'Vehículos' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(tabs).getByRole('button', { name: 'Personas' })).toBeInTheDocument()
    expect(screen.queryByText(/Volver a Configuraciones/)).not.toBeInTheDocument()
    expect(screen.queryByText('Total de Intentos')).not.toBeInTheDocument()
    expect(screen.queryByText('Accesos Aprobados')).not.toBeInTheDocument()
  })

  it('con acceso a Configuración muestra la ruta "Configuración › Trazabilidad" sobre el título', async () => {
    permissions.granted = ['audit.read']
    renderView()

    const route = screen.getByRole('navigation', { name: 'Ruta' })
    expect(within(route).getByRole('link', { name: 'Configuración' })).toHaveAttribute('href', '/settings')
    expect(within(route).getByText('Trazabilidad')).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('heading', { level: 1, name: 'Trazabilidad' })).toBeInTheDocument()
    await screen.findAllByRole('link', { name: /./ })
  })

  it('sin acceso a Configuración (portería) no muestra la ruta, solo el título', async () => {
    permissions.granted = ['access-attempts.read']
    renderView()

    expect(screen.queryByRole('navigation', { name: 'Ruta' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Configuración' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Trazabilidad' })).toBeInTheDocument()
    await screen.findAllByRole('link')
  })

  it('la pestaña Alertas lleva el contador de alertas abiertas y lo anuncia', async () => {
    renderView()

    expect(await screen.findByRole('button', { name: 'Alertas, 2 abiertas' })).toBeInTheDocument()
  })

  it('lista agrupada por día, "Mostrando N de TOTAL" y los totales del rango', async () => {
    renderView()

    await screen.findAllByRole('link')
    expect(screen.getByRole('heading', { level: 2, name: /^HOY · / })).toBeInTheDocument()
    expect(screen.getByText('Mostrando 5 de 5')).toBeInTheDocument()
    expect(await screen.findByText('128')).toBeInTheDocument()
    expect(screen.getByText('pasos')).toBeInTheDocument()
    expect(screen.getByText('denegados')).toBeInTheDocument()
    expect(screen.getByText('por aprobar')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ver más' })).not.toBeInTheDocument()
  })

  it('pide al servidor "Hoy y ayer" en hora local, 20 por página', async () => {
    renderView()
    await screen.findAllByRole('link')

    const params = lastParams('/detections/plates/attempts')
    expect(params.limit).toBe(20)
    expect(params.offset).toBe(0)
    const from = new Date(String(params.from))
    const to = new Date(String(params.to))
    const now = new Date()
    expect(from.getTime()).toBe(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 0, 0, 0, 0).getTime())
    expect(to.getTime()).toBe(new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime())
    expect(params).not.toHaveProperty('decision')
  })

  it('"Ver más" pide la página siguiente y actualiza el contador', async () => {
    server.attempts = attempts(45)
    const user = userEvent.setup()
    renderView()

    expect(await screen.findByText('Mostrando 20 de 45')).toBeInTheDocument()
    expect(screen.getAllByRole('link')).toHaveLength(20)

    await user.click(screen.getByRole('button', { name: 'Ver más' }))
    expect(await screen.findByText('Mostrando 40 de 45')).toBeInTheDocument()
    expect(lastParams('/detections/plates/attempts').offset).toBe(20)

    await user.click(screen.getByRole('button', { name: 'Ver más' }))
    expect(await screen.findByText('Mostrando 45 de 45')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ver más' })).not.toBeInTheDocument()
  })

  it('un registro que llega con la lista abierta no la mueve: aparece como aviso y se muestra al tocarlo', async () => {
    const user = userEvent.setup()
    const { queryClient } = renderView()
    await screen.findAllByRole('link')
    const firstBefore = screen.getAllByRole('link')[0].getAttribute('data-row-id')

    const fresh = makeAttempt({ id: 'att-new', createdAt: new Date(Date.now() + 5_000).toISOString() })
    server.attempts = [fresh, ...server.attempts]
    await queryClient.invalidateQueries({ queryKey: ['detections'] })

    const notice = await screen.findByRole('button', { name: '1 registro nuevo' })
    expect(screen.getAllByRole('link')).toHaveLength(5)
    expect(screen.getAllByRole('link')[0].getAttribute('data-row-id')).toBe(firstBefore)

    await user.click(notice)

    await waitFor(() => expect(screen.getAllByRole('link')).toHaveLength(6))
    expect(screen.getAllByRole('link')[0].getAttribute('data-row-id')).toBe('att-new')
    expect(screen.queryByRole('button', { name: /registro nuevo/ })).not.toBeInTheDocument()
  })

  it('si la revisión falla con datos en pantalla dice "Sin conexión · datos de las HH:mm" y no borra la lista', async () => {
    const { queryClient } = renderView()
    await screen.findAllByRole('link')
    server.extra = [['/detections/plates/attempts', () => axiosError(500, 'Caído')]]
    installServer()

    await queryClient.invalidateQueries({ queryKey: ['detections', 'attempts'] })

    expect(await screen.findByText(/^Sin conexión · datos de las \d{2}:\d{2}$/)).toBeInTheDocument()
    expect(screen.getAllByRole('link')).toHaveLength(5)
  })
})

// --- Selección y URL ---

describe('TraceabilityView: registro abierto en la URL', () => {
  it('elegir una fila abre su detalle, lo guarda en ?item= y marca la fila', async () => {
    const user = userEvent.setup()
    renderView()
    const rows = await screen.findAllByRole('link')

    await user.click(rows[1])

    await waitFor(() => expect(urlParams().get('item')).toBe('att-002'))
    expect(urlParams().get('tab')).toBe('vehicles')
    expect(await screen.findByRole('complementary', { name: 'Detalle del paso de vehículo' })).toBeInTheDocument()
    expect(screen.getAllByRole('link')[1]).toHaveAttribute('aria-current', 'true')
    expect(screen.getAllByRole('link')[0]).not.toHaveAttribute('aria-current')
  })

  it('cerrar el detalle quita ?item= y devuelve el foco a la fila', async () => {
    const user = userEvent.setup()
    renderView()
    await user.click((await screen.findAllByRole('link'))[2])
    await screen.findByRole('heading', { name: /Entró a las/ })

    await user.click(screen.getByRole('button', { name: 'Cerrar detalle' }))

    await waitFor(() => expect(urlParams().has('item')).toBe(false))
    await waitFor(() => expect(screen.getAllByRole('link')[2]).toHaveFocus())
  })

  it('cerrar un detalle abierto desde la lista vuelve atrás en el historial (no deja entradas repetidas)', async () => {
    const user = userEvent.setup()
    renderView()
    await user.click((await screen.findAllByRole('link'))[0])
    await screen.findByRole('complementary', { name: 'Detalle del paso de vehículo' })
    expect(navigationType()).toBe('PUSH')

    await user.click(screen.getByRole('button', { name: 'Cerrar detalle' }))

    await waitFor(() => expect(urlParams().has('item')).toBe(false))
    expect(navigationType()).toBe('POP')
  })

  it('pasar de un registro a otro no apila entradas: cerrar sigue siendo un solo paso atrás', async () => {
    const user = userEvent.setup()
    renderView()
    await user.click((await screen.findAllByRole('link'))[0])
    await waitFor(() => expect(urlParams().get('item')).toBe('att-001'))
    await user.click(screen.getAllByRole('link')[1])
    await waitFor(() => expect(urlParams().get('item')).toBe('att-002'))
    expect(navigationType()).toBe('REPLACE')

    await user.click(screen.getByRole('button', { name: 'Cerrar detalle' }))

    await waitFor(() => expect(urlParams().has('item')).toBe(false))
    expect(navigationType()).toBe('POP')
  })

  it('con un enlace directo no hay a dónde volver: cerrar reemplaza la entrada', async () => {
    const user = userEvent.setup()
    renderView('/traceability?tab=vehicles&item=att-002')
    await screen.findByRole('complementary', { name: 'Detalle del paso de vehículo' })
    await screen.findByRole('heading', { name: /Entró a las/ })

    await user.click(screen.getByRole('button', { name: 'Cerrar detalle' }))

    await waitFor(() => expect(urlParams().has('item')).toBe(false))
    expect(navigationType()).toBe('REPLACE')
  })

  it('un enlace con ?item= abre el detalle aunque ese registro no esté en la página cargada', async () => {
    server.attempts = attempts(45)
    renderView('/traceability?tab=vehicles&item=att-044')

    expect(await screen.findByRole('complementary', { name: 'Detalle del paso de vehículo' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: /Entró a las/ })).toBeInTheDocument()
    expect(screen.getAllByRole('link').some((row) => row.getAttribute('data-row-id') === 'att-044')).toBe(false)
    expect(http.get).toHaveBeenCalledWith('/detections/plates/attempts/att-044')
  })

  it('un registro que no existe muestra "No encontramos este registro" en el panel', async () => {
    renderView('/traceability?tab=vehicles&item=no-existe')

    expect(await screen.findByRole('heading', { name: 'No encontramos este registro' })).toBeInTheDocument()
  })

  it('ruta antigua /traceability/:id: abre Vehículos con ese registro (enlace de las notificaciones)', async () => {
    renderView('/traceability/att-003')

    expect(await screen.findByRole('heading', { name: /Entró a las/ })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'Qué registros ver' })).getByRole('button', { name: 'Vehículos' })).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(screen.getAllByRole('link')[2]).toHaveAttribute('aria-current', 'true'))
  })

  it('ruta antigua /traceability/anomalies/:id: abre Alertas con esa alerta (enlace del aviso global)', async () => {
    renderView('/traceability/anomalies/alert-1')

    expect(await screen.findByRole('complementary', { name: 'Detalle de la alerta' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Intrusión en zona prohibida', level: 2 })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'Qué registros ver' })).getByRole('button', { name: /^Alertas/ })).toHaveAttribute('aria-pressed', 'true')
  })

  it('ruta antigua /traceability/people/:id: abre Personas con ese paso', async () => {
    renderView('/traceability/people/person-2')

    expect(await screen.findByRole('complementary', { name: 'Detalle del paso de una persona' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Salió' })).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'Qué registros ver' })).getByRole('button', { name: 'Personas' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('desde una ruta antigua, cerrar el detalle pasa a la URL nueva sin el registro', async () => {
    const user = userEvent.setup()
    renderView('/traceability/att-003')
    await screen.findByRole('heading', { name: /Entró a las/ })

    await user.click(screen.getByRole('button', { name: 'Cerrar detalle' }))

    await waitFor(() => expect(currentUrl()).toMatch(/^\/traceability\?/))
    expect(urlParams().get('tab')).toBe('vehicles')
    expect(urlParams().has('item')).toBe(false)
  })

  it.each([
    ['access', 'Vehículos'],
    ['anomalies', /^Alertas/],
    ['people', 'Personas'],
    ['alerts', /^Alertas/],
  ])('?tab=%s abre la pestaña correspondiente (valores antiguos incluidos)', async (tab, name) => {
    renderView(`/traceability?tab=${tab}`)

    expect(await within(screen.getByRole('group', { name: 'Qué registros ver' })).findByRole('button', { name })).toHaveAttribute('aria-pressed', 'true')
  })

  it('un ?tab= desconocido cae en Vehículos', async () => {
    renderView('/traceability?tab=otra')

    expect(await screen.findAllByRole('link')).toHaveLength(5)
    expect(within(screen.getByRole('group', { name: 'Qué registros ver' })).getByRole('button', { name: 'Vehículos' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('cambiar de pestaña actualiza la URL y descarta el registro abierto y el filtro de resultado', async () => {
    const user = userEvent.setup()
    renderView('/traceability?tab=vehicles&item=att-001&result=Denegado')
    await screen.findByRole('complementary', { name: 'Detalle del paso de vehículo' })

    await user.click(screen.getByRole('button', { name: 'Personas' }))

    await waitFor(() => expect(urlParams().get('tab')).toBe('people'))
    expect(urlParams().has('item')).toBe(false)
    expect(urlParams().has('result')).toBe(false)
    expect(await screen.findAllByRole('link')).toHaveLength(2)
  })
})

// --- Filtros, búsqueda y exportar ---

describe('TraceabilityView: filtros, búsqueda y exportar', () => {
  it('elegir cámara y resultado consulta al servidor y queda en la URL', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findAllByRole('link')
    await screen.findByRole('option', { name: 'Cerco norte' })

    await user.selectOptions(screen.getByRole('combobox', { name: 'Cámara' }), 'cam-1')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Resultado' }), 'Denegado')

    await waitFor(() => expect(lastParams('/detections/plates/attempts')).toMatchObject({ cameraId: 'cam-1', decision: 'Denegado' }))
    expect(urlParams().get('camera')).toBe('cam-1')
    expect(urlParams().get('result')).toBe('Denegado')
  })

  it('"Por aprobar" filtra por el valor técnico Pendiente', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findAllByRole('link')

    await user.selectOptions(screen.getByRole('combobox', { name: 'Resultado' }), 'Pendiente')

    await waitFor(() => expect(lastParams('/detections/plates/attempts').decision).toBe('Pendiente'))
  })

  it('el rango elegido viaja como fechas locales', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findAllByRole('link')

    await user.selectOptions(screen.getByRole('combobox', { name: 'Rango de fechas' }), 'today')

    await waitFor(() => {
      const params = lastParams('/detections/plates/attempts')
      const now = new Date()
      expect(new Date(String(params.from)).getTime()).toBe(new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime())
    })
    expect(urlParams().get('range')).toBe('today')
    // "pasos hoy": el rango es un solo día.
    expect(await screen.findByText('pasos hoy')).toBeInTheDocument()
  })

  it('fechas elegidas: Desde y Hasta se leen como días locales', async () => {
    renderView('/traceability?range=custom&from=2026-12-01&to=2026-12-03')
    await screen.findAllByRole('link')

    const params = lastParams('/detections/plates/attempts')
    expect(new Date(String(params.from)).getTime()).toBe(new Date(2026, 11, 1, 0, 0, 0, 0).getTime())
    expect(new Date(String(params.to)).getTime()).toBe(new Date(2026, 11, 3, 23, 59, 59, 999).getTime())
  })

  it('un rango de más de 90 días no consulta y dice por qué', async () => {
    renderView('/traceability?range=custom&from=2026-01-01&to=2026-12-03')

    expect((await screen.findAllByText('El rango máximo es de 90 días.')).length).toBeGreaterThan(0)
    expect(http.get.mock.calls.some(([url]) => url === '/detections/plates/attempts')).toBe(false)
  })

  it('la búsqueda espera un instante y consulta por patente', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findAllByRole('link')
    const before = http.get.mock.calls.filter(([url]) => url === '/detections/plates/attempts').length

    await user.type(screen.getByRole('searchbox', { name: 'Buscar patente' }), 'ab10')

    // No consulta tecla por tecla.
    expect(http.get.mock.calls.filter(([url]) => url === '/detections/plates/attempts').length).toBe(before)
    await waitFor(() => expect(lastParams('/detections/plates/attempts').search).toBe('ab10'), { timeout: 2000 })
  })

  it('?q= (desde Vehículos) es la búsqueda de partida: llena el buscador, consulta y se quita de la URL', async () => {
    renderView('/traceability?tab=vehicles&q=KJTR42')

    expect(await screen.findByRole('searchbox', { name: 'Buscar patente' })).toHaveValue('KJTR42')
    await waitFor(() => expect(lastParams('/detections/plates/attempts').search).toBe('KJTR42'))
    await waitFor(() => expect(urlParams().has('q')).toBe(false))
    expect(urlParams().get('tab')).toBe('vehicles')
    // Sigue buscando por esa patente tras quitar el parámetro.
    expect(screen.getByRole('searchbox', { name: 'Buscar patente' })).toHaveValue('KJTR42')
  })

  it('"Limpiar filtros" vuelve a "Hoy y ayer" y borra la búsqueda', async () => {
    const user = userEvent.setup()
    renderView('/traceability?camera=cam-1&result=Denegado&range=7days')
    await screen.findAllByRole('link')

    await user.click(screen.getByRole('button', { name: 'Limpiar filtros' }))

    await waitFor(() => expect(urlParams().has('camera')).toBe(false))
    expect(urlParams().has('result')).toBe(false)
    expect(urlParams().has('range')).toBe(false)
    expect(screen.getByRole('combobox', { name: 'Rango de fechas' })).toHaveValue('2days')
  })

  it('Exportar baja un CSV con todo lo filtrado (de 100 en 100), con BOM', async () => {
    server.attempts = attempts(130)
    const user = userEvent.setup()
    renderView('/traceability?result=Permitido')
    await screen.findAllByRole('link')

    await user.click(screen.getByRole('button', { name: 'Exportar' }))

    await waitFor(() => expect(download.saveBlobAsFile).toHaveBeenCalledTimes(1))
    const [blob, filename] = download.saveBlobAsFile.mock.calls[0] as [Blob, string]
    expect(filename).toMatch(/^vehiculos_\d{4}-\d{2}-\d{2}\.csv$/)
    expect(blob.type).toBe('text/csv;charset=utf-8')
    const bytes = await new Promise<Uint8Array>((resolve) => {
      const reader = new FileReader()
      reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
      reader.readAsArrayBuffer(blob)
    })
    // BOM UTF-8: Excel lee bien las tildes.
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf])
    const text = new TextDecoder().decode(bytes.slice(3))
    expect(text.trim().split('\r\n')).toHaveLength(131)
    const exportCalls = http.get.mock.calls.filter(([url, config]) => url === '/detections/plates/attempts' && (config as { params: { limit: number } }).params.limit === 100)
    expect(exportCalls.map(([, config]) => (config as { params: { offset: number; decision: string } }).params)).toEqual([
      expect.objectContaining({ offset: 0, decision: 'Permitido' }),
      expect.objectContaining({ offset: 100, decision: 'Permitido' }),
    ])
    expect(toastMock.success).toHaveBeenCalledWith('Registros exportados')
  })

  it('Exportar sin registros avisa y no descarga nada', async () => {
    const user = userEvent.setup()
    renderView()
    await screen.findAllByRole('link')
    server.attempts = []

    await user.click(screen.getByRole('button', { name: 'Exportar' }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('No hay registros para exportar con estos filtros.'))
    expect(download.saveBlobAsFile).not.toHaveBeenCalled()
  })

  it('Exportar solo existe en Vehículos', async () => {
    renderView('/traceability?tab=alerts')
    await screen.findAllByRole('link')
    expect(screen.queryByRole('button', { name: 'Exportar' })).not.toBeInTheDocument()
  })
})

// --- Alertas y personas ---

describe('TraceabilityView: alertas y personas', () => {
  it('alertas: filas con tipo, riesgo y estado; filtra por estado en el servidor', async () => {
    const user = userEvent.setup()
    renderView('/traceability?tab=alerts')

    const rows = await screen.findAllByRole('link')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('Intrusión en zona prohibida')
    expect(rows[0]).toHaveTextContent('Riesgo alto')
    expect(rows[1]).toHaveTextContent('Revisada')
    expect(await screen.findByText('abiertas')).toBeInTheDocument()

    await user.selectOptions(screen.getByRole('combobox', { name: 'Estado' }), 'reviewed')
    await waitFor(() => expect(lastParams('/anomalies').status).toBe('reviewed'))
  })

  it('alertas: la búsqueda es sobre lo que vio la IA', async () => {
    const user = userEvent.setup()
    renderView('/traceability?tab=alerts')
    await screen.findAllByRole('link')

    await user.type(screen.getByRole('searchbox', { name: 'Buscar en lo que vio la IA' }), 'cerco')

    await waitFor(() => expect(lastParams('/anomalies').search).toBe('cerco'), { timeout: 2000 })
  })

  it('alertas: resolver depende del permiso anomalies.resolve', async () => {
    const user = userEvent.setup()
    const first = renderView('/traceability?tab=alerts&item=alert-1')
    await screen.findByRole('heading', { name: 'Intrusión en zona prohibida', level: 2 })
    expect(screen.queryByRole('button', { name: 'Marcar revisada' })).not.toBeInTheDocument()
    first.unmount()

    permissions.granted = ['anomalies.resolve']
    renderView('/traceability?tab=alerts&item=alert-1')
    await user.click(await screen.findByRole('button', { name: 'Marcar revisada' }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })

  it('personas: filas con "Una persona entró/salió" y totales de entradas y salidas', async () => {
    renderView('/traceability?tab=people')

    const rows = await screen.findAllByRole('link')
    expect(rows[0]).toHaveTextContent('Una persona entró al condominio')
    expect(rows[1]).toHaveTextContent('Una persona salió del condominio')
    expect(await screen.findByText('86')).toBeInTheDocument()
    expect(screen.getByText('entraron')).toBeInTheDocument()
    expect(screen.getByText('salieron')).toBeInTheDocument()
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
  })

  it('personas: el filtro de dirección consulta solo entradas', async () => {
    const user = userEvent.setup()
    renderView('/traceability?tab=people')
    await screen.findAllByRole('link')

    await user.selectOptions(screen.getByRole('combobox', { name: 'Dirección' }), 'entry')

    await waitFor(() => expect(lastParams('/pedestrian-passages').direction).toBe('entry'))
  })
})

// --- Estados de la página ---

describe('TraceabilityView: estados de la página', () => {
  it('cargando: siluetas con aviso accesible', () => {
    http.get.mockImplementation(() => new Promise(() => undefined))
    renderView()

    expect(screen.getByText('Cargando registros')).toBeInTheDocument()
  })

  it('vacío: "Sin movimientos hoy" cuando el rango es hoy, y no es un error', async () => {
    server.attempts = []
    renderView('/traceability?range=today')

    expect(await screen.findByRole('heading', { name: 'Sin movimientos hoy' })).toBeInTheDocument()
    expect(screen.getByText('Cuando pase un vehículo aparecerá aquí al instante.')).toBeInTheDocument()
  })

  it('vacío en otro rango dice "en este rango"', async () => {
    server.attempts = []
    renderView()

    expect(await screen.findByRole('heading', { name: 'Sin movimientos en este rango' })).toBeInTheDocument()
  })

  it('sin resultados con filtros: ofrece "Limpiar filtros" y funciona', async () => {
    server.attempts = []
    const user = userEvent.setup()
    renderView('/traceability?result=Denegado')

    expect(await screen.findByRole('heading', { name: 'Nada coincide con los filtros' })).toBeInTheDocument()
    server.attempts = attempts(3)
    const box = screen.getByRole('heading', { name: 'Nada coincide con los filtros' }).parentElement as HTMLElement
    await user.click(within(box).getByRole('button', { name: 'Limpiar filtros' }))

    expect(await screen.findAllByRole('link')).toHaveLength(3)
  })

  it('error: lo dice con Reintentar, que vuelve a pedir', async () => {
    server.extra = [['/detections/plates/attempts', () => axiosError(500, 'Servidor caído')]]
    installServer()
    const user = userEvent.setup()
    renderView()

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('No pudimos cargar los registros')
    expect(alert).toHaveTextContent('Servidor caído')

    server.extra = []
    installServer()
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(await screen.findAllByRole('link')).toHaveLength(5)
  })

  it('alertas vacías y con error tienen su propio texto', async () => {
    server.alerts = []
    const { unmount } = renderView('/traceability?tab=alerts')
    expect(await screen.findByRole('heading', { name: 'Sin alertas en este rango' })).toBeInTheDocument()
    unmount()

    server.extra = [['/anomalies', (config) => (config?.params?.limit === 1 ? { items: [], total: 0 } : axiosError(500, 'Caído'))]]
    installServer()
    renderView('/traceability?tab=alerts')
    expect(await screen.findByRole('heading', { name: 'No pudimos cargar las alertas' })).toBeInTheDocument()
  })

  it('personas sin configurar: con permiso de cámaras ofrece "Configurar cámara"', async () => {
    server.people = []
    permissions.granted = ['cameras.update']
    renderView('/traceability?tab=people')

    expect(await screen.findByRole('heading', { name: 'Aún no se cuentan personas' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Configurar cámara' })).toHaveAttribute('href', '/settings/cameras')
  })

  it('personas sin configurar: sin permiso dice a quién pedirlo, sin botón', async () => {
    server.people = []
    renderView('/traceability?tab=people')

    expect(await screen.findByText('Pídeselo a la administración.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Configurar cámara' })).not.toBeInTheDocument()
  })

  it('personas con filtros y sin resultados no es "sin configurar"', async () => {
    server.people = []
    renderView('/traceability?tab=people&result=exit')

    expect(await screen.findByRole('heading', { name: 'Nada coincide con los filtros' })).toBeInTheDocument()
  })
})

// --- Celular ---

describe('TraceabilityView en celular', () => {
  it('los filtros van en una hoja inferior desde un icono, y el detalle es una página con Volver', async () => {
    stubViewport(false)
    const user = userEvent.setup()
    renderView()
    await screen.findAllByRole('link')

    expect(screen.queryByRole('combobox', { name: 'Rango de fechas' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Filtros' }))
    const sheet = await screen.findByRole('dialog', { name: 'Filtros' })
    await user.selectOptions(within(sheet).getByRole('combobox', { name: 'Resultado' }), 'Denegado')
    await waitFor(() => expect(urlParams().get('result')).toBe('Denegado'))
  })

  it('tocar una fila abre el detalle como página completa; Volver lo cierra', async () => {
    stubViewport(false)
    const user = userEvent.setup()
    renderView()

    await user.click((await screen.findAllByRole('link'))[0])

    const dialog = await screen.findByRole('dialog', { name: 'Detalle del paso de vehículo' })
    expect(await within(dialog).findByRole('heading', { name: /Entró a las/ })).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Volver' }))
    await waitFor(() => expect(urlParams().has('item')).toBe(false))
  })
})
