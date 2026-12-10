import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axiosError, routeGet, type Route as TestRoute } from '@/test/traceFixtures'
import { makeAuditRow } from '@/test/auditFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { AuditLogRow } from '@/types/audit'
import { AuditLogsView } from './AuditLogsView'

const http = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: http }))

const session = vi.hoisted(() => ({ isSuperAdmin: false }))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: () => true,
    hasAnyPermission: () => true,
    isSuperAdmin: session.isSuperAdmin,
  }),
}))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const download = vi.hoisted(() => ({ saveBlobAsFile: vi.fn() }))
vi.mock('@/helpers/download', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/helpers/download')>()),
  saveBlobAsFile: download.saveBlobAsFile,
}))

const todayAt = (hours: number, minutes: number) => new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate(), hours, minutes).toISOString()
const daysAgoAt = (days: number, hours: number) => {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, hours, 0).toISOString()
}

const CAMERA_CHANGE = makeAuditRow({
  createdAt: todayAt(0, 5),
  oldValue: { id: 'cam-1', enableLpr: false },
  newValue: { id: 'cam-1', enableLpr: true },
})
const GATE_OPEN = makeAuditRow({
  createdAt: todayAt(0, 3),
  module: 'DIGITAL_CONCIERGE',
  action: 'CREATE',
  entityType: 'ManualAccessOpen',
  entityLabel: 'Portón vehicular',
  entityId: 'open-1',
  user: { id: 'user-2', name: 'Pedro Soto', email: 'pedro.soto@sanlorenzo.cl' },
  actorRoles: ['Conserje'],
})
const YESTERDAY_LOGIN = makeAuditRow({
  createdAt: daysAgoAt(1, 9),
  module: 'AUTH',
  action: 'LOGIN',
  entityType: 'User',
  entityLabel: null,
  entityId: null,
})

interface Calls {
  list: Array<Record<string, unknown>>
  stats: Array<Record<string, unknown>>
  people: Array<Record<string, unknown>>
}

function setup(options: { rows?: AuditLogRow[]; total?: number; stats?: Record<string, unknown>; entry?: AuditLogRow | null; extraRoutes?: TestRoute[] } = {}) {
  const rows = options.rows ?? [CAMERA_CHANGE, GATE_OPEN, YESTERDAY_LOGIN]
  const calls: Calls = { list: [], stats: [], people: [] }
  http.get.mockImplementation(
    routeGet([
      ...(options.extraRoutes ?? []),
      [
        '/audit',
        (config) => {
          calls.list.push(config?.params ?? {})
          const params = config?.params ?? {}
          const limit = Number(params.limit ?? 40)
          const page = Number(params.page ?? 1)
          return {
            data: rows.slice((page - 1) * limit, page * limit),
            meta: { total: options.total ?? rows.length, page, limit, totalPages: Math.ceil((options.total ?? rows.length) / limit) },
          }
        },
      ],
      [
        '/audit/stats',
        (config) => {
          calls.stats.push(config?.params ?? {})
          return { totalLogs: 312, people: 9, manualOpenings: 14, failedLogins: null, moduleStats: [], topUsers: [], ...options.stats }
        },
      ],
      [
        '/audit/people',
        (config) => {
          calls.people.push(config?.params ?? {})
          return [{ id: 'user-1', name: 'Carla Rojas' }, { id: 'user-2', name: 'Pedro Soto' }]
        },
      ],
      ['/audit/catalog', () => ({ kinds: [], modules: [{ module: 'CAMERAS', emitted: true }, { module: 'MEDIAMTX', emitted: false }], actions: [], entityTypes: [] })],
      [/^\/audit\/[0-9a-f-]{36}$/, () => (options.entry === undefined ? '' : options.entry)],
      ['/onboarding/condominiums', () => [{ id: '3f1c2a52-0d0f-4c3e-9d57-1d4c3c2f9a10', name: 'San Lorenzo', slug: 'san-lorenzo' }]],
    ]),
  )
  return calls
}

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="url">{location.search}</output>
}

function renderView(route = '/settings/audit') {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/settings/audit" element={<AuditLogsView />} />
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
  session.isSuperAdmin = false
})

describe('AuditLogsView: lista', () => {
  it('muestra la bitácora como frases agrupadas por día, y pide 40 por página sin consultas', async () => {
    const calls = setup()
    renderView()

    expect((await screen.findAllByText('Carla Rojas', { selector: 'b' })).length).toBeGreaterThan(0)
    expect(screen.getByRole('link', { name: /Pedro Soto abrió el portón a mano/ })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Carla Rojas inició sesión/ })).toBeInTheDocument()
    // Hoy y ayer en su propio encabezado.
    expect(screen.getByRole('heading', { name: /^Hoy, / })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /^Ayer, / })).toBeInTheDocument()

    const first = calls.list[0]
    expect(first.limit).toBe(40)
    expect(first.page).toBe(1)
    expect(first).not.toHaveProperty('kind')
    expect(first).not.toHaveProperty('includeReads')
    expect(first.startDate).toEqual(expect.any(String))
    expect(first.endDate).toEqual(expect.any(String))
    // Es la vista de un administrador: no manda condominio.
    expect(first).not.toHaveProperty('organizationId')
  })

  it('totales del período: acciones, personas y aperturas; los ingresos fallidos solo si el servidor los entrega', async () => {
    setup()
    renderView()
    const totals = await screen.findByText('acciones', { selector: 'dt' })
    const list = totals.closest('dl') as HTMLElement
    expect(await within(list).findByText('312')).toBeInTheDocument()
    expect(within(list).getByText('personas')).toBeInTheDocument()
    expect(within(list).getByText('aperturas a mano')).toBeInTheDocument()
    expect(within(list).queryByText('ingresos fallidos')).toBeNull()
  })

  it('"Ver más" pide la página siguiente y dice cuántos se ven', async () => {
    const many = Array.from({ length: 50 }, (_, index) => makeAuditRow({ createdAt: todayAt(0, 0), entityLabel: `Cámara ${index}` }))
    const calls = setup({ rows: many })
    renderView()
    expect(await screen.findByText('Mostrando 40 de 50')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Ver más' }))
    expect(await screen.findByText('Mostrando 50 de 50')).toBeInTheDocument()
    expect(calls.list.map((call) => call.page)).toContain(2)
  })

  it('el super administrador ve los ingresos fallidos, el filtro de condominio y la etiqueta de cada fila', async () => {
    session.isSuperAdmin = true
    setup({
      stats: { failedLogins: 2 },
      rows: [{ ...CAMERA_CHANGE, organization: { id: 'o1', name: 'San Lorenzo' } }],
    })
    renderView()
    expect(await screen.findByText('ingresos fallidos')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Condominio' })).toBeInTheDocument()
    expect((await screen.findAllByText('San Lorenzo')).length).toBeGreaterThan(0)
  })

  it('el administrador no ve el filtro de condominio', async () => {
    setup()
    renderView()
    await screen.findByText('312')
    expect(screen.queryByRole('combobox', { name: 'Condominio' })).toBeNull()
  })

  it('el condominio elegido llega al servidor solo para el super administrador', async () => {
    session.isSuperAdmin = true
    const calls = setup()
    renderView('/settings/audit?org=3f1c2a52-0d0f-4c3e-9d57-1d4c3c2f9a10')
    await screen.findByText('312')
    expect(calls.list[0].organizationId).toBe('3f1c2a52-0d0f-4c3e-9d57-1d4c3c2f9a10')
    expect(calls.stats[0].organizationId).toBe('3f1c2a52-0d0f-4c3e-9d57-1d4c3c2f9a10')
  })
})

describe('AuditLogsView: filtros y URL', () => {
  it('el tipo "Sesiones" se pide al servidor y queda en la URL', async () => {
    const calls = setup()
    renderView()
    await screen.findByText('312')
    await userEvent.click(screen.getByRole('button', { name: 'Sesiones' }))
    await waitFor(() => expect(calls.list.some((call) => call.kind === 'sessions')).toBe(true))
    expect(screen.getByTestId('url')).toHaveTextContent('kind=sessions')
  })

  it('los totales del período se piden SIN el tipo: no cambian ni desaparecen al elegir "Cambios" o "Sesiones"', async () => {
    const calls = setup()
    renderView('/settings/audit?person=user-1&area=CAMERAS&action=UPDATE&reads=1')
    await screen.findByText('312')
    await userEvent.click(screen.getByRole('button', { name: 'Cambios' }))
    await waitFor(() => expect(calls.list.some((call) => call.kind === 'changes')).toBe(true))
    await userEvent.click(screen.getByRole('button', { name: 'Sesiones' }))
    await waitFor(() => expect(calls.list.some((call) => call.kind === 'sessions')).toBe(true))

    // Ninguna petición de totales lleva el tipo...
    expect(calls.stats.length).toBeGreaterThan(0)
    expect(calls.stats.every((call) => !('kind' in call))).toBe(true)
    // ...pero todas respetan persona, área, acción, consultas y período.
    expect(calls.stats.every((call) => call.userId === 'user-1' && call.module === 'CAMERAS' && call.action === 'UPDATE' && call.includeReads === true)).toBe(true)
    expect(calls.stats.every((call) => typeof call.startDate === 'string' && typeof call.endDate === 'string')).toBe(true)
    // Y los números siguen ahí.
    expect(screen.getByText('312')).toBeInTheDocument()
    expect(screen.getByText('aperturas a mano')).toBeInTheDocument()
  })

  it('el filtro "Acción" ofrece las acciones con emisor, en español, y llega al servidor y a la URL', async () => {
    const calls = setup({ extraRoutes: [['/audit/catalog', () => ({ kinds: [], modules: [], actions: [{ action: 'LOGIN_FAILED', emitted: true }, { action: 'ROLE_ASSIGN', emitted: false }], entityTypes: [] })]] })
    renderView()
    await screen.findByText('312')
    const select = screen.getByRole('combobox', { name: 'Acción' })
    await waitFor(() => expect(within(select).getByRole('option', { name: 'Inicio de sesión fallido' })).toBeInTheDocument())
    expect(within(select).queryByRole('option', { name: 'Asignar rol' })).toBeNull()
    await userEvent.selectOptions(select, 'LOGIN_FAILED')
    await waitFor(() => expect(calls.list.some((call) => call.action === 'LOGIN_FAILED')).toBe(true))
    expect(calls.stats.some((call) => call.action === 'LOGIN_FAILED')).toBe(true)
    expect(screen.getByTestId('url')).toHaveTextContent('action=LOGIN_FAILED')
  })

  it('sin catálogo del servidor ofrece las 28 acciones con emisor', async () => {
    setup({ extraRoutes: [['/audit/catalog', () => ({ kinds: [], modules: [], actions: [], entityTypes: [] })]] })
    renderView()
    await screen.findByText('312')
    const select = screen.getByRole('combobox', { name: 'Acción' })
    expect(within(select).getAllByRole('option')).toHaveLength(29)
    expect(within(select).getByRole('option', { name: 'Exportación de datos personales' })).toBeInTheDocument()
    expect(within(select).getByRole('option', { name: 'Solicitud de invitación' })).toBeInTheDocument()
    expect(within(select).getByRole('option', { name: 'Aprobación de invitación' })).toBeInTheDocument()
  })

  it('"Incluir consultas" explica que la búsqueda de patentes es una consulta', async () => {
    setup()
    renderView()
    await screen.findByText('312')
    expect(screen.getByText('Incluir consultas').closest('label')).toHaveAttribute('title', expect.stringContaining('buscar una patente en el historial de accesos'))
  })

  it('"Lo más activo" muestra el área y la persona con más acciones, y cada una filtra', async () => {
    const calls = setup({
      stats: {
        moduleStats: [
          { module: 'AUTH', count: 40 },
          { module: 'CAMERAS', count: 120 },
        ],
        topUsers: [
          { userId: 'user-2', name: 'Pedro Soto', email: 'pedro.soto@sanlorenzo.cl', count: 30 },
          { userId: 'user-1', name: 'Carla Rojas', email: 'carla.rojas@sanlorenzo.cl', count: 45 },
        ],
      },
    })
    renderView()
    const area = await screen.findByRole('button', { name: /Ver solo el área Cámaras, 120 acciones/ })
    expect(screen.getByRole('button', { name: /Ver solo lo que hizo Carla Rojas, 45 acciones/ })).toBeInTheDocument()
    expect(screen.getByText('Lo más activo:')).toBeInTheDocument()
    await userEvent.click(area)
    await waitFor(() => expect(calls.list.some((call) => call.module === 'CAMERAS')).toBe(true))
    expect(screen.getByTestId('url')).toHaveTextContent('area=CAMERAS')
    // Con el área ya elegida la línea no la repite.
    expect(screen.queryByRole('button', { name: /Ver solo el área/ })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: /Ver solo lo que hizo Carla Rojas/ }))
    await waitFor(() => expect(calls.list.some((call) => call.userId === 'user-1')).toBe(true))
    expect(screen.getByTestId('url')).toHaveTextContent('person=user-1')
  })

  it('sin datos de actividad la línea "Lo más activo" no aparece', async () => {
    setup()
    renderView()
    await screen.findByText('312')
    expect(screen.queryByText('Lo más activo:')).toBeNull()
  })

  it('"Incluir consultas" envía includeReads', async () => {
    const calls = setup()
    renderView()
    await screen.findByText('312')
    await userEvent.click(screen.getByRole('switch', { name: 'Incluir consultas' }))
    await waitFor(() => expect(calls.list.some((call) => call.includeReads === true)).toBe(true))
    expect(screen.getByTestId('url')).toHaveTextContent('reads=1')
  })

  it('la persona se elige de la lista del servidor', async () => {
    const calls = setup()
    renderView()
    await screen.findByText('312')
    const person = await screen.findByRole('combobox', { name: 'Persona' })
    await waitFor(() => expect(within(person).getByRole('option', { name: 'Pedro Soto' })).toBeInTheDocument())
    await userEvent.selectOptions(person, 'user-2')
    await waitFor(() => expect(calls.list.some((call) => call.userId === 'user-2')).toBe(true))
  })

  it('el área ofrece solo los módulos con emisor del catálogo', async () => {
    setup()
    renderView()
    const area = await screen.findByRole('combobox', { name: 'Área' })
    await waitFor(() => expect(within(area).queryByRole('option', { name: 'Cámaras' })).toBeInTheDocument())
    expect(within(area).queryByRole('option', { name: /Servidor de video/ })).toBeNull()
  })

  it('la búsqueda espera a que termines de escribir y va al servidor', async () => {
    const calls = setup()
    renderView()
    await screen.findByText('312')
    const before = calls.list.length
    await userEvent.type(screen.getByRole('searchbox', { name: 'Buscar por persona o acción' }), 'portón')
    // Sin una petición por tecla.
    expect(calls.list.length).toBe(before)
    await waitFor(() => expect(calls.list.some((call) => call.search === 'portón')).toBe(true), { timeout: 2000 })
    expect(screen.getByTestId('url')).toHaveTextContent('q=port')
  })

  it('el estado de la URL se aplica al abrir', async () => {
    const calls = setup()
    renderView('/settings/audit?kind=gate&range=yesterday&area=CAMERAS&q=hola')
    await screen.findByText('312')
    expect(calls.list[0]).toMatchObject({ kind: 'gate', module: 'CAMERAS', search: 'hola' })
    expect(screen.getByRole('button', { name: 'Ayer', pressed: true })).toBeInTheDocument()
  })

  it('"Limpiar" vuelve a lo inicial', async () => {
    setup()
    renderView('/settings/audit?kind=gate&reads=1')
    await screen.findByText('312')
    await userEvent.click(screen.getByRole('button', { name: 'Limpiar' }))
    await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent(/^$/))
  })

  it('"Ver todo lo que pasó con esta cámara" filtra por esa cámara', async () => {
    const calls = setup({ rows: [CAMERA_CHANGE] })
    renderView()
    await userEvent.click(await screen.findByRole('link', { name: /Carla Rojas cambió la cámara Portón 1/ }))
    await userEvent.click(await screen.findByRole('link', { name: /Ver todo lo que pasó con esta cámara/ }))
    await waitFor(() => expect(calls.list.some((call) => call.entityType === 'Camera' && call.entityId === 'cam-1')).toBe(true))
    expect(screen.getByRole('button', { name: /Quitar el filtro: solo esta cámara/ })).toBeInTheDocument()
  })
})

describe('AuditLogsView: detalle', () => {
  it('abrir una fila pone el registro en la URL y muestra qué cambió', async () => {
    setup()
    renderView()
    await userEvent.click(await screen.findByRole('link', { name: /Carla Rojas cambió la cámara Portón 1/ }))
    const panel = await screen.findByRole('complementary', { name: 'Detalle del registro' })
    expect(screen.getByTestId('url')).toHaveTextContent(`item=${CAMERA_CHANGE.id}`)
    expect(within(panel).getByRole('heading', { name: 'Carla Rojas cambió la cámara Portón 1' })).toBeInTheDocument()
    expect(within(panel).getByText('Lectura de patentes')).toBeInTheDocument()
    expect(within(panel).getByText('Apagada')).toBeInTheDocument()
    expect(within(panel).getByText('Encendida')).toBeInTheDocument()
    expect(within(panel).getByText('Chrome en Windows')).toBeInTheDocument()
    // La IP se muestra como la entrega el servidor (aquí completa: la vista de un super administrador).
    expect(within(panel).getByText('IP 190.12.34.12')).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'Datos técnicos' })).toBeInTheDocument()
  })

  it('una IP que el servidor ya enmascaró se muestra igual y se dice parcial, sin enmascararla otra vez', async () => {
    const masked = { ...CAMERA_CHANGE, metadata: { ...CAMERA_CHANGE.metadata, ip: '190.•••.•••.12' } }
    setup({ rows: [masked] })
    renderView()
    await userEvent.click(await screen.findByRole('link', { name: /Carla Rojas cambió la cámara Portón 1/ }))
    const panel = await screen.findByRole('complementary', { name: 'Detalle del registro' })
    expect(within(panel).getByText('IP parcial 190.•••.•••.12')).toBeInTheDocument()
  })

  it('el correo de una cuenta anonimizada no se muestra en el detalle, y el de una normal sí', async () => {
    const anonymized = { ...CAMERA_CHANGE, user: { id: 'user-9', name: 'Usuario eliminado', email: 'deleted+9f3a@vigilia.invalid' } }
    setup({ rows: [anonymized, GATE_OPEN] })
    renderView()
    await userEvent.click(await screen.findByRole('link', { name: /Usuario eliminado cambió la cámara Portón 1/ }))
    const panel = await screen.findByRole('complementary', { name: 'Detalle del registro' })
    expect(within(panel).getByText('Usuario eliminado', { selector: 'span' })).toBeInTheDocument()
    expect(within(panel).queryByText(/vigilia\.invalid/)).toBeNull()
    await userEvent.click(screen.getByRole('link', { name: /Pedro Soto abrió el portón a mano/ }))
    const second = await screen.findByRole('complementary', { name: 'Detalle del registro' })
    expect(await within(second).findByText('pedro.soto@sanlorenzo.cl')).toBeInTheDocument()
  })

  it('cerrar el detalle devuelve el foco a la fila', async () => {
    setup()
    renderView()
    const row = await screen.findByRole('link', { name: /Carla Rojas cambió la cámara Portón 1/ })
    await userEvent.click(row)
    await userEvent.click(await screen.findByRole('button', { name: 'Cerrar detalle' }))
    await waitFor(() => expect(row).toHaveFocus())
    expect(screen.getByTestId('url')).not.toHaveTextContent('item=')
  })

  it('un enlace directo a un registro que no está en la lista lo pide al servidor', async () => {
    const entry = makeAuditRow({ createdAt: daysAgoAt(40, 10), entityLabel: 'Cámara vieja' })
    setup({ entry })
    renderView(`/settings/audit?item=${entry.id}`)
    expect(await screen.findByRole('heading', { name: 'Carla Rojas cambió la cámara Cámara vieja' })).toBeInTheDocument()
  })

  it('un registro que no existe o no es tuyo se dice con claridad', async () => {
    setup({ entry: null })
    renderView('/settings/audit?item=3f1c2a52-0d0f-4c3e-9d57-1d4c3c2f9a99')
    expect(await screen.findByText('No encontramos este registro')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Volver a la lista' })).toBeInTheDocument()
  })

  it('sin registro elegido, el panel lo invita a elegir', async () => {
    setup()
    renderView()
    expect(await screen.findByText('Elige un registro para ver su detalle.')).toBeInTheDocument()
  })

  it('la cuenta anonimizada no muestra el correo marcador', async () => {
    const row = makeAuditRow({ user: { id: 'u', name: 'Usuario eliminado', email: 'deleted+abc@vigilia.invalid' } })
    setup({ rows: [row] })
    renderView(`/settings/audit?item=${row.id}`)
    const panel = await screen.findByRole('complementary', { name: 'Detalle del registro' })
    expect(within(panel).getByText('Usuario eliminado')).toBeInTheDocument()
    expect(within(panel).queryByText(/vigilia\.invalid/)).toBeNull()
  })

  it('un ingreso fallido no tiene persona y muestra el correo enmascarado', async () => {
    const row = makeAuditRow({
      module: 'AUTH',
      action: 'LOGIN_FAILED',
      entityType: 'User',
      entityLabel: null,
      entityId: null,
      userId: null,
      user: null,
      actorRoles: [],
      newValue: { attemptedEmail: 'c***@gmail.com', reason: 'INVALID_PASSWORD' },
      organization: null,
    })
    session.isSuperAdmin = true
    setup({ rows: [row] })
    renderView(`/settings/audit?item=${row.id}`)
    const panel = await screen.findByRole('complementary', { name: 'Detalle del registro' })
    expect(within(panel).getByRole('heading', { name: 'Alguien intentó entrar con c•••@gmail.com' })).toBeInTheDocument()
    expect(within(panel).getByText('Alguien sin sesión iniciada')).toBeInTheDocument()
    expect(within(panel).getByText('Contraseña incorrecta')).toBeInTheDocument()
  })

  it('una apertura del portón es una acción, no una edición', async () => {
    setup()
    renderView(`/settings/audit?item=${GATE_OPEN.id}`)
    const panel = await screen.findByRole('complementary', { name: 'Detalle del registro' })
    expect(within(panel).getByText(/no una edición/)).toBeInTheDocument()
    expect(within(panel).queryByText('Antes')).toBeNull()
  })

  it('un cambio sin valor anterior lo dice y no muestra un valor técnico', async () => {
    const row = makeAuditRow({
      module: 'FAMILIES',
      action: 'UPDATE',
      entityType: 'Family',
      entityLabel: 'Unidad A-101',
      oldValue: null,
      newValue: { id: 'f1', active: true, memberCount: 3 },
    })
    setup({ rows: [row] })
    renderView(`/settings/audit?item=${row.id}`)
    const panel = await screen.findByRole('complementary', { name: 'Detalle del registro' })
    expect(within(panel).getByText('No quedó registrado el valor anterior.')).toBeInTheDocument()
    expect(within(panel).getByText('Miembros')).toBeInTheDocument()
    expect(within(panel).queryByText(/REDACTED/)).toBeNull()
  })

  it('un registro fallido se marca como "No se completó"', async () => {
    const row = makeAuditRow({ description: 'Cámara eliminada del sistema - FAILED: boom', metadata: { statusCode: 500 }, action: 'DELETE' })
    setup({ rows: [row] })
    renderView(`/settings/audit?item=${row.id}`)
    const panel = await screen.findByRole('complementary', { name: 'Detalle del registro' })
    expect(within(panel).getByText(/No se completó\. No se aplicó ningún cambio\./)).toBeInTheDocument()
    expect(screen.queryByText(/boom/)).toBeNull()
  })
})

describe('AuditLogsView: estados', () => {
  it('cargando: esqueleto de línea de tiempo', async () => {
    http.get.mockImplementation(() => new Promise(() => undefined))
    renderView()
    expect(await screen.findByText('Cargando la bitácora')).toBeInTheDocument()
  })

  it('error de carga: se dice y se puede reintentar', async () => {
    let fail = true
    setup({ extraRoutes: [['/audit', () => (fail ? axiosError(500, 'El servidor no responde') : { data: [], meta: { total: 0, page: 1, limit: 40, totalPages: 0 } })]] })
    renderView()
    expect(await screen.findByText('No pudimos cargar los registros')).toBeInTheDocument()
    fail = false
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByText('No hubo actividad en este período')).toBeInTheDocument()
  })

  it('período sin actividad: ofrece mirar 30 días', async () => {
    const calls = setup({ rows: [] })
    renderView()
    await userEvent.click(await screen.findByRole('button', { name: 'Ver los últimos 30 días' }))
    await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent('range=30d'))
    expect(calls.list.length).toBeGreaterThan(1)
  })

  it('con filtros y sin resultados: "Limpiar filtros" vuelve atrás', async () => {
    setup({ rows: [] })
    renderView('/settings/audit?kind=privacy')
    expect(await screen.findByText('Ningún registro coincide')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Limpiar filtros' }))
    await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent(/^$/))
  })

  it('rango inválido: se explica y no se consulta', async () => {
    const calls = setup()
    renderView('/settings/audit?range=custom&from=2026-12-05&to=2026-12-01')
    expect(await screen.findByText('Revisa las fechas')).toBeInTheDocument()
    expect(calls.list).toHaveLength(0)
  })

  it('el período "Otro" se aplica con el botón y respeta el tope de 90 días', async () => {
    const calls = setup()
    renderView()
    await screen.findByText('312')
    await userEvent.click(screen.getByRole('button', { name: 'Otro' }))
    expect(screen.getByText('Hasta 90 días por consulta.')).toBeInTheDocument()
    const before = calls.list.length
    await userEvent.click(screen.getByRole('button', { name: 'Aplicar' }))
    await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent('range=custom'))
    expect(calls.list.length).toBeGreaterThan(before)
  })

  it('el período "Otro" con fechas invertidas no se aplica', async () => {
    setup()
    renderView()
    await screen.findByText('312')
    await userEvent.click(screen.getByRole('button', { name: 'Otro' }))
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2999-01-01' } })
    expect(screen.getByRole('alert')).toHaveTextContent('La fecha de inicio no puede ser después de la final.')
    expect(screen.getByRole('button', { name: 'Aplicar' })).toBeDisabled()
  })
})

describe('AuditLogsView: exportar', () => {
  it('exporta lo filtrado y avisa', async () => {
    setup()
    renderView('/settings/audit?kind=changes')
    await screen.findByText('312')
    await userEvent.click(screen.getByRole('button', { name: 'Exportar' }))
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Registros exportados'))
    const [blob, filename] = download.saveBlobAsFile.mock.calls[0] as [Blob, string]
    expect(filename).toMatch(/^auditoria_\d{4}-\d{2}-\d{2}\.csv$/)
    const text = await blob.text()
    expect(text).toContain('Carla Rojas cambió la cámara Portón 1')
  })

  it('con más de 5.000 exporta los primeros y lo dice', async () => {
    const page = Array.from({ length: 200 }, () => makeAuditRow({ createdAt: todayAt(1, 0) }))
    http.get.mockImplementation(
      routeGet([
        ['/audit', (config) => ({ data: page, meta: { total: 12340, page: Number(config?.params?.page ?? 1), limit: Number(config?.params?.limit ?? 40), totalPages: 62 } })],
        ['/audit/stats', () => ({ totalLogs: 12340, people: 1, manualOpenings: 0, failedLogins: null, moduleStats: [], topUsers: [] })],
        ['/audit/people', () => []],
        ['/audit/catalog', () => ({ kinds: [], modules: [], actions: [], entityTypes: [] })],
      ]),
    )
    renderView()
    await screen.findByText('12.340', { selector: 'dd' })
    await userEvent.click(screen.getByRole('button', { name: 'Exportar' }))
    await waitFor(() => expect(toastMock.info).toHaveBeenCalledWith('Se exportaron los primeros 5.000 de 12.340. Acota el período para el resto.'))
    const [blob] = download.saveBlobAsFile.mock.calls[0] as [Blob, string]
    const lines = (await blob.text()).split('\r\n').filter(Boolean)
    expect(lines).toHaveLength(5001)
  })

  it('sin registros no baja un archivo vacío', async () => {
    setup({ rows: [] })
    renderView()
    await screen.findByText('No hubo actividad en este período')
    await userEvent.click(screen.getByRole('button', { name: 'Exportar' }))
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('No hay registros para exportar con estos filtros.'))
    expect(download.saveBlobAsFile).not.toHaveBeenCalled()
  })

  it('si falla, lo dice', async () => {
    setup({ extraRoutes: [] })
    renderView()
    await screen.findByText('312')
    http.get.mockImplementation(async () => {
      throw axiosError(500, 'boom')
    })
    await userEvent.click(screen.getByRole('button', { name: 'Exportar' }))
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('No se pudieron exportar los registros. Inténtalo de nuevo.'))
  })
})
