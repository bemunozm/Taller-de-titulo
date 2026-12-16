import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  makeFaceCropWire,
  makeFaceReviewConfirmedPersonWire,
  makeFaceReviewDecisionWire,
  makeFaceReviewItemWire,
  makeFaceReviewLatestConfigWire,
  makeFaceReviewMetricsWire,
  makeFaceReviewPersonWire,
  makeFaceReviewProposalWire,
  makeFaceShotWire,
  makeHiddenFaceReviewItemWire,
  makeHiddenIdentificationWire,
} from '@/test/faceReviewFixtures'
import { imageBlob } from '@/test/imageBlob'
import { renderWithProviders } from '@/test/renderWithProviders'
import { FaceReviewView } from './FaceReviewView'

const apiMock = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))
vi.mock('@/api/OnboardingAPI', () => ({
  listCondominiums: vi.fn(async () => [
    { id: 'org-1', name: 'Condominio San Lorenzo', slug: 'san-lorenzo' },
    { id: 'org-2', name: 'Los Aromos', slug: 'los-aromos' },
  ]),
}))

const session = vi.hoisted(() => ({ permissions: [] as string[], isSuperAdmin: false }))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (permission: string) => session.permissions.includes(permission),
    hasAnyPermission: (...permissions: string[]) => permissions.some((permission) => session.permissions.includes(permission)),
    hasAllPermissions: (...permissions: string[]) => permissions.every((permission) => session.permissions.includes(permission)),
    hasRole: () => false,
    hasAnyRole: () => false,
    isSuperAdmin: session.isSuperAdmin,
    userPermissions: session.permissions,
    user: { id: 'admin-1', name: 'Admin' },
    isLoading: false,
  }),
}))

const ADMIN_PERMISSIONS = ['biometrics.review', 'detections.read', 'condominium.view-all', 'biometrics.manage', 'users.read', 'users.update']

const http = (status: number, data: unknown = {}) => Object.assign(new Error('x'), { isAxiosError: true, response: { status, data } })

interface Server {
  passages: Record<string, unknown>[]
  pendingCount: number | null
  people: Record<string, unknown>[]
  metrics: Record<string, unknown>
  duplicates: Record<string, unknown>
  cameras: { id: string; name: string }[]
  missingFaces: Set<string>
  putResponse: (id: string, body: { outcome: string; userId?: string }) => unknown
  putError: { status: number; data: unknown } | null
}

let server: Server

function makeServer(): Server {
  return {
    passages: [makeHiddenFaceReviewItemWire({ passageId: 'p1' }), makeHiddenFaceReviewItemWire({ passageId: 'p2', crossedAt: '2026-12-10T09:00:00.000Z' })],
    pendingCount: 2,
    people: [
      makeFaceReviewPersonWire({ userId: 'u1', name: 'Ana Pérez' }),
      makeFaceReviewPersonWire({ userId: 'u2', name: 'Pedro Soto', unit: { id: 'un-5', identifier: '5' }, family: { id: 'fa-9', name: 'Familia Soto' } }),
    ],
    metrics: makeFaceReviewMetricsWire(),
    duplicates: { items: [], minSimilarity: 0.55, peopleCompared: 10, peopleTruncated: false, pairsTruncated: false },
    cameras: [{ id: 'cam-1', name: 'Acceso peatonal' }],
    missingFaces: new Set(),
    putResponse: (id, body) =>
      makeFaceReviewItemWire({
        passageId: id,
        review: makeFaceReviewDecisionWire({ outcome: body.outcome, confirmed: body.userId ? { id: body.userId, name: body.userId === 'u1' ? 'Ana Pérez' : 'Pedro Soto' } : null, proposalSeen: false }),
      }),
    putError: null,
  }
}

function install() {
  apiMock.get.mockImplementation(async (url: string, config?: { params?: Record<string, unknown> }) => {
    const params = config?.params ?? {}
    if (url === '/biometrics/review/passages') {
      const reviewed = params.reviewed
      const items = server.passages.filter((item) => (reviewed === true ? item.review !== null : reviewed === false ? item.review === null : true))
      return { data: { items, total: items.length, page: 1, limit: 25, pendingCount: server.pendingCount } }
    }
    if (/^\/biometrics\/review\/passages\/[^/]+\/proposal$/.test(url)) return { data: makeFaceReviewProposalWire({ passageId: url.split('/')[4] }) }
    if (url === '/biometrics/review/people') {
      const term = String(params.search ?? '').toLowerCase()
      return { data: { items: server.people.filter((person) => String(person.name).toLowerCase().includes(term)) } }
    }
    if (url === '/biometrics/review/metrics') return { data: server.metrics }
    if (url === '/biometrics/review/duplicates') return { data: server.duplicates }
    if (url === '/cameras') return { data: server.cameras }
    const image = /^\/pedestrian-passages\/([^/]+)\/(face|snapshot)$/.exec(url)
    if (image) {
      if (image[2] === 'face' && server.missingFaces.has(image[1])) throw http(404)
      return { data: imageBlob() }
    }
    throw http(404)
  })
  apiMock.put.mockImplementation(async (url: string, body: { outcome: string; userId?: string }) => {
    if (server.putError) throw http(server.putError.status, server.putError.data)
    return { data: server.putResponse(decodeURIComponent(url.split('/').pop() ?? ''), body) }
  })
}

const searchBox = () => screen.getByRole('combobox', { name: /Buscar persona registrada/ })
const calls = (pattern: RegExp) => apiMock.get.mock.calls.filter(([url]) => pattern.test(String(url)))
const paramsOf = (pattern: RegExp) => calls(pattern).map(([, config]) => (config as { params?: Record<string, unknown> } | undefined)?.params ?? {})

const queueRegion = () => screen.getByRole('region', { name: 'Pasos para revisar' })
const queueList = () => within(queueRegion()).getByRole('list')
const findQueueList = async () => within(await screen.findByRole('region', { name: 'Pasos para revisar' })).findByRole('list')

/** Nada se abre solo: por defecto la vista se abre ya en el paso p1 (como un enlace con ?passage=). */
async function renderView(route = '/settings/face-recognition', { select = true }: { select?: boolean } = {}) {
  const user = userEvent.setup()
  const withPassage = select && !route.includes('tab=') && !route.includes('passage=') ? `${route}${route.includes('?') ? '&' : '?'}passage=p1` : route
  const view = renderWithProviders(<FaceReviewView />, { route: withPassage })
  if (!route.includes('tab=')) await findQueueList()
  return { user, ...view }
}

beforeEach(() => {
  vi.clearAllMocks()
  session.permissions = ADMIN_PERMISSIONS
  session.isSuperAdmin = false
  server = makeServer()
  install()
})

describe('FaceReviewView: cabecera y lista', () => {
  it('muestra el título, la etiqueta, el aviso permanente y las tres secciones con los pendientes', async () => {
    await renderView()
    expect(screen.getByRole('heading', { level: 1, name: 'Reconocimiento en el acceso' })).toBeInTheDocument()
    expect(screen.getByText('En prueba')).toBeInTheDocument()
    expect(screen.getByText(/estos resultados no abren puertas ni avisan a nadie\. Se borran a los 30 días\./)).toBeInTheDocument()
    const sections = screen.getByRole('group', { name: 'Secciones' })
    expect(within(sections).getByRole('button', { name: 'Revisión, 2 pendientes' })).toBeInTheDocument()
    expect(within(sections).getByRole('button', { name: 'Resultados' })).toBeInTheDocument()
    expect(within(sections).getByRole('button', { name: 'Duplicados' })).toBeInTheDocument()
  })

  it('la lista no lleva imágenes; el detalle pide la foto y el recorte solo del paso elegido', async () => {
    const { user } = await renderView()
    const list = queueList()
    expect(list.querySelectorAll('img')).toHaveLength(0)
    await screen.findByRole('img', { name: /Recorte del rostro/ })
    expect(calls(/\/pedestrian-passages\/p1\/(face|snapshot)$/)).toHaveLength(2)
    expect(calls(/\/pedestrian-passages\/p2\//)).toHaveLength(0)

    await user.click(within(list).getAllByRole('button')[1])
    await waitFor(() => expect(calls(/\/pedestrian-passages\/p2\/face$/)).toHaveLength(1))
    expect(calls(/\/pedestrian-passages\/p2\/snapshot$/)).toHaveLength(1)
    expect(calls(/\/pedestrian-passages\/p1\/face$/)).toHaveLength(1)
  })

  it('cada fila dice la cámara, el sentido, cuándo y el estado; "Sin recorte" va anotado', async () => {
    server.passages = [makeHiddenFaceReviewItemWire({ passageId: 'p1', hasFace: false })]
    await renderView()
    const row = screen.getByRole('button', { name: /Acceso peatonal, Entró · .* · Sin recorte, Pendiente/ })
    expect(row).toHaveAttribute('aria-pressed', 'true')
  })

  it('el filtro de motivo está deshabilitado con pendientes y explica por qué; se habilita en revisados', async () => {
    const { user } = await renderView()
    const reason = screen.getByLabelText(/Motivo/)
    expect(reason).toBeDisabled()
    expect(screen.getByText('El motivo se puede filtrar solo en pasos revisados, para no revelar lo que propuso el sistema.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Revisados' }))
    await waitFor(() => expect(screen.getByLabelText(/Motivo/)).toBeEnabled())
    expect(paramsOf(/\/biometrics\/review\/passages$/).at(-1)).toMatchObject({ reviewed: true })
    await user.selectOptions(screen.getByLabelText(/Motivo/), 'low_score')
    await waitFor(() => expect(paramsOf(/\/biometrics\/review\/passages$/).at(-1)).toMatchObject({ reviewed: true, reason: 'low_score' }))
  })

  it('el filtro de cámara solo aparece con más de una cámara', async () => {
    await renderView()
    expect(screen.queryByLabelText(/Cámara/)).not.toBeInTheDocument()
  })

  it('con dos cámaras filtra por cámara', async () => {
    server.cameras = [
      { id: 'cam-1', name: 'Acceso peatonal' },
      { id: 'cam-2', name: 'Acceso norte' },
    ]
    const { user } = await renderView()
    await user.selectOptions(await screen.findByLabelText(/Cámara/), 'cam-2')
    await waitFor(() => expect(paramsOf(/\/biometrics\/review\/passages$/).at(-1)).toMatchObject({ cameraId: 'cam-2' }))
  })

  it('error de carga con reintento', async () => {
    apiMock.get.mockImplementation(async (url: string) => {
      if (url === '/biometrics/review/passages') throw http(500, { message: 'Internal server error' })
      throw http(404)
    })
    renderWithProviders(<FaceReviewView />, { route: '/settings/face-recognition' })
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar los pasos para revisar.')
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument()
  })

  it('sin pasos pendientes: estado vacío con el camino a Resultados', async () => {
    server.passages = []
    server.pendingCount = 0
    renderWithProviders(<FaceReviewView />, { route: '/settings/face-recognition' })
    expect(await screen.findByText('No hay pasos por revisar')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ver resultados' })).toBeInTheDocument()
  })
})

describe('FaceReviewView: revisión a ciegas', () => {
  it('la propuesta no se pide al montar ni al volver el foco a la ventana', async () => {
    await renderView()
    await screen.findByRole('img', { name: /Recorte del rostro/ })
    act(() => {
      window.dispatchEvent(new Event('focus'))
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(calls(/\/proposal$/)).toHaveLength(0)
    expect(screen.queryByText(/Propuesta del sistema/)).not.toBeInTheDocument()
    expect(screen.getByText('Decide mirando la foto y el recorte. Después verás lo que propuso el sistema.')).toBeInTheDocument()
    expect(screen.queryByText(/Corrige tu decisión/)).not.toBeInTheDocument()
  })

  it('"Ver lo que propuso el sistema" la pide una sola vez y deja la marca visible', async () => {
    const { user } = await renderView()
    await user.click(screen.getByRole('button', { name: 'Ver lo que propuso el sistema' }))
    expect(await screen.findByText(/Propuesta del sistema: Ana Pérez · 62,0/)).toBeInTheDocument()
    expect(screen.getByText(/La revisión quedará marcada como Revisado viendo la propuesta\./)).toBeInTheDocument()
    expect(calls(/\/proposal$/)).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: 'Ocultar la propuesta' }))
    expect(screen.queryByText(/Propuesta del sistema: Ana Pérez/)).not.toBeInTheDocument()
    expect(screen.getByText('Revisado viendo la propuesta')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Mostrar la propuesta' }))
    expect(screen.getByText(/Propuesta del sistema: Ana Pérez/)).toBeInTheDocument()
    expect(calls(/\/proposal$/)).toHaveLength(1)
  })

  it('nunca preselecciona a la persona propuesta, ni siquiera después de verla', async () => {
    const { user } = await renderView()
    await user.click(screen.getByRole('button', { name: 'Ver lo que propuso el sistema' }))
    await screen.findByText(/Propuesta del sistema: Ana Pérez/)
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeDisabled()
    expect(screen.queryByTestId('chosen-person')).not.toBeInTheDocument()
    expect(searchBox()).toHaveValue('')
  })

  it('un error al mostrar la propuesta se dice en línea y se puede reintentar', async () => {
    const { user } = await renderView()
    const original = apiMock.get.getMockImplementation()
    apiMock.get.mockImplementation(async (url: string, config?: unknown) => {
      if (/\/proposal$/.test(url)) throw http(500, { message: 'Internal server error' })
      return original?.(url, config)
    })
    await user.click(screen.getByRole('button', { name: 'Ver lo que propuso el sistema' }))
    expect(await screen.findByText('No pudimos mostrar la propuesta. Inténtalo de nuevo.')).toBeInTheDocument()
  })

  it('un 403 al revelar la propuesta muestra el mensaje del servidor y la propuesta sigue oculta', async () => {
    const { user } = await renderView()
    const original = apiMock.get.getMockImplementation()
    const message = 'Para revisar necesitas poder ver las fotos de los pasos. Pídeselo a la administración.'
    apiMock.get.mockImplementation(async (url: string, config?: unknown) => {
      if (/\/proposal$/.test(url)) throw http(403, { message })
      return original?.(url, config)
    })
    await user.click(screen.getByRole('button', { name: 'Ver lo que propuso el sistema' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.queryByText(/Propuesta del sistema: Ana Pérez/)).not.toBeInTheDocument()
    expect(screen.queryByText('No pudimos mostrar la propuesta. Inténtalo de nuevo.')).not.toBeInTheDocument()
  })
})

describe('FaceReviewView: decidir', () => {
  it('Guardar no se habilita hasta elegir; "No es nadie registrado" lo habilita', async () => {
    const { user } = await renderView()
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: /No es nadie registrado/ }))
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeEnabled()
  })

  it('el buscador espera una pausa y no consulta con menos de 2 caracteres', async () => {
    const { user } = await renderView()
    const search = searchBox()
    await user.type(search, 'a')
    expect(screen.getByText('Escribe al menos 2 letras para buscar.')).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(calls(/\/biometrics\/review\/people$/)).toHaveLength(0)

    await user.type(search, 'n')
    expect(calls(/\/biometrics\/review\/people$/)).toHaveLength(0)
    expect(await screen.findByRole('option', { name: /Ana Pérez/ }, { timeout: 2000 })).toBeInTheDocument()
    expect(calls(/\/biometrics\/review\/people$/)).toHaveLength(1)
    expect(paramsOf(/\/biometrics\/review\/people$/)[0]).toMatchObject({ search: 'an' })
    expect(screen.getByText('Solo aparecen personas con el rostro registrado.')).toBeInTheDocument()
  })

  async function choosePerson(user: ReturnType<typeof userEvent.setup>, term: string, name: RegExp) {
    await user.type(searchBox(), term)
    await user.click(await screen.findByRole('option', { name }, { timeout: 2000 }))
  }

  it('al guardar, la propuesta coincide: verde, con el parecido y los detalles técnicos plegados', async () => {
    server.putResponse = (id, body) =>
      makeFaceReviewItemWire({ passageId: id, review: makeFaceReviewDecisionWire({ confirmed: { id: body.userId ?? '', name: 'Ana Pérez' }, proposalSeen: false }) })
    const { user } = await renderView()
    await choosePerson(user, 'an', /Ana Pérez/)
    expect(screen.getByTestId('chosen-person')).toHaveTextContent('Ana Pérez')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(await screen.findByText('Coincide con el sistema')).toBeInTheDocument()
    expect(screen.getByText(/El sistema también dijo Ana Pérez · 62,0/)).toBeInTheDocument()
    expect(screen.getByText('Cuenta como un acierto del sistema en Resultados.')).toBeInTheDocument()
    const details = screen.getByText('Detalles técnicos').closest('details')
    expect(details).not.toHaveAttribute('open')
    expect(within(details as HTMLElement).getByText('5 de 7 recortes · margen 0,21 · umbral 0,40')).toBeInTheDocument()
    expect(apiMock.put).toHaveBeenCalledWith('/biometrics/review/passages/p1', { outcome: 'confirmed', userId: 'u1' }, expect.anything())
    expect(screen.getByText(/Tu decisión · Revisado por ti/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cambiar decisión' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Siguiente pendiente/ })).toBeInTheDocument()
  })

  it('la fila queda en la lista con su chip nuevo hasta pasar al siguiente', async () => {
    const { user } = await renderView()
    await choosePerson(user, 'an', /Ana Pérez/)
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    await screen.findByText('Coincide con el sistema')
    const list = queueList()
    expect(within(list).getAllByRole('button')).toHaveLength(2)
    expect(within(list).getAllByRole('button')[0]).toHaveAccessibleName(/Confirmada/)

    await user.click(screen.getByRole('button', { name: /Siguiente pendiente/ }))
    // La revisada sale de la lista de pendientes y el siguiente queda abierto.
    await waitFor(() => expect(within(list).getAllByRole('button')).toHaveLength(1))
    expect(within(list).getByRole('button')).toHaveAttribute('aria-pressed', 'true')
    expect(within(list).getByRole('button')).toHaveAccessibleName(/Pendiente/)
  })

  it('al guardar, el sistema había propuesto a otra persona: ámbar con su nombre', async () => {
    server.putResponse = (id, body) =>
      makeFaceReviewItemWire({
        passageId: id,
        identification: { ...makeHiddenIdentificationWire(), proposalHidden: false, matched: { id: 'u1', name: 'Ana Pérez' }, score: 0.41, margin: 0.1, votes: 4, frames: 5, reason: 'identified' },
        review: makeFaceReviewDecisionWire({ confirmed: { id: body.userId ?? '', name: 'Pedro Soto' }, proposalSeen: false }),
      })
    const { user } = await renderView()
    await choosePerson(user, 'pe', /Pedro Soto/)
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(await screen.findByText('El sistema había propuesto a otra persona')).toBeInTheDocument()
    expect(screen.getByText(/El sistema propuso a Ana Pérez · 41,0/)).toBeInTheDocument()
    expect(screen.getByText('Cuenta como un error del sistema en Resultados.')).toBeInTheDocument()
  })

  it('al guardar un paso que el sistema no identificó: neutro, con el motivo y sin guardar a quién se parecía', async () => {
    server.passages = [makeHiddenFaceReviewItemWire({ passageId: 'p1' })]
    server.putResponse = (id) =>
      makeFaceReviewItemWire({
        passageId: id,
        identification: { ...makeHiddenIdentificationWire(), proposalHidden: false, matched: null, score: 0.314, margin: 0.05, votes: 3, frames: 5, reason: 'low_score' },
        review: makeFaceReviewDecisionWire({ outcome: 'unknown', confirmed: null, proposalSeen: false }),
      })
    const { user } = await renderView()
    await user.click(screen.getByRole('button', { name: /No es nadie registrado/ }))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(await screen.findByText('El sistema tampoco identificó a nadie')).toBeInTheDocument()
    expect(screen.getByText(/Parecido insuficiente \(31,4/)).toBeInTheDocument()
    expect(screen.getByText('No se guarda a quién se parecía.')).toBeInTheDocument()
    expect(apiMock.put).toHaveBeenCalledWith('/biometrics/review/passages/p1', { outcome: 'unknown' }, expect.anything())
  })

  it('un error al guardar se dice en línea, con el mensaje del servidor', async () => {
    server.putError = { status: 400, data: { message: 'Esa persona no tiene su rostro registrado; marca el paso como "no es nadie registrado".' } }
    const { user } = await renderView()
    await choosePerson(user, 'an', /Ana Pérez/)
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(await screen.findByText(/Esa persona no tiene su rostro registrado/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeEnabled()
  })

  it('un error genérico del servidor no se muestra crudo', async () => {
    server.putError = { status: 500, data: { message: 'Internal server error' } }
    const { user } = await renderView()
    await user.click(screen.getByRole('button', { name: /No es nadie registrado/ }))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(await screen.findByText('No pudimos guardar tu revisión. Inténtalo de nuevo.')).toBeInTheDocument()
    expect(screen.queryByText(/Internal server error/)).not.toBeInTheDocument()
  })

  it('el detalle de un paso revisado muestra la casa y la familia de la persona confirmada junto al nombre', async () => {
    server.passages = [
      makeFaceReviewItemWire({
        passageId: 'p1',
        review: makeFaceReviewDecisionWire({ confirmed: makeFaceReviewConfirmedPersonWire({ id: 'u2', name: 'Pedro Soto', unit: { id: 'un-5', identifier: '5' }, family: { id: 'fa-9', name: 'Familia Soto' } }) }),
      }),
    ]
    await renderView('/settings/face-recognition?status=reviewed')
    expect(await screen.findByText('Pedro Soto · Casa 5 · Familia Soto')).toBeInTheDocument()
  })

  it('una persona confirmada sin casa ni familia (backend anterior) muestra solo el nombre', async () => {
    server.passages = [makeFaceReviewItemWire({ passageId: 'p1', review: makeFaceReviewDecisionWire({ confirmed: { id: 'u2', name: 'Pedro Soto' } }) })]
    await renderView('/settings/face-recognition?status=reviewed')
    expect(await screen.findByText('Pedro Soto')).toBeInTheDocument()
    expect(screen.queryByText(/Pedro Soto ·/)).not.toBeInTheDocument()
  })

  it('"Cambiar decisión" avisa antes de reabrir y parte de la decisión anterior, no de la propuesta', async () => {
    server.passages = [
      makeFaceReviewItemWire({
        passageId: 'p1',
        review: makeFaceReviewDecisionWire({ outcome: 'confirmed', confirmed: makeFaceReviewConfirmedPersonWire({ id: 'u2', name: 'Pedro Soto', unit: { id: 'un-5', identifier: '5' }, family: { id: 'fa-9', name: 'Familia Soto' } }), proposalSeen: false }),
      }),
    ]
    const { user } = await renderView('/settings/face-recognition?status=reviewed')
    await user.click(screen.getByRole('button', { name: 'Cambiar decisión' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Si cambias la decisión, esta revisión dejará de contar como a ciegas.')
    expect(screen.queryByRole('combobox', { name: /Buscar persona registrada/ })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Cambiar de todos modos' }))
    expect(screen.getByText('Corrige tu decisión mirando la foto y el recorte. Esta revisión ya no cuenta como hecha a ciegas.')).toBeInTheDocument()
    expect(screen.queryByText(/Después verás lo que propuso el sistema/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ver lo que propuso el sistema' })).not.toBeInTheDocument()
    expect(screen.getByTestId('chosen-person')).toHaveTextContent('Pedro Soto')
    expect(screen.getByTestId('chosen-person')).toHaveTextContent('Casa 5 · Familia Soto')
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeEnabled()
  })

  it('cambiar una revisión que ya no era a ciegas reabre sin avisar', async () => {
    server.passages = [makeFaceReviewItemWire({ passageId: 'p1', review: makeFaceReviewDecisionWire({ proposalSeen: true }) })]
    const { user } = await renderView('/settings/face-recognition?status=reviewed')
    await user.click(screen.getByRole('button', { name: 'Cambiar decisión' }))
    expect(screen.queryByText(/dejará de contar como a ciegas/)).not.toBeInTheDocument()
    expect(screen.getByText(/^Corrige tu decisión mirando la foto y el recorte/)).toBeInTheDocument()
    expect(screen.getByTestId('chosen-person')).toBeInTheDocument()
  })
})

describe('FaceReviewView: atajos de teclado', () => {
  it('con el foco en el buscador no se dispara ningún atajo', async () => {
    const { user } = await renderView()
    const search = searchBox()
    await user.click(search)
    await user.keyboard('2')
    expect(search).toHaveValue('2')
    expect(screen.getByRole('button', { name: /No es nadie registrado/ })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeDisabled()
  })

  it('fuera de un campo: "2" elige "No es nadie registrado" y deja el foco en Guardar', async () => {
    const { user } = await renderView()
    await user.keyboard('2')
    expect(screen.getByRole('button', { name: /No es nadie registrado/ })).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Guardar' })).toHaveFocus())
  })

  it('"3" elige "No se distingue" y "1" enfoca el buscador', async () => {
    const { user } = await renderView()
    await user.keyboard('3')
    expect(screen.getByRole('button', { name: /No se distingue/ })).toHaveAttribute('aria-pressed', 'true')
    await user.keyboard('1')
    expect(searchBox()).toHaveFocus()
  })

  it('con modificadores no hace nada', async () => {
    const { user } = await renderView()
    await user.keyboard('{Control>}2{/Control}')
    expect(screen.getByRole('button', { name: /No es nadie registrado/ })).toHaveAttribute('aria-pressed', 'false')
  })

  it('la flecha hacia abajo pasa al siguiente pendiente y lo anuncia', async () => {
    const { user } = await renderView()
    await user.keyboard('{ArrowDown}')
    const list = queueList()
    await waitFor(() => expect(within(list).getAllByRole('button')[1]).toHaveAttribute('aria-pressed', 'true'))
    expect(screen.getByText(/Paso siguiente: Acceso peatonal, Entró/)).toBeInTheDocument()
  })

  it('con un diálogo abierto (foto ampliada) los atajos no se disparan', async () => {
    const { user } = await renderView()
    await user.click(await screen.findByRole('button', { name: 'Ampliar el recorte del rostro' }))
    await screen.findByRole('dialog')
    await user.keyboard('2')
    expect(screen.getByRole('button', { name: /No es nadie registrado/, hidden: true })).toHaveAttribute('aria-pressed', 'false')
  })

  it('la pista de atajos está al pie del panel', async () => {
    await renderView()
    expect(screen.getByText('1 Confirmar · 2 No registrado · 3 No se distingue · ↓ Siguiente')).toBeInTheDocument()
  })
})

describe('FaceReviewView: sin recorte y sin permisos', () => {
  it('sin recorte solo permite "No se distingue"', async () => {
    server.passages = [makeHiddenFaceReviewItemWire({ passageId: 'p1', hasFace: false })]
    const { user } = await renderView()
    expect(screen.getAllByText('Sin recorte del rostro').length).toBeGreaterThan(0)
    expect(screen.getByText('Sin el recorte no se puede confirmar a una persona')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: /Buscar persona registrada/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /No es nadie registrado/ })).not.toBeInTheDocument()
    expect(calls(/\/face$/)).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: /Marcar como No se distingue/ }))
    await waitFor(() => expect(apiMock.put).toHaveBeenCalledWith('/biometrics/review/passages/p1', { outcome: 'unusable' }, expect.anything()))
  })

  it('un recorte que ya no está (404) cambia al mismo estado', async () => {
    server.missingFaces = new Set(['p1'])
    await renderView()
    expect(await screen.findByText('Sin el recorte no se puede confirmar a una persona')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: /Buscar persona registrada/ })).not.toBeInTheDocument()
  })

  it('sin permiso de imágenes no se puede decidir ni ver la propuesta, no pide ninguna imagen y lo dice', async () => {
    session.permissions = ['biometrics.review', 'biometrics.manage']
    await renderView()
    expect(screen.getByText('Para revisar necesitas poder ver las fotos de los pasos. Pídeselo a la administración.')).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(calls(/\/pedestrian-passages\//)).toHaveLength(0)
    expect(screen.queryByRole('combobox', { name: /Buscar persona registrada/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /No se distingue/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Guardar' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ver lo que propuso el sistema' })).not.toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(apiMock.put).not.toHaveBeenCalled()
    expect(calls(/\/proposal$/)).toHaveLength(0)
  })

  it('un 403 del servidor al guardar muestra su mensaje', async () => {
    server.putError = { status: 403, data: { message: 'Para revisar necesitas poder ver las fotos de los pasos. Pídeselo a la administración.' } }
    const { user } = await renderView()
    await user.click(screen.getByRole('button', { name: /No es nadie registrado/ }))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Para revisar necesitas poder ver las fotos de los pasos. Pídeselo a la administración.')
  })
})

describe('FaceReviewView: resultados', () => {
  it('con pocos pasos evaluados avisa que son orientativas y no destaca porcentajes ni la tabla', async () => {
    server.metrics = makeFaceReviewMetricsWire()
    const { user } = await renderView('/settings/face-recognition?tab=results')
    expect(await screen.findByText(/Muestra pequeña: con menos de 30 pasos evaluados estas cifras son orientativas\./)).toBeInTheDocument()
    expect(screen.getByText('Pasos comparados')).toBeInTheDocument()
    expect(screen.getByText('Revisados a ciegas')).toBeInTheDocument()
    expect(screen.getByText('Aciertos del sistema')).toBeInTheDocument()
    expect(screen.getByText('Errores del sistema')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Qué pasaría si subes el umbral' })).not.toBeInTheDocument()
    expect(screen.getByText('Aún no hay suficientes revisiones')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Ir a revisar pasos/ })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Ir a revisar pasos/ }))
    expect(await findQueueList()).toBeInTheDocument()
  })

  const sufficientMetrics = (overrides: Record<string, unknown> = {}) =>
    makeFaceReviewMetricsWire({
      totals: { identifications: 102, reviewed: 84, pending: 18, blindReviewed: 80 },
      results: { ...(makeFaceReviewMetricsWire().results as object), evaluated: 78, correctIdentifications: 41, incorrectIdentifications: 5, falseIdentifications: 3, missed: 4, correctlyUnidentified: 25, unusable: 6 },
      thresholdSweep: [0.3, 0.35, 0.4, 0.45, 0.5].map((threshold, index) => ({
        threshold,
        stillAccepted: 50 - index * 5,
        stillAcceptedCorrect: 40 - index * 4,
        stillAcceptedIncorrect: 10 - index,
        noLongerAccepted: index * 5,
        noLongerAcceptedWereCorrect: index * 4,
      })),
      ...overrides,
    })

  it('si el umbral de la última comparación cae entre dos filas, lo dice y no marca ninguna como actual', async () => {
    server.metrics = sufficientMetrics({ latestConfig: makeFaceReviewLatestConfigWire({ threshold: 0.42 }) })
    await renderView('/settings/face-recognition?tab=results')
    const table = await screen.findByRole('table')
    expect(within(table).getAllByRole('row')).toHaveLength(6)
    expect(within(table).queryByText('Actual')).not.toBeInTheDocument()
    expect(table.querySelector('[aria-current]')).toBeNull()
    expect(screen.getByText(/Umbral de la última comparación: 0,42 \(entre las filas 0,40 y 0,45\)/)).toBeInTheDocument()
  })

  it('sin comparaciones (latestConfig null) no afirma ningún umbral y conserva todas las filas', async () => {
    server.metrics = sufficientMetrics({ latestConfig: null })
    await renderView('/settings/face-recognition?tab=results')
    const table = await screen.findByRole('table')
    expect(within(table).getAllByRole('row')).toHaveLength(6)
    expect(within(table).queryByText('Actual')).not.toBeInTheDocument()
    expect(screen.getByText('Aún no hay comparaciones para saber qué umbral usa el sistema.')).toBeInTheDocument()
    expect(screen.queryByText(/Umbral de la última comparación/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Es el valor que usó la última comparación/)).not.toBeInTheDocument()
  })

  it('con muestra suficiente muestra la tabla completa y marca "Actual" solo la fila que coincide con el umbral de la última comparación', async () => {
    server.metrics = sufficientMetrics({ latestConfig: makeFaceReviewLatestConfigWire({ threshold: 0.35, usedAt: '2026-12-13T15:00:00.000Z' }) })
    await renderView('/settings/face-recognition?tab=results')
    expect(await screen.findByRole('heading', { name: 'Qué pasaría si subes el umbral' })).toBeInTheDocument()
    expect(screen.queryByText(/Muestra pequeña/)).not.toBeInTheDocument()
    expect(screen.getByText('Solo se puede evaluar subir el umbral: de quien el sistema no identifica no se guarda a quién se parecía.')).toBeInTheDocument()
    const table = screen.getByRole('table')
    const rows = within(table).getAllByRole('row')
    // cabecera + las 5 filas del barrido: nunca se esconden filas inferiores
    expect(rows).toHaveLength(6)
    expect(within(table).getByText('0,30')).toBeInTheDocument()
    expect(within(table).getAllByText('Actual')).toHaveLength(1)
    expect(table.querySelectorAll('[aria-current]')).toHaveLength(1)
    expect(within(table).getByRole('rowheader', { name: /0,35/ })).toHaveTextContent('Actual')
    expect(screen.getByText('Umbral de la última comparación: 0,35, el 13 de diciembre')).toBeInTheDocument()
    expect(screen.getByText(/Es el valor que usó la última comparación; si se cambia en el servidor de visión, se verá con el siguiente paso comparado\./)).toBeInTheDocument()
    expect(screen.getByText('Sobre los 50 pasos revisados en que el sistema propuso a alguien.', { exact: false })).toBeInTheDocument()
    expect(screen.getByText('Aciertos del sistema').parentElement).toHaveTextContent('66')
    expect(screen.getByText('Errores del sistema').parentElement).toHaveTextContent('12')
  })

  it('el encabezado y los valores de la columna Umbral van alineados a la izquierda', async () => {
    server.metrics = makeFaceReviewMetricsWire({
      totals: { identifications: 102, reviewed: 84, pending: 18, blindReviewed: 80 },
      results: { ...(makeFaceReviewMetricsWire().results as object), evaluated: 78, correctIdentifications: 41 },
      thresholdSweep: [0.3, 0.4].map((threshold) => ({ threshold, stillAccepted: 50, stillAcceptedCorrect: 40, stillAcceptedIncorrect: 10, noLongerAccepted: 0, noLongerAcceptedWereCorrect: 0 })),
    })
    await renderView('/settings/face-recognition?tab=results')
    const table = await screen.findByRole('table')
    const head = within(table).getByRole('columnheader', { name: 'Umbral' })
    const value = within(table).getByRole('rowheader', { name: /0,30/ })
    for (const cell of [head, value]) {
      expect(cell).toHaveClass('text-left')
      expect(cell).not.toHaveClass('text-right')
    }
    expect(within(table).getAllByRole('cell')[0]).toHaveClass('text-right')
  })

  it('las cifras dicen de qué población son: pendientes del periodo y revisados a ciegas o de todas las revisiones', async () => {
    server.metrics = makeFaceReviewMetricsWire({ totals: { identifications: 40, reviewed: 12, pending: 7, blindReviewed: 9 } })
    const { user } = await renderView('/settings/face-recognition?tab=results')
    const reviewedCard = (await screen.findByText('Revisados a ciegas')).parentElement as HTMLElement
    expect(reviewedCard).toHaveTextContent('9')
    expect(reviewedCard).toHaveTextContent('7 siguen pendientes en el periodo.')
    expect(screen.getByText(/Pasos comparados y pendientes cuentan todo el periodo; el resto cuenta solo las revisiones a ciegas\./)).toBeInTheDocument()
    expect(screen.getByText(/Incluye los que no se pudieron comparar, por no tener recortes útiles o rostros registrados\./)).toBeInTheDocument()
    // El conteo global de pendientes de la lista (2) no se mezcla con el del periodo (7).
    expect(reviewedCard).not.toHaveTextContent('2 siguen')

    await user.click(screen.getByRole('switch', { name: 'Solo revisiones a ciegas' }))
    const all = (await screen.findByText('Revisados (todas las revisiones)')).parentElement as HTMLElement
    expect(all).toHaveTextContent('12')
    expect(screen.getByText(/el resto cuenta todas las revisiones, también las hechas viendo la propuesta\./)).toBeInTheDocument()
  })

  it('el aviso de muestra pequeña no usa la palabra umbral en otro sentido', async () => {
    await renderView('/settings/face-recognition?tab=results')
    expect(await screen.findByText(/Es una convención prudente, no un criterio estadístico\./)).toBeInTheDocument()
  })

  it('"Solo revisiones a ciegas" viene activado y al apagarlo se piden todas', async () => {
    const { user } = await renderView('/settings/face-recognition?tab=results')
    const toggle = await screen.findByRole('switch', { name: 'Solo revisiones a ciegas' })
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    expect(paramsOf(/\/biometrics\/review\/metrics$/).at(-1)).toMatchObject({ blind: true })
    expect(screen.getByText(/Cuenta únicamente los pasos que la administración revisó antes de ver la propuesta del sistema/)).toBeInTheDocument()

    await user.click(toggle)
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Solo revisiones a ciegas' })).toHaveAttribute('aria-checked', 'false'))
    await waitFor(() => expect(paramsOf(/\/biometrics\/review\/metrics$/).at(-1)).not.toHaveProperty('blind'))
  })

  it('el periodo se elige entre 7 y 30 días', async () => {
    const { user } = await renderView('/settings/face-recognition?tab=results')
    await screen.findByRole('switch', { name: 'Solo revisiones a ciegas' })
    const before = paramsOf(/\/biometrics\/review\/metrics$/).at(-1)
    await user.click(screen.getByRole('button', { name: '7 días' }))
    await waitFor(() => expect(paramsOf(/\/biometrics\/review\/metrics$/).at(-1)?.from).not.toBe(before?.from))
    expect(screen.getByText('Últimos 7 días, comparados con lo revisado por la administración.')).toBeInTheDocument()
  })

  it('avisa si los resultados son parciales', async () => {
    server.metrics = makeFaceReviewMetricsWire({ truncated: true })
    await renderView('/settings/face-recognition?tab=results')
    expect(await screen.findByText('Hay más pasos revisados de los que se alcanzaron a contar: estos resultados son parciales.')).toBeInTheDocument()
  })

  it('error de carga con reintento', async () => {
    const original = apiMock.get.getMockImplementation()
    apiMock.get.mockImplementation(async (url: string, config?: unknown) => {
      if (url === '/biometrics/review/metrics') throw http(500, { message: 'Internal server error' })
      return original?.(url, config)
    })
    await renderView('/settings/face-recognition?tab=results')
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar los resultados.')
  })
})

describe('FaceReviewView: duplicados', () => {
  it('sin pares: estado vacío', async () => {
    const { user } = await renderView('/settings/face-recognition?tab=duplicates')
    await user.click(screen.getByRole('button', { name: 'Buscar' }))
    expect(await screen.findByText('No hay rostros parecidos entre cuentas distintas.')).toBeInTheDocument()
    expect(screen.getByText(/Cuentas distintas cuyos rostros registrados se parecen mucho\./)).toBeInTheDocument()
  })

  it('lista los pares con su hogar, marca el mismo hogar y enlaza a Registro de rostro', async () => {
    const account = (id: string, name: string, unit: string, family: string) => ({ id, name, unit: { id: `un-${unit}`, identifier: unit }, family: { id: `fa-${family}`, name: `Familia ${family}` } })
    server.duplicates = {
      items: [
        { a: account('a1', 'Marcela Díaz', '22', 'Díaz'), b: account('a2', 'Marcela Díaz Soto', '22', 'Díaz'), similarity: 0.934 },
        { a: account('a3', 'Ana Reyes', '8', 'Reyes'), b: account('a4', 'Carolina Fuentes', '31', 'Fuentes'), similarity: 0.621 },
      ],
      minSimilarity: 0.55,
      peopleCompared: 10,
      peopleTruncated: true,
      pairsTruncated: false,
    }
    const { user } = await renderView('/settings/face-recognition?tab=duplicates')
    await user.click(screen.getByRole('button', { name: 'Buscar' }))
    const list = await screen.findByRole('list', { name: 'Rostros parecidos entre cuentas' })
    const rows = within(list).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(within(rows[0]).getByText('Mismo hogar')).toBeInTheDocument()
    expect(within(rows[1]).queryByText('Mismo hogar')).not.toBeInTheDocument()
    expect(within(rows[0]).getByText('93,4 %')).toBeInTheDocument()
    expect(within(rows[0]).getAllByText('Casa 22 · Familia Díaz')).toHaveLength(2)
    expect(screen.getByText('Se compararon solo algunas de las personas registradas; puede haber más pares.')).toBeInTheDocument()

    await user.click(within(rows[0]).getByRole('button', { name: /Ver en Registro de rostro/ }))
    const link = await screen.findByRole('link', { name: 'Ver a Marcela Díaz Soto en Registro de rostro' })
    expect(link).toHaveAttribute('href', '/settings/users?view=face&person=a2')
  })

  it('no consulta al abrir la pestaña ni al mover el control: solo al pulsar Buscar', async () => {
    const { user } = await renderView('/settings/face-recognition?tab=duplicates')
    expect(await screen.findByText('Aún no se ha buscado')).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(calls(/\/duplicates$/)).toHaveLength(0)

    await user.selectOptions(screen.getByLabelText('Parecido mínimo'), '0.7')
    expect(calls(/\/duplicates$/)).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Buscar' }))
    await screen.findByText('No hay rostros parecidos entre cuentas distintas.')
    expect(calls(/\/duplicates$/)).toHaveLength(1)
    expect(paramsOf(/\/duplicates$/).at(-1)).toMatchObject({ minSimilarity: 0.7 })

    // Mover el control después de buscar tampoco consulta; Buscar con otro valor sí.
    await user.selectOptions(screen.getByLabelText('Parecido mínimo'), '0.8')
    expect(calls(/\/duplicates$/)).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Buscar' }))
    await waitFor(() => expect(calls(/\/duplicates$/)).toHaveLength(2))
    expect(paramsOf(/\/duplicates$/).at(-1)).toMatchObject({ minSimilarity: 0.8 })
  })

  it('un ?sim= que no es una opción del control vuelve al parecido de siempre', async () => {
    await renderView('/settings/face-recognition?tab=duplicates&sim=0.57')
    expect(screen.getByLabelText('Parecido mínimo')).toHaveValue('0.55')
  })

  it('sin pares pero con comparación parcial, el estado vacío también lo avisa', async () => {
    server.duplicates = { items: [], minSimilarity: 0.55, peopleCompared: 400, peopleTruncated: true, pairsTruncated: true }
    const { user } = await renderView('/settings/face-recognition?tab=duplicates')
    await user.click(screen.getByRole('button', { name: 'Buscar' }))
    expect(await screen.findByText('No hay rostros parecidos entre cuentas distintas.')).toBeInTheDocument()
    expect(screen.getByText('Se compararon solo algunas de las personas registradas; puede haber más pares.')).toBeInTheDocument()
    expect(screen.getByText('Hay más pares de los que se muestran.')).toBeInTheDocument()
  })

  it('con demasiadas consultas (429) dice cuánto esperar y deja reintentar', async () => {
    const original = apiMock.get.getMockImplementation()
    apiMock.get.mockImplementation(async (url: string, config?: unknown) => {
      if (url === '/biometrics/review/duplicates') throw http(429, { message: 'ThrottlerException: Too Many Requests' })
      return original?.(url, config)
    })
    const { user } = await renderView('/settings/face-recognition?tab=duplicates')
    await user.click(screen.getByRole('button', { name: 'Buscar' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Hiciste muchas consultas seguidas. Espera un minuto y vuelve a intentar.')
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument()
  })

  it('sin permiso para Registro de rostro no ofrece la acción', async () => {
    session.permissions = ['biometrics.review']
    const account = (id: string, name: string) => ({ id, name, unit: null, family: null })
    server.duplicates = { items: [{ a: account('a1', 'Uno'), b: account('a2', 'Dos'), similarity: 0.8 }], minSimilarity: 0.55, peopleCompared: 2, peopleTruncated: false, pairsTruncated: false }
    const { user } = await renderView('/settings/face-recognition?tab=duplicates')
    await user.click(screen.getByRole('button', { name: 'Buscar' }))
    await screen.findByRole('list', { name: 'Rostros parecidos entre cuentas' })
    expect(screen.queryByRole('button', { name: /Ver en Registro de rostro/ })).not.toBeInTheDocument()
  })
})

describe('FaceReviewView: super administrador', () => {
  beforeEach(() => {
    session.isSuperAdmin = true
  })

  it('sin condominio elegido pide elegirlo y no consulta nada', async () => {
    renderWithProviders(<FaceReviewView />, { route: '/settings/face-recognition' })
    expect(await screen.findByText('Elige un condominio')).toBeInTheDocument()
    expect(screen.getByLabelText('Condominio')).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(calls(/\/biometrics\/review\//)).toHaveLength(0)
  })

  it('con el condominio elegido manda organizationId en cada consulta', async () => {
    const user = userEvent.setup()
    renderWithProviders(<FaceReviewView />, { route: '/settings/face-recognition' })
    await screen.findByRole('option', { name: 'Condominio San Lorenzo' })
    await user.selectOptions(screen.getByLabelText('Condominio'), 'org-1')
    await findQueueList()
    for (const params of paramsOf(/\/biometrics\/review\/passages$/)) expect(params).toMatchObject({ organizationId: 'org-1' })
    expect(apiMock.get.mock.calls.some(([url]) => url === '/cameras')).toBe(false)

    await user.click(within(queueList()).getAllByRole('button')[0])
    await user.click(await screen.findByRole('button', { name: /No es nadie registrado/ }))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(apiMock.put).toHaveBeenCalledWith('/biometrics/review/passages/p1', { outcome: 'unknown' }, { params: { organizationId: 'org-1' } }))
  })

  it('al cambiar de condominio no sobrevive nada del anterior: ni el paso, ni lo guardado, ni sus imágenes', async () => {
    const byOrganization: Record<string, Record<string, unknown>[]> = {
      'org-1': [makeHiddenFaceReviewItemWire({ passageId: 'a1' }), makeHiddenFaceReviewItemWire({ passageId: 'a2' })],
      'org-2': [makeHiddenFaceReviewItemWire({ passageId: 'b1', cameraName: 'Portón Los Aromos' })],
    }
    const base = apiMock.get.getMockImplementation()
    apiMock.get.mockImplementation(async (url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/biometrics/review/passages') {
        const items = byOrganization[String(config?.params?.organizationId)] ?? []
        return { data: { items, total: items.length, page: 1, limit: 25, pendingCount: items.length } }
      }
      return base?.(url, config)
    })
    const user = userEvent.setup()
    renderWithProviders(<FaceReviewView />, { route: '/settings/face-recognition' })
    await screen.findByRole('option', { name: 'Condominio San Lorenzo' })
    await user.selectOptions(screen.getByLabelText('Condominio'), 'org-1')
    await findQueueList()
    await user.click(within(queueList()).getAllByRole('button')[0])
    await user.click(await screen.findByRole('button', { name: /No es nadie registrado/ }))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    await screen.findByText('Tu decisión · Revisado por ti', { exact: false })

    apiMock.get.mockClear()
    await user.selectOptions(screen.getByLabelText('Condominio'), 'org-2')
    await waitFor(() => expect(within(queueList()).getAllByRole('button')).toHaveLength(1))
    expect(within(queueList()).getByRole('button')).toHaveAccessibleName(/Portón Los Aromos/)
    expect(within(queueList()).getByRole('button')).toHaveAccessibleName(/Pendiente/)
    // Nada abierto, ni la decisión guardada del condominio anterior, ni imágenes de sus pasos.
    expect(screen.getByText('Elige un paso de la lista para revisarlo.')).toBeInTheDocument()
    expect(screen.queryByText('Tu decisión · Revisado por ti', { exact: false })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Guardar' })).not.toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(calls(/\/pedestrian-passages\/a[12]\//)).toHaveLength(0)
    expect(calls(/\/pedestrian-passages\//)).toHaveLength(0)
    expect(calls(/\/proposal$/)).toHaveLength(0)
  })

  it('mientras llega la lista del otro condominio no se muestra el detalle del anterior ni se piden sus imágenes', async () => {
    const byOrganization: Record<string, Record<string, unknown>[]> = { 'org-1': [makeHiddenFaceReviewItemWire({ passageId: 'a1' })], 'org-2': [makeHiddenFaceReviewItemWire({ passageId: 'b1' })] }
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const base = apiMock.get.getMockImplementation()
    apiMock.get.mockImplementation(async (url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/biometrics/review/passages') {
        const organization = String(config?.params?.organizationId)
        if (organization === 'org-2') await gate
        const items = byOrganization[organization] ?? []
        return { data: { items, total: items.length, page: 1, limit: 25, pendingCount: items.length } }
      }
      return base?.(url, config)
    })
    const user = userEvent.setup()
    renderWithProviders(<FaceReviewView />, { route: '/settings/face-recognition?org=org-1&passage=a1' })
    await screen.findByRole('button', { name: /No es nadie registrado/ })
    await user.selectOptions(screen.getByLabelText('Condominio'), 'org-2')
    expect(screen.queryByRole('button', { name: 'Guardar' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ver lo que propuso el sistema' })).not.toBeInTheDocument()
    release()
    await screen.findByText('Elige un paso de la lista para revisarlo.')
  })
})

function UrlProbe() {
  const location = useLocation()
  return <div data-testid="url">{location.search}</div>
}

const invalidatePassages = (queryClient: { invalidateQueries: (filters: { queryKey: readonly string[] }) => Promise<void> }) =>
  act(async () => {
    await queryClient.invalidateQueries({ queryKey: ['face-review', 'passages'] })
  })

describe('FaceReviewView: nada se abre solo', () => {
  it('al entrar no se abre ningún paso: no se pide ninguna imagen ni propuesta y se invita a elegir', async () => {
    await renderView('/settings/face-recognition', { select: false })
    expect(screen.getByText('Elige un paso de la lista para revisarlo.')).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(calls(/\/pedestrian-passages\//)).toHaveLength(0)
    expect(calls(/\/proposal$/)).toHaveLength(0)
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(within(queueList()).queryByRole('button', { pressed: true })).not.toBeInTheDocument()
  })

  it('"Revisar el primero pendiente" abre ese paso y solo pide sus imágenes', async () => {
    const { user } = await renderView('/settings/face-recognition', { select: false })
    await user.click(screen.getByRole('button', { name: 'Revisar el primero pendiente' }))
    await screen.findByRole('img', { name: /Recorte del rostro/ })
    expect(calls(/\/pedestrian-passages\/p1\/(face|snapshot)$/)).toHaveLength(2)
    expect(calls(/\/pedestrian-passages\/p2\//)).toHaveLength(0)
    expect(calls(/\/proposal$/)).toHaveLength(0)
  })

  it('un paso elegido pide una sola lectura de su recorte y su foto, y cambiar de paso solo pide el nuevo', async () => {
    const { user } = await renderView('/settings/face-recognition', { select: false })
    await user.click(within(queueList()).getAllByRole('button')[1])
    await screen.findByRole('img', { name: /Recorte del rostro/ })
    expect(calls(/\/pedestrian-passages\/p2\/face$/)).toHaveLength(1)
    expect(calls(/\/pedestrian-passages\/p2\/snapshot$/)).toHaveLength(1)
    expect(calls(/\/pedestrian-passages\/p1\//)).toHaveLength(0)
  })

  it('un enlace a un paso que ya no está en la lista limpia el parámetro y no abre nada', async () => {
    renderWithProviders(
      <>
        <FaceReviewView />
        <UrlProbe />
      </>,
      { route: '/settings/face-recognition?passage=viejo' },
    )
    await findQueueList()
    await waitFor(() => expect(screen.getByTestId('url').textContent).not.toContain('passage='))
    expect(calls(/\/pedestrian-passages\//)).toHaveLength(0)
  })

  it('la lista tiene un solo nombre accesible: la región; el h2 y la lista no lo repiten', async () => {
    await renderView()
    const region = queueRegion()
    expect(document.querySelectorAll('[aria-label="Pasos para revisar"]')).toHaveLength(0)
    expect(region).toHaveAccessibleName('Pasos para revisar')
    expect(within(region).getByRole('list')).not.toHaveAccessibleName()
  })
})

describe('FaceReviewView: imágenes y propuesta', () => {
  it('la foto ampliada y el recorte ampliado no ofrecen descargar', async () => {
    const { user } = await renderView()
    await user.click(await screen.findByRole('button', { name: 'Ampliar el recorte del rostro' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('button', { name: 'Cerrar' })).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: /Descargar/ })).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Cerrar' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    await user.click(await screen.findByRole('button', { name: 'Ampliar la foto del paso' }))
    expect(within(await screen.findByRole('dialog')).queryByRole('button', { name: /Descargar/ })).not.toBeInTheDocument()
  })

  it('antes de pedir la propuesta avisa que la revisión dejará de ser a ciegas, y el aviso describe el enlace', async () => {
    const { user } = await renderView()
    const reveal = screen.getByRole('button', { name: 'Ver lo que propuso el sistema' })
    const consequence = screen.getByText('Si la ves antes de decidir, esta revisión no contará como hecha a ciegas.')
    expect(reveal).toHaveAttribute('aria-describedby', consequence.id)
    expect(calls(/\/proposal$/)).toHaveLength(0)
    await user.click(reveal)
    await screen.findByText(/Propuesta del sistema: Ana Pérez/)
    expect(screen.queryByText('Si la ves antes de decidir, esta revisión no contará como hecha a ciegas.')).not.toBeInTheDocument()
  })

  it('con la propuesta ya visible en la caché de la lista no se pide al cambiar de paso ni al volver', async () => {
    server.passages = [
      makeFaceReviewItemWire({ passageId: 'p1' }),
      makeHiddenFaceReviewItemWire({ passageId: 'p2', crossedAt: '2026-12-10T09:00:00.000Z' }),
    ]
    const { user } = await renderView()
    await user.click(screen.getByRole('button', { name: 'Mostrar la propuesta' }))
    expect(screen.getByText(/Propuesta del sistema: Ana Pérez/)).toBeInTheDocument()
    await user.click(within(queueList()).getAllByRole('button')[1])
    await screen.findByRole('button', { name: 'Ver lo que propuso el sistema' })
    await user.click(within(queueList()).getAllByRole('button')[0])
    await screen.findByRole('button', { name: 'Mostrar la propuesta' })
    expect(calls(/\/proposal$/)).toHaveLength(0)
  })

  it('al volver a un paso con la caché de imágenes fría se piden de nuevo y se muestran', async () => {
    const { user, queryClient } = await renderView()
    await screen.findByRole('img', { name: /Recorte del rostro/ })
    await user.click(within(queueList()).getAllByRole('button')[1])
    await waitFor(() => expect(calls(/\/pedestrian-passages\/p2\/face$/)).toHaveLength(1))
    queryClient.removeQueries({ queryKey: ['media'] })
    await user.click(within(queueList()).getAllByRole('button')[0])
    expect(await screen.findByRole('img', { name: /Recorte del rostro/ })).toBeInTheDocument()
    expect(await screen.findByRole('img', { name: /Foto del paso/ })).toBeInTheDocument()
    expect(calls(/\/pedestrian-passages\/p1\/face$/)).toHaveLength(2)
    expect(calls(/\/pedestrian-passages\/p1\/snapshot$/)).toHaveLength(2)
  })
})

const SHOTS = [
  makeFaceShotWire({ position: 0, quality: 0.55, dt: -0.4 }),
  makeFaceShotWire({ position: 1, quality: 0.91, dt: 0.1 }),
  makeFaceShotWire({ position: 2, quality: 0.7, dt: 0.5 }),
]
const CROPS = [
  makeFaceCropWire({ position: 0, top1: 0.48, top2: 0.4 }),
  makeFaceCropWire({ position: 1, top1: 0.66, top2: 0.3 }),
  makeFaceCropWire({ position: 2, top1User: null, top1: 0.52, top2: null }),
]

/** Agrega al servidor simulado la ruta de recortes y una propuesta con `aggregation` y `crops`. */
function installShots() {
  const base = apiMock.get.getMockImplementation()
  apiMock.get.mockImplementation(async (url: string, config?: { params?: Record<string, unknown> }) => {
    if (/^\/biometrics\/review\/passages\/[^/]+\/shots\/\d$/.test(url)) {
      const position = Number(url.split('/').pop())
      if (position === 2) throw http(404)
      return { data: imageBlob() }
    }
    if (/^\/biometrics\/review\/passages\/[^/]+\/proposal$/.test(url)) {
      return { data: makeFaceReviewProposalWire({ passageId: url.split('/')[4], aggregation: 'topk', crops: CROPS }) }
    }
    return base!(url, config)
  })
}

describe('FaceReviewView: recortes del paso', () => {
  it('en un paso con la propuesta oculta muestra calidad y momento, pero no a quién se parece cada recorte', async () => {
    server.passages = [makeHiddenFaceReviewItemWire({ passageId: 'p1', faceShots: SHOTS })]
    installShots()
    await renderView()
    const region = await screen.findByRole('region', { name: 'Recortes del paso' })
    expect(await within(region).findAllByRole('listitem')).toHaveLength(3)
    expect(within(region).getByText('Calidad 91 %')).toBeInTheDocument()
    expect(within(region).getByText('\u22120,4 s del cruce')).toBeInTheDocument()
    expect(within(region).getByText('Mejor calidad')).toBeInTheDocument()
    expect(within(region).queryByText(/Ana Pérez/)).not.toBeInTheDocument()
    expect(within(region).queryByText(/Combinación/)).not.toBeInTheDocument()
    expect(calls(/\/proposal$/)).toHaveLength(0)
    expect(calls(/\/shots\/\d$/)).toHaveLength(3)
  })

  it('al revelar la propuesta agrega el parecido y el margen de cada recorte, marca el más parecido y nombra la combinación', async () => {
    server.passages = [makeHiddenFaceReviewItemWire({ passageId: 'p1', faceShots: SHOTS })]
    installShots()
    const { user } = await renderView()
    await screen.findByRole('region', { name: 'Recortes del paso' })
    await user.click(screen.getByRole('button', { name: 'Ver lo que propuso el sistema' }))
    const region = screen.getByRole('region', { name: 'Recortes del paso' })
    expect(await within(region).findByText('Combinación de los mejores recortes')).toBeInTheDocument()
    expect(within(region).getByText('Ana Pérez · 66,0 %')).toBeInTheDocument()
    expect(within(region).getByText('margen 0,36')).toBeInTheDocument()
    expect(within(region).getByText('Persona ya no registrada · 52,0 %')).toBeInTheDocument()
    const best = within(region).getAllByRole('listitem').filter((item) => item.hasAttribute('data-best'))
    expect(best).toHaveLength(1)
    expect(within(best[0]).getByText('Recorte 2')).toBeInTheDocument()
    expect(within(best[0]).getByText('Más parecido')).toBeInTheDocument()
    expect(calls(/\/proposal$/)).toHaveLength(1)
  })

  it('un recorte que ya no existe lo dice y no rompe el resto; las imágenes llevan texto alternativo neutro', async () => {
    server.passages = [makeHiddenFaceReviewItemWire({ passageId: 'p1', faceShots: SHOTS })]
    installShots()
    await renderView()
    const region = await screen.findByRole('region', { name: 'Recortes del paso' })
    expect(await within(region).findByText('Ya no está disponible')).toBeInTheDocument()
    expect(within(region).getAllByRole('img').map((img) => img.getAttribute('alt'))).toEqual(['Recorte 1 del rostro', 'Recorte 2 del rostro'])
  })

  it('en un paso ya visto pide la propuesta solo al mirarla, no al abrir el paso', async () => {
    server.passages = [makeFaceReviewItemWire({ passageId: 'p1', faceShots: SHOTS })]
    installShots()
    const { user } = await renderView()
    const region = await screen.findByRole('region', { name: 'Recortes del paso' })
    await within(region).findAllByRole('img')
    expect(calls(/\/proposal$/)).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Mostrar la propuesta' }))
    expect(await within(region).findByText('Ana Pérez · 66,0 %')).toBeInTheDocument()
    expect(calls(/\/proposal$/)).toHaveLength(1)
  })

  it('sin recortes (pasos antiguos) la vista queda como antes', async () => {
    server.passages = [makeHiddenFaceReviewItemWire({ passageId: 'p1' })]
    installShots()
    await renderView()
    await screen.findByRole('img', { name: /Recorte del rostro/ })
    expect(screen.queryByRole('region', { name: 'Recortes del paso' })).not.toBeInTheDocument()
    expect(calls(/\/shots\/\d$/)).toHaveLength(0)
  })

  it('sin permiso para ver imágenes no pide ningún recorte', async () => {
    session.permissions = ['biometrics.review']
    server.passages = [makeHiddenFaceReviewItemWire({ passageId: 'p1', faceShots: SHOTS })]
    installShots()
    await renderView()
    await screen.findByText('No puedes revisar este paso')
    expect(screen.queryByRole('region', { name: 'Recortes del paso' })).not.toBeInTheDocument()
    expect(calls(/\/shots\/\d$/)).toHaveLength(0)
  })

  it('al cerrar el paso se liberan las URLs de los recortes', async () => {
    server.passages = [makeHiddenFaceReviewItemWire({ passageId: 'p1', faceShots: SHOTS })]
    installShots()
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    const { unmount } = await renderView()
    const region = await screen.findByRole('region', { name: 'Recortes del paso' })
    await within(region).findAllByRole('img')
    revoke.mockClear()
    unmount()
    expect(revoke.mock.calls.length).toBeGreaterThanOrEqual(2)
    revoke.mockRestore()
  })
})

describe('FaceReviewView: guardar', () => {
  it('un doble clic en Guardar envía una sola revisión', async () => {
    const { user } = await renderView()
    await user.click(screen.getByRole('button', { name: /No es nadie registrado/ }))
    await user.dblClick(screen.getByRole('button', { name: 'Guardar' }))
    await screen.findByText('El sistema tampoco identificó a nadie', { exact: false }).catch(() => undefined)
    await waitFor(() => expect(apiMock.put).toHaveBeenCalled())
    expect(apiMock.put).toHaveBeenCalledTimes(1)
  })

  it('un 404 al guardar (el paso ya no tiene identificación) lo dice con el mensaje del servidor y vuelve a leer la lista', async () => {
    server.putError = { status: 404, data: { message: 'Este paso ya no tiene identificación.' } }
    const { user } = await renderView()
    const before = calls(/\/biometrics\/review\/passages$/).length
    await user.click(screen.getByRole('button', { name: /No es nadie registrado/ }))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(await screen.findByText('Este paso ya no tiene identificación.')).toBeInTheDocument()
    await waitFor(() => expect(calls(/\/biometrics\/review\/passages$/).length).toBeGreaterThan(before))
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeEnabled()
  })
})

describe('FaceReviewView: errores de carga', () => {
  it('un 429 al listar tiene su propio texto y deja reintentar', async () => {
    apiMock.get.mockImplementation(async (url: string) => {
      if (url === '/biometrics/review/passages') throw http(429, { message: 'ThrottlerException: Too Many Requests' })
      throw http(404)
    })
    renderWithProviders(<FaceReviewView />, { route: '/settings/face-recognition' })
    expect(await screen.findByRole('alert')).toHaveTextContent('Hiciste muchas consultas seguidas. Espera un minuto y vuelve a intentar.')
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument()
  })

  it('si la recarga falla y ya hay datos, se mantienen y se avisa en línea; Reintentar los actualiza', async () => {
    const { user, queryClient } = await renderView()
    const original = apiMock.get.getMockImplementation()
    apiMock.get.mockImplementation(async (url: string, config?: unknown) => {
      if (url === '/biometrics/review/passages') throw http(500, { message: 'Internal server error' })
      return original?.(url, config)
    })
    await invalidatePassages(queryClient)
    expect(await screen.findByText('No pudimos actualizar. Mostrando lo último cargado.')).toBeInTheDocument()
    expect(within(queueList()).getAllByRole('button')).toHaveLength(2)
    expect(screen.queryByText('No pudimos cargar los pasos para revisar.')).not.toBeInTheDocument()

    apiMock.get.mockImplementation(original as never)
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    await waitFor(() => expect(screen.queryByText('No pudimos actualizar. Mostrando lo último cargado.')).not.toBeInTheDocument())
    expect(within(queueList()).getAllByRole('button')).toHaveLength(2)
  })

  it('con un 429 en la recarga usa el texto de las consultas seguidas', async () => {
    const { queryClient } = await renderView()
    const original = apiMock.get.getMockImplementation()
    apiMock.get.mockImplementation(async (url: string, config?: unknown) => {
      if (url === '/biometrics/review/passages') throw http(429, {})
      return original?.(url, config)
    })
    await invalidatePassages(queryClient)
    expect(await screen.findByText(/Hiciste muchas consultas seguidas\. Espera un minuto y vuelve a intentar\. Mostrando lo último cargado\./)).toBeInTheDocument()
    expect(within(queueList()).getAllByRole('button')).toHaveLength(2)
  })

  it('en Resultados una recarga fallida mantiene las cifras y avisa en línea', async () => {
    const { queryClient } = await renderView('/settings/face-recognition?tab=results')
    await screen.findByText('Pasos comparados')
    const original = apiMock.get.getMockImplementation()
    apiMock.get.mockImplementation(async (url: string, config?: unknown) => {
      if (url === '/biometrics/review/metrics') throw http(500, { message: 'Internal server error' })
      return original?.(url, config)
    })
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['face-review', 'metrics'] })
    })
    expect(await screen.findByText('No pudimos actualizar. Mostrando lo último cargado.')).toBeInTheDocument()
    expect(screen.getByText('Pasos comparados')).toBeInTheDocument()
    expect(screen.queryByText('No pudimos cargar los resultados.')).not.toBeInTheDocument()
  })

  it('en Duplicados una búsqueda que falla con datos previos mantiene los pares y avisa en línea', async () => {
    const account = (id: string, name: string) => ({ id, name, unit: null, family: null })
    server.duplicates = { items: [{ a: account('a1', 'Uno'), b: account('a2', 'Dos'), similarity: 0.8 }], minSimilarity: 0.55, peopleCompared: 2, peopleTruncated: false, pairsTruncated: false }
    const { user } = await renderView('/settings/face-recognition?tab=duplicates')
    await user.click(screen.getByRole('button', { name: 'Buscar' }))
    await screen.findByRole('list', { name: 'Rostros parecidos entre cuentas' })
    const original = apiMock.get.getMockImplementation()
    apiMock.get.mockImplementation(async (url: string, config?: unknown) => {
      if (url === '/biometrics/review/duplicates') throw http(500, { message: 'Internal server error' })
      return original?.(url, config)
    })
    await user.click(screen.getByRole('button', { name: 'Buscar' }))
    expect(await screen.findByText('No pudimos actualizar. Mostrando lo último cargado.')).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Rostros parecidos entre cuentas' })).toBeInTheDocument()
  })
})

describe('FaceReviewView: paginación y filtros', () => {
  it('una última página vacía retrocede sola, sin anunciar que no quedan pendientes', async () => {
    apiMock.get.mockImplementation(async (url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === '/biometrics/review/passages') {
        const page = Number(config?.params?.page ?? 1)
        return { data: { items: page > 1 ? [] : server.passages, total: 25, page, limit: 25, pendingCount: 25 } }
      }
      if (url === '/cameras') return { data: server.cameras }
      throw http(404)
    })
    renderWithProviders(
      <>
        <FaceReviewView />
        <UrlProbe />
      </>,
      { route: '/settings/face-recognition?page=3' },
    )
    await waitFor(() => expect(within(queueList()).getAllByRole('button')).toHaveLength(2))
    expect(paramsOf(/\/biometrics\/review\/passages$/).at(-1)).toMatchObject({ page: 1 })
    expect(screen.getByTestId('url').textContent).not.toContain('page=')
    expect(screen.queryByText('No quedan pasos pendientes.')).not.toBeInTheDocument()
    expect(screen.queryByText('No quedan pendientes en esta página.')).not.toBeInTheDocument()
  })

  it('al volver a Pendientes se quita el motivo de la URL', async () => {
    const user = userEvent.setup()
    renderWithProviders(
      <>
        <FaceReviewView />
        <UrlProbe />
      </>,
      { route: '/settings/face-recognition?status=reviewed&reason=low_score' },
    )
    await screen.findByRole('region', { name: 'Pasos para revisar' })
    expect(screen.getByTestId('url').textContent).toContain('reason=low_score')
    await user.click(screen.getByRole('button', { name: 'Pendientes' }))
    await waitFor(() => expect(screen.getByTestId('url').textContent).not.toContain('reason='))
    expect(screen.getByTestId('url').textContent).not.toContain('status=')
  })
})

describe('FaceReviewView: anuncios y atajos', () => {
  const status = (text: string) => screen.findByText(text, { selector: 'p.sr-only' })

  it('"No quedan pasos pendientes." solo cuando no queda ninguno en todo el condominio', async () => {
    server.passages = [makeHiddenFaceReviewItemWire({ passageId: 'p1' })]
    server.pendingCount = 0
    const { user } = await renderView()
    await user.keyboard('{ArrowDown}')
    expect(await status('No quedan pasos pendientes.')).toBeInTheDocument()
  })

  it('si quedan pendientes en otras páginas o filtros dice que no quedan en esta página', async () => {
    server.passages = [makeHiddenFaceReviewItemWire({ passageId: 'p1' })]
    server.pendingCount = 9
    const { user } = await renderView()
    await user.keyboard('{ArrowDown}')
    expect(await status('No quedan pendientes en esta página.')).toBeInTheDocument()
  })

  it('con una decisión sin guardar, la flecha hacia abajo no avanza, avisa y no frena el scroll', async () => {
    const { user } = await renderView()
    await user.click(screen.getByRole('button', { name: /No es nadie registrado/ }))
    const event = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
    act(() => {
      document.body.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(false)
    expect(await screen.findByText('Tienes una decisión sin guardar. Guárdala o cancélala antes de pasar al siguiente.', { selector: 'p:not(.sr-only)' })).toBeInTheDocument()
    expect(within(queueList()).getAllByRole('button')[0]).toHaveAttribute('aria-pressed', 'true')
    expect(within(queueList()).getAllByRole('button')[1]).toHaveAttribute('aria-pressed', 'false')
  })

  it('sin decisión pendiente la flecha hacia abajo avanza y sí frena el scroll', async () => {
    await renderView()
    const event = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
    act(() => {
      document.body.dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(true)
    await waitFor(() => expect(within(queueList()).getAllByRole('button')[1]).toHaveAttribute('aria-pressed', 'true'))
  })

  it('al cambiar una decisión ya guardada la flecha hacia abajo tampoco avanza', async () => {
    server.passages = [
      makeFaceReviewItemWire({ passageId: 'p1', review: makeFaceReviewDecisionWire({ outcome: 'unknown', confirmed: null, proposalSeen: true }) }),
      makeFaceReviewItemWire({ passageId: 'p2', review: makeFaceReviewDecisionWire({ outcome: 'unknown', confirmed: null, proposalSeen: true }) }),
    ]
    const { user } = await renderView('/settings/face-recognition?status=reviewed')
    await user.click(screen.getByRole('button', { name: 'Cambiar decisión' }))
    act(() => (document.activeElement as HTMLElement | null)?.blur())
    await user.keyboard('{ArrowDown}')
    expect(await screen.findByText('Tienes una decisión sin guardar. Guárdala o cancélala antes de pasar al siguiente.', { selector: 'p:not(.sr-only)' })).toBeInTheDocument()
    expect(within(queueList()).getAllByRole('button')[0]).toHaveAttribute('aria-pressed', 'true')
  })

  it('sin recorte, "3" lleva el foco a "Marcar como No se distingue" y anuncia lo que de verdad hay que pulsar', async () => {
    server.passages = [makeHiddenFaceReviewItemWire({ passageId: 'p1', hasFace: false })]
    const { user } = await renderView()
    await user.keyboard('3')
    expect(await status('Elegiste No se distingue. Pulsa Marcar como No se distingue para confirmar.')).toBeInTheDocument()
    expect(screen.queryByText(/Pulsa Guardar/)).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: /Marcar como No se distingue/ })).toHaveFocus())
    expect(apiMock.put).not.toHaveBeenCalled()
    expect(screen.getByText('3 Ir a No se distingue · ↓ Siguiente')).toBeInTheDocument()
  })
})

describe('FaceReviewView: buscar persona', () => {
  it('Enter no elige un resultado de la búsqueda anterior mientras se busca la nueva', async () => {
    const { user } = await renderView()
    const search = searchBox()
    await user.type(search, 'an')
    await screen.findByRole('option', { name: /Ana Pérez/ }, { timeout: 2000 })
    await user.type(search, 'x{Enter}')
    expect(screen.queryByTestId('chosen-person')).not.toBeInTheDocument()
    expect(apiMock.put).not.toHaveBeenCalled()
  })

  it('anuncia cuántas personas encontró, o que nadie coincide', async () => {
    const { user } = await renderView()
    const search = searchBox()
    await user.type(search, 'an')
    await screen.findByRole('option', { name: /Ana Pérez/ }, { timeout: 2000 })
    expect(await screen.findByText('1 persona encontrada', { selector: 'p.sr-only' })).toBeInTheDocument()
    await user.type(search, 'zzz')
    expect(await screen.findByText('Nadie coincide con esa búsqueda', { selector: 'p.sr-only' }, { timeout: 2000 })).toBeInTheDocument()
  })
})
