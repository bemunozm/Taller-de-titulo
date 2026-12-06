import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccessAttempt } from '@/api/DetectionsAPI'
import { renderWithProviders } from '@/test/renderWithProviders'
import { axiosError, IMAGE_ROUTE, makeAttempt, routeGet, type Route } from '@/test/traceFixtures'
import { VehicleDetail } from './VehicleDetail'

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: http }))

const permissions = vi.hoisted(() => ({ granted: [] as string[] }))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (permission: string) => permissions.granted.includes(permission),
    isSuperAdmin: false,
  }),
}))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const ID = 'a41f09c2-7be3-4d1a-9a10-000000000001'
const onClose = vi.fn()

function serve(attempt: AccessAttempt | Error, extra: ReadonlyArray<Route> = []) {
  http.get.mockImplementation(routeGet([[`/detections/plates/attempts/${ID}`, () => attempt], IMAGE_ROUTE, ...extra]))
}

function renderDetail(initial?: AccessAttempt) {
  return renderWithProviders(<VehicleDetail id={ID} initial={initial} onClose={onClose} />)
}

const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString()

beforeEach(() => {
  vi.clearAllMocks()
  permissions.granted = []
})

describe('VehicleDetail: resultado', () => {
  it('Permitido: patente, etiqueta, la frase y su explicación, y los datos del paso', async () => {
    serve(makeAttempt())
    renderDetail()

    expect(await screen.findByRole('heading', { name: 'Entró a las 18:04' })).toBeInTheDocument()
    const panel = screen.getByRole('complementary', { name: 'Detalle del paso de vehículo' })
    expect(within(panel).getByRole('img', { name: 'Patente KJTR42' })).toBeInTheDocument()
    expect(within(panel).getByText('Permitido')).toBeInTheDocument()
    expect(within(panel).getByText('Vehículo de la familia Rojas Pérez, Casa 14. El portón se abrió solo.')).toBeInTheDocument()
    expect(within(panel).getByText('Entrada, por cruce de línea')).toBeInTheDocument()
    expect(within(panel).getByText('Portón principal', { selector: 'dd' })).toBeInTheDocument()
    expect(within(panel).getByText('Sábado 5 de diciembre, 18:04:12')).toBeInTheDocument()
    expect(within(panel).getByText('Camila Rojas')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Aprobar' })).not.toBeInTheDocument()
  })

  it('tiene lectura letra por letra, recorrido y la foto ampliable', async () => {
    serve(makeAttempt())
    renderDetail()

    expect(await screen.findByText('LECTURA DE LA PATENTE')).toBeInTheDocument()
    expect(screen.getByText(/Coincidió en 7 de 8 lecturas./)).toBeInTheDocument()
    expect(screen.getByText('RECORRIDO')).toBeInTheDocument()
    expect(screen.getByText(/18:04:05 · Acceso calle/)).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Ampliar la foto' })).toBeInTheDocument()
  })

  it('una letra dudosa se marca y se anuncia', async () => {
    const attempt = makeAttempt()
    serve({ ...attempt, detection: { ...attempt.detection, plate: 'BBCL21', meta: { char_confidences: [0.9, 0.9, 0.9, 0.3, 0.9, 0.9] } } })
    renderDetail()

    expect(await screen.findByText(/La letra marcada se leyó con dudas./)).toBeInTheDocument()
    expect(screen.getByText(', leída con dudas')).toBeInTheDocument()
  })

  it('sin datos de lectura, esa sección no aparece', async () => {
    const attempt = makeAttempt()
    serve({ ...attempt, passage: null, detection: { ...attempt.detection, meta: null } })
    renderDetail()

    await screen.findByRole('heading', { name: 'Entró a las 18:04' })
    expect(screen.queryByText('LECTURA DE LA PATENTE')).not.toBeInTheDocument()
    expect(screen.queryByText('RECORRIDO')).not.toBeInTheDocument()
  })

  it('Denegado: "No entró", sin acciones', async () => {
    serve(makeAttempt({ decision: 'Denegado', residente: null }))
    renderDetail()

    expect(await screen.findByRole('heading', { name: 'No entró' })).toBeInTheDocument()
    expect(screen.getByText('Denegado')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Rechazar' })).not.toBeInTheDocument()
  })

  it('Sin respuesta: "Nadie respondió", sin acciones', async () => {
    serve(makeAttempt({ decision: 'Expirado', residente: null }))
    renderDetail()

    expect(await screen.findByRole('heading', { name: 'Nadie respondió' })).toBeInTheDocument()
    expect(screen.getByText('Sin respuesta')).toBeInTheDocument()
    expect(screen.getByText('El aviso llegó a portería y se cerró solo a los 5 minutos.')).toBeInTheDocument()
  })

  it('Repetido y Solo registrado no ofrecen acciones', async () => {
    serve(makeAttempt({ decision: 'Duplicado' }))
    const first = renderDetail()
    expect(await screen.findByRole('heading', { name: 'Segunda lectura del mismo paso' })).toBeInTheDocument()
    first.unmount()

    serve(makeAttempt({ decision: 'Registrado' }))
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'Quedó registrado' })).toBeInTheDocument()
  })

  it('muestra al instante la fila ya cargada mientras llega el registro completo', async () => {
    http.get.mockImplementation(routeGet([[`/detections/plates/attempts/${ID}`, () => new Promise(() => undefined) as never], IMAGE_ROUTE]))
    renderDetail(makeAttempt())

    expect(await screen.findByRole('heading', { name: 'Entró a las 18:04' })).toBeInTheDocument()
  })
})

describe('VehicleDetail: por aprobar', () => {
  beforeEach(() => {
    permissions.granted = ['detections.approve']
  })

  const pending = (overrides: Partial<AccessAttempt> = {}) =>
    makeAttempt({ decision: 'Pendiente', residente: null, expiresAt: inMinutes(3.2), ...overrides })

  it('cuenta regresiva y las dos acciones: Rechazar y Aprobar, sin "Dejar entrar"', async () => {
    serve(pending())
    renderDetail()

    expect(await screen.findByRole('heading', { name: 'Espera en la entrada' })).toBeInTheDocument()
    expect(screen.getByText(/Quedan 3:(1[0-9]|0[0-9]|20) para responder/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Aprobar' })).toBeInTheDocument()
    expect(screen.queryByText(/Dejar entrar/)).not.toBeInTheDocument()
    expect(screen.getByText('Aprobar deja el paso como permitido, pero no abre el portón. Para abrir, usa el botón Abrir.')).toBeInTheDocument()
  })

  it('Aprobar envía la decisión y avisa', async () => {
    const user = userEvent.setup()
    serve(pending())
    http.patch.mockResolvedValue({ data: {} })
    renderDetail()

    await user.click(await screen.findByRole('button', { name: 'Aprobar' }))

    await waitFor(() =>
      expect(http.patch).toHaveBeenCalledWith(`/detections/pending/${ID}/respond`, {
        decision: 'approved',
        response: 'Aprobado desde trazabilidad',
      }),
    )
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Paso aprobado'))
  })

  it('Rechazar envía la decisión contraria', async () => {
    const user = userEvent.setup()
    serve(pending())
    http.patch.mockResolvedValue({ data: {} })
    renderDetail()

    await user.click(await screen.findByRole('button', { name: 'Rechazar' }))

    await waitFor(() =>
      expect(http.patch).toHaveBeenCalledWith(`/detections/pending/${ID}/respond`, expect.objectContaining({ decision: 'denied' })),
    )
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Paso rechazado'))
  })

  it('mientras responde, los dos botones se bloquean', async () => {
    const user = userEvent.setup()
    serve(pending())
    http.patch.mockReturnValue(new Promise(() => undefined))
    renderDetail()

    await user.click(await screen.findByRole('button', { name: 'Aprobar' }))

    expect(await screen.findByRole('button', { name: 'Aprobando…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeDisabled()
  })

  it('409: otra persona ya respondió; avisa y vuelve a pedir el estado', async () => {
    const user = userEvent.setup()
    serve(pending())
    http.patch.mockRejectedValue(axiosError(409, 'Ya respondida'))
    renderDetail()
    await user.click(await screen.findByRole('button', { name: 'Aprobar' }))

    await waitFor(() => expect(toastMock.info).toHaveBeenCalledWith(expect.stringContaining('Otra persona ya respondió')))
    expect(toastMock.error).not.toHaveBeenCalled()
    // El estado se pide de nuevo: la lista y el detalle muestran lo que decidió la otra persona.
    await waitFor(() => expect(http.get.mock.calls.filter(([url]) => url === `/detections/plates/attempts/${ID}`).length).toBeGreaterThan(1))
  })

  it('400: el aviso venció; lo dice y vuelve a pedir el estado', async () => {
    const user = userEvent.setup()
    serve(pending())
    http.patch.mockRejectedValue(axiosError(400, 'Expirada'))
    renderDetail()
    await user.click(await screen.findByRole('button', { name: 'Rechazar' }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('El aviso venció: ya no se puede aprobar ni rechazar.'))
  })

  it('otro error muestra su mensaje', async () => {
    const user = userEvent.setup()
    serve(pending())
    http.patch.mockRejectedValue(axiosError(500, 'Servidor caído'))
    renderDetail()
    await user.click(await screen.findByRole('button', { name: 'Aprobar' }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Servidor caído'))
  })

  it('sin permiso para responder no hay botones, solo la explicación', async () => {
    permissions.granted = []
    serve(pending())
    renderDetail()

    expect(await screen.findByText('Solo portería o la administración pueden responder este aviso.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Aprobar' })).not.toBeInTheDocument()
  })

  it('al vencer el plazo el panel pasa a "Sin respuesta" y pide el estado real', async () => {
    serve(pending({ expiresAt: new Date(Date.now() + 1100).toISOString() }))
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'Espera en la entrada' })).toBeInTheDocument()

    expect(await screen.findByRole('heading', { name: 'Nadie respondió' }, { timeout: 4000 })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Aprobar' })).not.toBeInTheDocument()
    await waitFor(() => expect(http.get.mock.calls.filter(([url]) => url === `/detections/plates/attempts/${ID}`).length).toBeGreaterThan(1))
  })

  it('al vencer pide solo este intento y los totales, no las listas', async () => {
    serve(pending({ expiresAt: new Date(Date.now() + 1100).toISOString() }))
    const { queryClient } = renderDetail()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await screen.findByRole('heading', { name: 'Espera en la entrada' })

    await screen.findByRole('heading', { name: 'Nadie respondió' }, { timeout: 4000 })

    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey)
    expect(keys).toContainEqual(['detections', 'attempt', ID])
    expect(keys).toContainEqual(['detections', 'stats'])
    expect(keys).not.toContainEqual(['detections'])
  })
})

describe('VehicleDetail: errores de carga', () => {
  it('404: no existe o no es de tu condominio, sin Reintentar', async () => {
    serve(axiosError(404, 'No existe'))
    renderDetail()

    expect(await screen.findByRole('heading', { name: 'No encontramos este registro' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Volver a la lista' })).toBeInTheDocument()
  })

  it('con la fila de la lista a la vista, un 404 igual muestra "No encontramos este registro"', async () => {
    serve(axiosError(404, 'No existe'))
    renderDetail(makeAttempt())

    expect(await screen.findByRole('heading', { name: 'No encontramos este registro' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Entró a las 18:04' })).not.toBeInTheDocument()
    expect(http.get.mock.calls.filter(([url]) => url === `/detections/plates/attempts/${ID}`)).toHaveLength(1)
  })

  it('con la fila de la lista a la vista, una falla de red muestra el error y no el relleno', async () => {
    serve(axiosError(500, 'Error interno'))
    renderDetail(makeAttempt())

    expect(await screen.findByRole('heading', { name: 'No pudimos cargar el registro' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Entró a las 18:04' })).not.toBeInTheDocument()
  })

  it('una falla de red permite reintentar', async () => {
    const user = userEvent.setup()
    http.get.mockImplementation(
      routeGet([[`/detections/plates/attempts/${ID}`, () => axiosError(500, 'Error interno')], IMAGE_ROUTE]),
    )
    renderDetail()

    expect(await screen.findByRole('heading', { name: 'No pudimos cargar el registro' })).toBeInTheDocument()
    serve(makeAttempt())
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(await screen.findByRole('heading', { name: 'Entró a las 18:04' })).toBeInTheDocument()
  })

  it('mientras carga muestra siluetas con aviso accesible', () => {
    http.get.mockReturnValue(new Promise(() => undefined))
    renderDetail()

    expect(screen.getByRole('status')).toHaveTextContent('Cargando el detalle')
  })
})
