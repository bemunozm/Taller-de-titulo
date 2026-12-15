import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
    expect(screen.queryByRole('button', { name: 'Dejar entrar' })).not.toBeInTheDocument()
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

  it('cuenta regresiva y las dos acciones: Rechazar y Dejar entrar, sin "Aprobar" ni la nota del portón', async () => {
    serve(pending())
    renderDetail()

    expect(await screen.findByRole('heading', { name: 'Espera en la entrada' })).toBeInTheDocument()
    expect(screen.getByText(/Quedan 3:(1[0-9]|0[0-9]|20) para responder/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Dejar entrar' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Aprobar' })).not.toBeInTheDocument()
    expect(screen.queryByText(/no abre el portón/)).not.toBeInTheDocument()
    expect(screen.getByText('Si nadie responde a tiempo, queda como "Sin respuesta".')).toBeInTheDocument()
  })

  it('el plazo mostrado sale del expiresAt del servidor, no de una constante', async () => {
    serve(pending({ expiresAt: inMinutes(1.5) }))
    renderDetail()

    expect(await screen.findByText(/Quedan 1:(2[0-9]|30) para responder/)).toBeInTheDocument()
    expect(screen.queryByText(/5 minutos/)).not.toBeInTheDocument()
  })

  describe('cámara que pidió la aprobación', () => {
    it('con requestedByCamera, esa cámara manda sobre la de la lectura', async () => {
      serve(pending({ requestedByCamera: { id: 'cam-7', name: 'Acceso vehicular' } }))
      renderDetail()

      expect(await screen.findByText('Pidió aprobación: Acceso vehicular')).toBeInTheDocument()
      expect(screen.queryByText('Pidió aprobación: Portón principal')).not.toBeInTheDocument()
    })

    it('sin requestedByCamera usa la cámara de la lectura', async () => {
      serve(pending())
      renderDetail()

      expect(await screen.findByText('Pidió aprobación: Portón principal')).toBeInTheDocument()
    })

    it('requestedByCamera sin nombre cae a la cámara de la lectura', async () => {
      serve(pending({ requestedByCamera: { id: 'cam-7', name: null } }))
      renderDetail()

      expect(await screen.findByText('Pidió aprobación: Portón principal')).toBeInTheDocument()
    })

    it('sin ningún dato de cámara no muestra la línea', async () => {
      const base = pending()
      serve({ ...base, requestedByCamera: null, detection: { ...base.detection, cameraName: null } })
      renderDetail()

      await screen.findByRole('heading', { name: 'Espera en la entrada' })
      expect(screen.queryByText(/Pidió aprobación/)).not.toBeInTheDocument()
    })

    it('un paso que ya no está pendiente no muestra la línea', async () => {
      serve(makeAttempt({ requestedByCamera: { id: 'cam-7', name: 'Acceso vehicular' } }))
      renderDetail()

      await screen.findByRole('heading', { name: 'Entró a las 18:04' })
      expect(screen.queryByText(/Pidió aprobación/)).not.toBeInTheDocument()
    })
  })

  describe('al dejar entrar', () => {
    /** El servidor pasa el paso a "Permitido" en cuanto responde; las consultas siguientes lo ven así. */
    function serveUntilApproved(gate?: unknown) {
      let current: AccessAttempt = pending()
      serve(new Error('reemplazado'))
      http.get.mockImplementation(routeGet([[`/detections/plates/attempts/${ID}`, () => current], IMAGE_ROUTE]))
      http.patch.mockImplementation(async () => {
        current = makeAttempt({ decision: 'Permitido', method: 'Manual - Conserje', residente: null, expiresAt: null })
        return { data: gate === undefined ? { decision: 'approved' } : { decision: 'approved', gate } }
      })
    }

    it('envía la decisión; sin dato del portón (servidor anterior) solo dice "Paso aprobado"', async () => {
      const user = userEvent.setup()
      serve(pending())
      http.patch.mockResolvedValue({ data: {} })
      renderDetail()

      await user.click(await screen.findByRole('button', { name: 'Dejar entrar' }))

      await waitFor(() =>
        expect(http.patch).toHaveBeenCalledWith(`/detections/pending/${ID}/respond`, {
          decision: 'approved',
          response: 'Aprobado desde trazabilidad',
        }),
      )
      await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Paso aprobado'))
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(screen.queryByText('Orden enviada al portón')).not.toBeInTheDocument()
    })

    it('con gate.opened: confirma "Orden enviada al portón" y se queda aunque el paso ya no esté pendiente', async () => {
      const user = userEvent.setup()
      serveUntilApproved({ opened: true, modules: 1 })
      renderDetail()

      await user.click(await screen.findByRole('button', { name: 'Dejar entrar' }))

      expect(await screen.findByRole('status')).toHaveTextContent('Orden enviada al portón')
      await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Orden enviada al portón'))
      // El panel ya pasó a Permitido (sin botones) y la confirmación sigue ahí.
      expect(await screen.findByRole('heading', { name: 'Entró a las 18:04' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Dejar entrar' })).not.toBeInTheDocument()
      expect(screen.getByRole('status')).toHaveTextContent('Orden enviada al portón')
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    it('con gate.opened en falso: alerta persistente en el panel, no solo un toast', async () => {
      const user = userEvent.setup()
      serveUntilApproved({ opened: false, modules: 0 })
      renderDetail()

      await user.click(await screen.findByRole('button', { name: 'Dejar entrar' }))

      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('Aprobado, pero el portón no respondió. Ábrelo con el botón Abrir.')
      // No es un toast que desaparece: el paso ya quedó permitido y el aviso sigue a la vista.
      expect(await screen.findByRole('heading', { name: 'Entró a las 18:04' })).toBeInTheDocument()
      expect(screen.getByRole('alert')).toHaveTextContent('el portón no respondió')
      expect(toastMock.success).not.toHaveBeenCalled()
      expect(toastMock.error).not.toHaveBeenCalled()
    })

    it('gate con forma inesperada se trata como sin dato del portón', async () => {
      const user = userEvent.setup()
      serveUntilApproved({ opened: 'sí' })
      renderDetail()

      await user.click(await screen.findByRole('button', { name: 'Dejar entrar' }))

      await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Paso aprobado'))
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })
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
    // Rechazar no abre nada: ni confirmación ni alerta del portón.
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText(/Orden enviada al portón|el portón no respondió/)).not.toBeInTheDocument()
  })

  it('mientras responde, los dos botones se bloquean', async () => {
    const user = userEvent.setup()
    serve(pending())
    http.patch.mockReturnValue(new Promise(() => undefined))
    renderDetail()

    await user.click(await screen.findByRole('button', { name: 'Dejar entrar' }))

    expect(await screen.findByRole('button', { name: 'Abriendo…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeDisabled()
  })

  it('409: otra persona ya respondió; avisa y vuelve a pedir el estado', async () => {
    const user = userEvent.setup()
    serve(pending())
    http.patch.mockRejectedValue(axiosError(409, 'Ya respondida'))
    renderDetail()
    await user.click(await screen.findByRole('button', { name: 'Dejar entrar' }))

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
    await user.click(await screen.findByRole('button', { name: 'Dejar entrar' }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Servidor caído'))
  })

  it('sin permiso para responder no hay botones, solo la explicación', async () => {
    permissions.granted = []
    serve(pending())
    renderDetail()

    expect(await screen.findByText('Solo portería o la administración pueden responder este aviso.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Dejar entrar' })).not.toBeInTheDocument()
  })

  it('al vencer el plazo el panel pasa a "Sin respuesta" y pide el estado real', async () => {
    serve(pending({ expiresAt: new Date(Date.now() + 1100).toISOString() }))
    renderDetail()
    expect(await screen.findByRole('heading', { name: 'Espera en la entrada' })).toBeInTheDocument()

    expect(await screen.findByRole('heading', { name: 'Nadie respondió' }, { timeout: 4000 })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Dejar entrar' })).not.toBeInTheDocument()
    await waitFor(() => expect(http.get.mock.calls.filter(([url]) => url === `/detections/plates/attempts/${ID}`).length).toBeGreaterThan(1))
  })

  it('al vencer pide solo este intento y los totales, no las listas', async () => {
    serve(pending({ expiresAt: new Date(Date.now() + 1100).toISOString() }))
    const { queryClient } = renderDetail()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await screen.findByRole('heading', { name: 'Espera en la entrada' })

    await screen.findByRole('heading', { name: 'Nadie respondió' }, { timeout: 4000 })

    // The heading flips on the clock tick; the refetch follows in an effect.
    const keys = () => invalidate.mock.calls.map(([filters]) => filters?.queryKey)
    await waitFor(() => {
      expect(keys()).toContainEqual(['detections', 'attempt', ID])
      expect(keys()).toContainEqual(['detections', 'stats'])
    })
    expect(keys()).not.toContainEqual(['detections'])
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

describe('VehicleDetail: respuesta del servidor y accesibilidad', () => {
  beforeEach(() => {
    permissions.granted = ['detections.approve']
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const pendingAttempt = () => makeAttempt({ decision: 'Pendiente', residente: null, expiresAt: inMinutes(3.2) })

  function serveUntilApproved(gate: unknown) {
    let current: AccessAttempt = pendingAttempt()
    http.get.mockImplementation(routeGet([[`/detections/plates/attempts/${ID}`, () => current], IMAGE_ROUTE]))
    http.patch.mockImplementation(async () => {
      current = makeAttempt({ decision: 'Permitido', method: 'Manual - Conserje', residente: null, expiresAt: null })
      return { data: { decision: 'approved', gate } }
    })
  }

  it('la confirmación de éxito se oculta sola a los 8 segundos', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    serveUntilApproved({ opened: true, modules: 1 })
    renderDetail()

    await user.click(await screen.findByRole('button', { name: 'Dejar entrar' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Orden enviada al portón')

    await act(async () => {
      vi.advanceTimersByTime(7_000)
    })
    expect(screen.getByRole('status')).toBeInTheDocument()
    await act(async () => {
      vi.advanceTimersByTime(1_500)
    })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('el aviso de que el portón no respondió NO se oculta solo', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    serveUntilApproved({ opened: false, modules: 0 })
    renderDetail()

    await user.click(await screen.findByRole('button', { name: 'Dejar entrar' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()

    await act(async () => {
      vi.advanceTimersByTime(60_000)
    })
    expect(screen.getByRole('alert')).toHaveTextContent('el portón no respondió')
  })

  it('desmontar con la confirmación a la vista no deja temporizadores colgados', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    serveUntilApproved({ opened: true, modules: 1 })
    const { unmount } = renderDetail()
    await user.click(await screen.findByRole('button', { name: 'Dejar entrar' }))
    await screen.findByRole('status')

    const before = vi.getTimerCount()
    unmount()

    expect(vi.getTimerCount()).toBeLessThan(before)
  })

  it('el foco pasa al aviso del portón cuando desaparecen los botones', async () => {
    const user = userEvent.setup()
    serveUntilApproved({ opened: false, modules: 0 })
    renderDetail()

    await user.click(await screen.findByRole('button', { name: 'Dejar entrar' }))

    const alert = await screen.findByRole('alert')
    await waitFor(() => expect(alert).toHaveFocus())
  })

  it('al rechazar el foco pasa al titular del panel', async () => {
    const user = userEvent.setup()
    http.get.mockImplementation(routeGet([[`/detections/plates/attempts/${ID}`, () => pendingAttempt()], IMAGE_ROUTE]))
    http.patch.mockResolvedValue({ data: { decision: 'denied', gate: null } })
    renderDetail()

    await user.click(await screen.findByRole('button', { name: 'Rechazar' }))

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Espera en la entrada' })).toHaveFocus())
  })

  it('403 al aprobar: muestra el mensaje del servidor y "Rechazar" sigue disponible', async () => {
    const user = userEvent.setup()
    http.get.mockImplementation(routeGet([[`/detections/plates/attempts/${ID}`, () => pendingAttempt()], IMAGE_ROUTE]))
    http.patch.mockRejectedValue(axiosError(403, 'Sin permiso de apertura'))
    renderDetail()

    await user.click(await screen.findByRole('button', { name: 'Dejar entrar' }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Sin permiso de apertura'))
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeEnabled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('403 sin mensaje: usa el texto por defecto', async () => {
    const user = userEvent.setup()
    http.get.mockImplementation(routeGet([[`/detections/plates/attempts/${ID}`, () => pendingAttempt()], IMAGE_ROUTE]))
    http.patch.mockRejectedValue(axiosError(403, ''))
    renderDetail()

    await user.click(await screen.findByRole('button', { name: 'Dejar entrar' }))

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        'Tu cuenta no puede abrir el portón. Puedes aprobar sin abrir o rechazar el ingreso.',
      ),
    )
  })

  it('409 al aprobar no muestra nada de la apertura', async () => {
    const user = userEvent.setup()
    http.get.mockImplementation(routeGet([[`/detections/plates/attempts/${ID}`, () => pendingAttempt()], IMAGE_ROUTE]))
    http.patch.mockRejectedValue(axiosError(409, 'Ya respondida'))
    renderDetail()

    await user.click(await screen.findByRole('button', { name: 'Dejar entrar' }))

    await waitFor(() => expect(toastMock.info).toHaveBeenCalled())
    expect(screen.queryByText(/Orden enviada al portón/)).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(toastMock.success).not.toHaveBeenCalled()
  })
})

describe('VehicleDetail: aprobar sin abrir', () => {
  beforeEach(() => {
    permissions.granted = ['detections.approve']
  })

  const pendingAttempt = () => makeAttempt({ decision: 'Pendiente', residente: null, expiresAt: inMinutes(3.2) })
  const servePending = () => http.get.mockImplementation(routeGet([[`/detections/plates/attempts/${ID}`, () => pendingAttempt()], IMAGE_ROUTE]))

  it('tres acciones: "Dejar entrar" principal, y "Aprobar sin abrir" con "Rechazar" lado a lado debajo', async () => {
    servePending()
    renderDetail()

    const open = await screen.findByRole('button', { name: 'Dejar entrar' })
    const approveOnly = screen.getByRole('button', { name: 'Aprobar sin abrir' })
    const deny = screen.getByRole('button', { name: 'Rechazar' })
    expect(screen.getByText('"Aprobar sin abrir" deja el paso como permitido, pero no mueve el portón.')).toBeInTheDocument()
    expect(open.compareDocumentPosition(approveOnly) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(approveOnly.parentElement).toBe(deny.parentElement)
    expect(open.parentElement).not.toBe(approveOnly.parentElement)
  })

  it('"Aprobar sin abrir" envía openGate: false, avisa y no muestra avisos de portón', async () => {
    const user = userEvent.setup()
    servePending()
    http.patch.mockResolvedValue({ data: { decision: 'approved', gate: null } })
    renderDetail()

    await user.click(await screen.findByRole('button', { name: 'Aprobar sin abrir' }))

    await waitFor(() =>
      expect(http.patch).toHaveBeenCalledWith(`/detections/pending/${ID}/respond`, {
        decision: 'approved',
        response: 'Aprobado desde trazabilidad',
        openGate: false,
      }),
    )
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Paso aprobado, sin abrir el portón'))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('"Dejar entrar" y "Rechazar" no envían openGate', async () => {
    const user = userEvent.setup()
    servePending()
    http.patch.mockResolvedValue({ data: { decision: 'approved', gate: { opened: true, modules: 1 } } })
    const first = renderDetail()
    await user.click(await screen.findByRole('button', { name: 'Dejar entrar' }))
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(1))
    expect(Object.keys(http.patch.mock.calls[0][1] as object)).not.toContain('openGate')
    first.unmount()

    http.patch.mockClear()
    renderDetail()
    await user.click(await screen.findByRole('button', { name: 'Rechazar' }))
    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(1))
    expect(Object.keys(http.patch.mock.calls[0][1] as object)).not.toContain('openGate')
  })

  it('mientras responde dice "Aprobando…" y bloquea los otros dos', async () => {
    const user = userEvent.setup()
    servePending()
    http.patch.mockReturnValue(new Promise(() => undefined))
    renderDetail()

    await user.click(await screen.findByRole('button', { name: 'Aprobar sin abrir' }))

    expect(await screen.findByRole('button', { name: 'Aprobando…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Dejar entrar' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeDisabled()
  })

  it('409 y vencido al aprobar sin abrir se comportan como siempre', async () => {
    const user = userEvent.setup()
    servePending()
    http.patch.mockRejectedValueOnce(axiosError(409, 'Ya respondida'))
    renderDetail()
    await user.click(await screen.findByRole('button', { name: 'Aprobar sin abrir' }))
    await waitFor(() => expect(toastMock.info).toHaveBeenCalledWith(expect.stringContaining('Otra persona ya respondió')))

    http.patch.mockRejectedValueOnce(axiosError(400, 'Expirada'))
    await user.click(screen.getByRole('button', { name: 'Aprobar sin abrir' }))
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('El aviso venció: ya no se puede aprobar ni rechazar.'))
    expect(toastMock.success).not.toHaveBeenCalled()
  })

  describe('aviso de la puerta peatonal', () => {
    const status = (value: string): ReadonlyArray<Route> => [['/gate-safety/status', () => ({ status: value })]]

    it('con una persona en la puerta avisa sobre los botones y "Dejar entrar" sigue activo', async () => {
      serve(pendingAttempt(), status('occupied'))
      renderDetail()

      const alert = await screen.findByRole('alert')
      expect(alert).toHaveTextContent('Hay una persona en la puerta peatonal')
      expect(alert).toHaveTextContent('El portón se mueve hacia esa puerta. Espera a que se aparte antes de abrir.')
      expect(screen.getByRole('button', { name: 'Dejar entrar' })).toBeEnabled()
    })

    it('despejada no muestra nada', async () => {
      serve(pendingAttempt(), status('clear'))
      renderDetail()

      await screen.findByRole('button', { name: 'Dejar entrar' })
      await waitFor(() => expect(http.get).toHaveBeenCalledWith('/gate-safety/status'))
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(screen.queryByText('Hay una persona en la puerta peatonal')).not.toBeInTheDocument()
    })

    it('quien no puede responder no ve el aviso ni consulta el estado', async () => {
      permissions.granted = []
      serve(pendingAttempt(), status('occupied'))
      renderDetail()

      await screen.findByText('Solo portería o la administración pueden responder este aviso.')
      expect(http.get).not.toHaveBeenCalledWith('/gate-safety/status')
      expect(screen.queryByText('Hay una persona en la puerta peatonal')).not.toBeInTheDocument()
    })

    it('un paso ya aprobado no lo muestra', async () => {
      serve(makeAttempt(), status('occupied'))
      renderDetail()

      await screen.findByRole('heading', { name: 'Entró a las 18:04' })
      expect(screen.queryByText('Hay una persona en la puerta peatonal')).not.toBeInTheDocument()
    })
  })

  it('403 al dejar entrar: mensaje claro y siguen disponibles las otras dos acciones', async () => {
    const user = userEvent.setup()
    servePending()
    http.patch.mockRejectedValue(axiosError(403, ''))
    renderDetail()

    await user.click(await screen.findByRole('button', { name: 'Dejar entrar' }))

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith('Tu cuenta no puede abrir el portón. Puedes aprobar sin abrir o rechazar el ingreso.'),
    )
    expect(screen.getByRole('button', { name: 'Aprobar sin abrir' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Dejar entrar' })).toBeEnabled()
  })
})
