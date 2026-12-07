import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import type { AppNotification } from '@/types/index'
import { PENDING_ALREADY_RESPONDED_MESSAGE } from '@/api/PendingDetectionsAPI'
import { imageBlob } from '@/test/imageBlob'
import { renderWithProviders } from '@/test/renderWithProviders'
import { GATE_NOT_RESPONDING_MESSAGE } from './GateOutcomeNotice'
import { DEFAULT_PENDING_REASON, UnknownVehicleApprovalDialog } from './UnknownVehicleApprovalDialog'

// API real de detecciones pendientes sobre un axios simulado.
const apiMock = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const notificationsState = vi.hoisted(() => ({
  notifications: [] as AppNotification[],
  markAsRead: vi.fn(),
}))
vi.mock('@/hooks/useNotifications', () => ({
  useNotifications: () => ({
    notifications: notificationsState.notifications,
    markAsRead: notificationsState.markAsRead,
  }),
}))

function httpError(status: number, data: unknown): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() }
  const response: AxiosResponse = { status, statusText: '', headers: {}, config, data }
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response)
}

const ATTEMPT_ID = '11111111-1111-4111-8111-111111111111'
const NOTIFICATION_ID = 'notif-1'

function unknownVehicleNotification(extraData: Record<string, unknown> = {}, id: string = NOTIFICATION_ID): AppNotification {
  return {
    id,
    read: false,
    receivedAt: new Date(),
    payload: {
      title: 'Vehículo no reconocido',
      message: 'Patente ABCD12',
      type: 'UNKNOWN_VEHICLE',
      timestamp: new Date(),
      data: {
        requiresAction: true,
        attemptId: ATTEMPT_ID,
        detectionId: 'det-1',
        plate: 'ABCD12',
        reason: 'Patente sin registro',
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        ...extraData,
      },
    },
  }
}

function frameRequests(): string[] {
  return apiMock.get.mock.calls.map(([path]) => String(path)).filter((path) => path.endsWith('/frame'))
}

beforeEach(() => {
  vi.clearAllMocks()
  notificationsState.notifications = [unknownVehicleNotification()]
  apiMock.get.mockResolvedValue({ data: { active: true } })
})

describe('UnknownVehicleApprovalDialog: cuadro completo del vehículo', () => {
  beforeEach(() => {
    apiMock.get.mockImplementation(async (path: string) =>
      path.endsWith('/frame') ? { data: imageBlob() } : { data: { active: true } },
    )
  })

  it('con hasFrame pide el cuadro por el id de la detección y permite ampliarlo', async () => {
    notificationsState.notifications = [unknownVehicleNotification({ hasFrame: true })]
    const user = userEvent.setup()
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    const frame = await screen.findByAltText('Vehículo detectado')
    expect(frame).toHaveAttribute('src', expect.stringMatching(/^blob:/))
    expect(frameRequests()).toEqual(['/detections/plates/det-1/frame'])

    await user.click(screen.getByRole('button', { name: 'Ampliar imagen: Vehículo detectado' }))
    expect(await screen.findByRole('button', { name: /Descargar/ })).toBeInTheDocument()
    // Ampliar no vuelve a pedir la imagen.
    expect(frameRequests()).toHaveLength(1)
  })

  it('sin hasFrame no muestra ni pide imagen', async () => {
    notificationsState.notifications = [unknownVehicleNotification({ hasFrame: false })]
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    await screen.findByRole('button', { name: 'Dejar entrar' })
    expect(screen.queryByAltText('Vehículo detectado')).not.toBeInTheDocument()
    expect(frameRequests()).toEqual([])
  })

  it('una notificación antigua con fullFramePath (sin hasFrame) no usa esa ruta como imagen', async () => {
    notificationsState.notifications = [unknownVehicleNotification({ fullFramePath: 'https://cdn.example.cl/f.jpg' })]
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    await screen.findByRole('button', { name: 'Dejar entrar' })
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(frameRequests()).toEqual([])
  })
})

describe('UnknownVehicleApprovalDialog: detección ya respondida (409)', () => {
  it('muestra el motivo, deshabilita las acciones, marca la notificación y refresca las detecciones', async () => {
    apiMock.patch.mockRejectedValueOnce(httpError(409, { message: 'Conflict' }))
    const user = userEvent.setup()
    const { queryClient } = renderWithProviders(<UnknownVehicleApprovalDialog />)
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries')

    const approve = await screen.findByRole('button', { name: 'Dejar entrar' })
    await waitFor(() => expect(approve).toBeEnabled())
    await user.click(approve)

    expect((await screen.findAllByText(PENDING_ALREADY_RESPONDED_MESSAGE)).length).toBeGreaterThan(0)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Dejar entrar' })).toBeDisabled())
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeDisabled()
    expect(notificationsState.markAsRead).toHaveBeenCalledWith(NOTIFICATION_ID)
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['detections'] })
  })

  it('otro error (vencida, 400) se muestra pero no marca la notificación', async () => {
    apiMock.patch.mockRejectedValueOnce(httpError(400, { message: 'La detección expiró' }))
    const user = userEvent.setup()
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    const reject = await screen.findByRole('button', { name: 'Rechazar' })
    await waitFor(() => expect(reject).toBeEnabled())
    await user.click(reject)

    expect(await screen.findByText('La detección expiró')).toBeInTheDocument()
    expect(notificationsState.markAsRead).not.toHaveBeenCalled()
  })
})

async function clickWhenReady(name: string) {
  const user = userEvent.setup()
  const button = await screen.findByRole('button', { name })
  await waitFor(() => expect(button).toBeEnabled())
  await user.click(button)
}

describe('UnknownVehicleApprovalDialog: textos y datos del aviso', () => {
  it('ofrece "Rechazar" y "Dejar entrar" (sin los textos anteriores)', async () => {
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    expect(await screen.findByRole('button', { name: 'Dejar entrar' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Aprobar Acceso' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Rechazar Acceso' })).not.toBeInTheDocument()
  })

  it('el motivo sale del aviso, no del texto fijo de "no es residente"', async () => {
    notificationsState.notifications = [unknownVehicleNotification({ reason: 'Vehículo inactivo' })]
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    expect(await screen.findByText('Vehículo inactivo')).toBeInTheDocument()
    expect(screen.queryByText(/no está registrado como residente/)).not.toBeInTheDocument()
  })

  it('sin motivo en el aviso usa un texto por defecto', async () => {
    notificationsState.notifications = [unknownVehicleNotification({ reason: undefined })]
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    expect(await screen.findByText(DEFAULT_PENDING_REASON)).toBeInTheDocument()
  })

  it('muestra la cámara que pidió la aprobación', async () => {
    notificationsState.notifications = [unknownVehicleNotification({ cameraId: 'cam-7', cameraName: 'Acceso vehicular' })]
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    expect(await screen.findByText('Pidió aprobación')).toBeInTheDocument()
    expect(screen.getByText('Acceso vehicular')).toBeInTheDocument()
  })

  it('un aviso antiguo, sin cámara, no muestra esa fila', async () => {
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    await screen.findByRole('button', { name: 'Dejar entrar' })
    expect(screen.queryByText('Pidió aprobación')).not.toBeInTheDocument()
  })

  it('el aviso de poco tiempo solo sale en el último minuto', async () => {
    // El aviso del beforeEach vence en 10 minutos: no hay advertencia.
    const first = renderWithProviders(<UnknownVehicleApprovalDialog />)
    await screen.findByRole('button', { name: 'Dejar entrar' })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Dejar entrar' })).toBeEnabled())
    expect(screen.queryByText('Tiempo limitado')).not.toBeInTheDocument()
    first.unmount()

    notificationsState.notifications = [unknownVehicleNotification({ expiresAt: new Date(Date.now() + 45_000).toISOString() })]
    renderWithProviders(<UnknownVehicleApprovalDialog />)
    expect(await screen.findByText('Tiempo limitado')).toBeInTheDocument()
    expect(screen.getByText(/Este aviso vence en (4[0-5]) segundos/)).toBeInTheDocument()
  })
})

describe('UnknownVehicleApprovalDialog: al dejar entrar', () => {
  it('con gate.opened: confirma "Orden enviada al portón", marca la notificación y cierra el diálogo', async () => {
    apiMock.patch.mockResolvedValueOnce({ data: { decision: 'approved', gate: { opened: true, modules: 1 } } })
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    await clickWhenReady('Dejar entrar')

    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Orden enviada al portón'))
    expect(apiMock.patch).toHaveBeenCalledWith(`/detections/pending/${ATTEMPT_ID}/respond`, {
      decision: 'approved',
      response: 'Aprobado manualmente por conserje',
    })
    expect(notificationsState.markAsRead).toHaveBeenCalledWith(NOTIFICATION_ID)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Dejar entrar' })).not.toBeInTheDocument())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('con gate.opened en falso: el diálogo NO se cierra y deja una alerta hasta pulsar "Entendido"', async () => {
    apiMock.patch.mockResolvedValueOnce({ data: { decision: 'approved', gate: { opened: false, modules: 0 } } })
    const user = userEvent.setup()
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    const approve = await screen.findByRole('button', { name: 'Dejar entrar' })
    await waitFor(() => expect(approve).toBeEnabled())
    await user.click(approve)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(GATE_NOT_RESPONDING_MESSAGE)
    expect(alert).toHaveTextContent('Aprobado, pero el portón no respondió. Ábrelo con el botón Abrir.')
    // La decisión ya está tomada: no se puede decidir otra vez, solo entender el aviso.
    expect(screen.queryByRole('button', { name: 'Dejar entrar' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Rechazar' })).not.toBeInTheDocument()
    expect(notificationsState.markAsRead).toHaveBeenCalledWith(NOTIFICATION_ID)
    expect(toastMock.success).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Entendido' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  })

  it('respuesta sin gate (servidor anterior): "Paso aprobado" y se cierra', async () => {
    apiMock.patch.mockResolvedValueOnce({ data: { decision: 'approved' } })
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    await clickWhenReady('Dejar entrar')

    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Paso aprobado'))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Dejar entrar' })).not.toBeInTheDocument())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('mientras responde dice "Abriendo…" y bloquea el otro botón', async () => {
    apiMock.patch.mockReturnValueOnce(new Promise(() => undefined))
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    await clickWhenReady('Dejar entrar')

    expect(await screen.findByRole('button', { name: 'Abriendo…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeDisabled()
  })
})

describe('UnknownVehicleApprovalDialog: al rechazar', () => {
  it('no dice nada del portón: cierra sin avisos de apertura', async () => {
    apiMock.patch.mockResolvedValueOnce({ data: { decision: 'denied' } })
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    await clickWhenReady('Rechazar')

    await waitFor(() => expect(notificationsState.markAsRead).toHaveBeenCalledWith(NOTIFICATION_ID))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Rechazar' })).not.toBeInTheDocument())
    expect(toastMock.success).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText(/Orden enviada|sin abrir el portón|no respondió/)).not.toBeInTheDocument()
  })

  it('ignora un gate que llegara en el rechazo', async () => {
    apiMock.patch.mockResolvedValueOnce({ data: { decision: 'denied', gate: null } })
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    await clickWhenReady('Rechazar')

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Rechazar' })).not.toBeInTheDocument())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

const SECOND_ID = 'notif-2'
const SECOND_ATTEMPT_ID = '22222222-2222-4222-8222-222222222222'

function twoNotifications() {
  notificationsState.notifications = [
    unknownVehicleNotification(),
    unknownVehicleNotification({ attemptId: SECOND_ATTEMPT_ID, detectionId: 'det-2', plate: 'ZZZZ99' }, SECOND_ID),
  ]
}

/** Deja correr el temporizador de limpieza (300 ms) del cierre del primer aviso. */
const waitForCleanupTimer = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)) })

describe('UnknownVehicleApprovalDialog: dos avisos seguidos', () => {
  it.each([
    ['"Entendido" tras el aviso del portón', 'Dejar entrar', { decision: 'approved', gate: { opened: false, modules: 0 } }, 'Entendido'],
    ['aprobar con la orden enviada', 'Dejar entrar', { decision: 'approved', gate: { opened: true, modules: 1 } }, null],
    ['rechazar', 'Rechazar', { decision: 'denied' }, null],
  ])('al cerrar el primero por %s, el segundo sigue visible pasados 300 ms', async (_label, action, body, thenClick) => {
    twoNotifications()
    apiMock.patch.mockResolvedValueOnce({ data: body })
    const user = userEvent.setup()
    renderWithProviders(<UnknownVehicleApprovalDialog />)
    expect(await screen.findByText('ABCD12')).toBeInTheDocument()

    await clickWhenReady(action)
    if (thenClick) await user.click(await screen.findByRole('button', { name: thenClick }))

    expect(await screen.findByText('ZZZZ99')).toBeInTheDocument()
    await waitForCleanupTimer()
    expect(screen.getByText('ZZZZ99')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Dejar entrar' })).toBeInTheDocument()
  })
})

describe('UnknownVehicleApprovalDialog: aviso de que el portón no respondió', () => {
  async function approveWithoutGate() {
    apiMock.patch.mockResolvedValueOnce({ data: { decision: 'approved', gate: { opened: false, modules: 0 } } })
    renderWithProviders(<UnknownVehicleApprovalDialog />)
    await clickWhenReady('Dejar entrar')
    return screen.findByRole('alert')
  }

  it('Escape y el clic en el fondo no lo cierran: solo "Entendido"', async () => {
    const user = userEvent.setup()
    await approveWithoutGate()

    await user.keyboard('{Escape}')
    await user.click(document.body)
    await waitForCleanupTimer()

    expect(screen.getByRole('alert')).toHaveTextContent(GATE_NOT_RESPONDING_MESSAGE)
    await user.click(screen.getByRole('button', { name: 'Entendido' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  })

  it('el foco pasa a "Entendido"', async () => {
    await approveWithoutGate()

    await waitFor(() => expect(screen.getByRole('button', { name: 'Entendido' })).toHaveFocus())
  })
})

describe('UnknownVehicleApprovalDialog: si marcar como leída falla', () => {
  it('con la orden enviada igual muestra el resultado y cierra, sin error engañoso', async () => {
    notificationsState.markAsRead.mockRejectedValueOnce(new Error('sin red'))
    apiMock.patch.mockResolvedValueOnce({ data: { decision: 'approved', gate: { opened: true, modules: 1 } } })
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    await clickWhenReady('Dejar entrar')

    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Orden enviada al portón'))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Dejar entrar' })).not.toBeInTheDocument())
    expect(screen.queryByText('sin red')).not.toBeInTheDocument()
  })

  it('con el portón sin respuesta igual muestra la alerta y bloquea decidir de nuevo', async () => {
    notificationsState.markAsRead.mockRejectedValueOnce(new Error('sin red'))
    apiMock.patch.mockResolvedValueOnce({ data: { decision: 'approved', gate: { opened: false, modules: 0 } } })
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    await clickWhenReady('Dejar entrar')

    expect(await screen.findByRole('alert')).toHaveTextContent(GATE_NOT_RESPONDING_MESSAGE)
    expect(screen.queryByText('sin red')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Dejar entrar' })).not.toBeInTheDocument()
  })
})

describe('UnknownVehicleApprovalDialog: casos del servidor al aprobar', () => {
  it('403 con mensaje del servidor: lo muestra, no marca la notificación y deja "Rechazar"', async () => {
    apiMock.patch.mockRejectedValueOnce(httpError(403, { message: 'No tienes permiso para abrir el portón' }))
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    await clickWhenReady('Dejar entrar')

    expect(await screen.findByText('No tienes permiso para abrir el portón')).toBeInTheDocument()
    expect(notificationsState.markAsRead).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeEnabled()
  })

  it('403 sin mensaje: usa el texto por defecto', async () => {
    apiMock.patch.mockRejectedValueOnce(httpError(403, {}))
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    await clickWhenReady('Dejar entrar')

    expect(
      await screen.findByText('Tu cuenta no puede abrir el portón. Puedes aprobar sin abrir o rechazar el ingreso.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeEnabled()
  })

  it('409 al aprobar no muestra nada de la apertura', async () => {
    apiMock.patch.mockRejectedValueOnce(httpError(409, { message: 'Conflict' }))
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    await clickWhenReady('Dejar entrar')

    expect((await screen.findAllByText(PENDING_ALREADY_RESPONDED_MESSAGE)).length).toBeGreaterThan(0)
    expect(screen.queryByText(/Orden enviada al portón/)).not.toBeInTheDocument()
    expect(screen.queryByText(GATE_NOT_RESPONDING_MESSAGE)).not.toBeInTheDocument()
    expect(toastMock.success).not.toHaveBeenCalled()
  })
})

describe('UnknownVehicleApprovalDialog: reloj', () => {
  it('sin aviso en pantalla no hay ningún intervalo corriendo', () => {
    notificationsState.notifications = []
    const spy = vi.spyOn(window, 'setInterval')
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
  })
})

describe('UnknownVehicleApprovalDialog: aprobar sin abrir', () => {
  it('tres acciones: "Dejar entrar" principal con su línea y las dos secundarias debajo; sin "Cancelar"', async () => {
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    const open = await screen.findByRole('button', { name: 'Dejar entrar' })
    const approveOnly = screen.getByRole('button', { name: 'Aprobar sin abrir' })
    const deny = screen.getByRole('button', { name: 'Rechazar' })
    expect(screen.queryByRole('button', { name: 'Cancelar' })).not.toBeInTheDocument()
    expect(screen.getByText('"Aprobar sin abrir" deja el paso como permitido, pero no mueve el portón.')).toBeInTheDocument()
    // Jerarquía: la principal va primero en el orden de lectura y las secundarias comparten fila debajo.
    expect(open.compareDocumentPosition(approveOnly) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(approveOnly.compareDocumentPosition(deny) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(approveOnly.parentElement).toBe(deny.parentElement)
    expect(open.parentElement).not.toBe(approveOnly.parentElement)
  })

  it('"Aprobar sin abrir" envía openGate: false, avisa y cierra sin ningún aviso de portón', async () => {
    apiMock.patch.mockResolvedValueOnce({ data: { decision: 'approved', gate: null } })
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    await clickWhenReady('Aprobar sin abrir')

    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Paso aprobado, sin abrir el portón'))
    expect(apiMock.patch).toHaveBeenCalledWith(`/detections/pending/${ATTEMPT_ID}/respond`, {
      decision: 'approved',
      response: 'Aprobado manualmente por conserje',
      openGate: false,
    })
    expect(notificationsState.markAsRead).toHaveBeenCalledWith(NOTIFICATION_ID)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Aprobar sin abrir' })).not.toBeInTheDocument())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('"Dejar entrar" y "Rechazar" no envían el campo openGate', async () => {
    apiMock.patch.mockResolvedValue({ data: { decision: 'approved', gate: { opened: true, modules: 1 } } })
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    await clickWhenReady('Dejar entrar')

    await waitFor(() => expect(apiMock.patch).toHaveBeenCalled())
    expect(apiMock.patch.mock.calls[0][1]).not.toHaveProperty('openGate')
    apiMock.patch.mockReset()
  })

  it('"Rechazar" no envía openGate', async () => {
    apiMock.patch.mockResolvedValueOnce({ data: { decision: 'denied' } })
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    await clickWhenReady('Rechazar')

    await waitFor(() => expect(apiMock.patch).toHaveBeenCalled())
    expect(Object.keys(apiMock.patch.mock.calls[0][1] as object)).not.toContain('openGate')
  })

  it('mientras responde dice "Aprobando…" y bloquea los otros dos', async () => {
    apiMock.patch.mockReturnValueOnce(new Promise(() => undefined))
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    await clickWhenReady('Aprobar sin abrir')

    expect(await screen.findByRole('button', { name: 'Aprobando…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Dejar entrar' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeDisabled()
  })

  it('409 y vencido al aprobar sin abrir: muestran su mensaje y no hablan del portón', async () => {
    apiMock.patch.mockRejectedValueOnce(httpError(409, { message: 'Conflict' }))
    const first = renderWithProviders(<UnknownVehicleApprovalDialog />)
    await clickWhenReady('Aprobar sin abrir')
    expect((await screen.findAllByText(PENDING_ALREADY_RESPONDED_MESSAGE)).length).toBeGreaterThan(0)
    expect(toastMock.success).not.toHaveBeenCalled()
    first.unmount()

    notificationsState.notifications = [unknownVehicleNotification({}, 'notif-expired')]
    apiMock.patch.mockRejectedValueOnce(httpError(400, { message: 'La detección expiró' }))
    renderWithProviders(<UnknownVehicleApprovalDialog />)
    await clickWhenReady('Aprobar sin abrir')
    expect(await screen.findByText('La detección expiró')).toBeInTheDocument()
    expect(screen.queryByText(GATE_NOT_RESPONDING_MESSAGE)).not.toBeInTheDocument()
  })

  it('403 al dejar entrar: mensaje claro y siguen disponibles "Aprobar sin abrir" y "Rechazar"', async () => {
    apiMock.patch.mockRejectedValueOnce(httpError(403, {}))
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    await clickWhenReady('Dejar entrar')

    expect(
      await screen.findByText('Tu cuenta no puede abrir el portón. Puedes aprobar sin abrir o rechazar el ingreso.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Aprobar sin abrir' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeEnabled()
    expect(notificationsState.markAsRead).not.toHaveBeenCalled()
  })

  it('se puede salir sin decidir con la X', async () => {
    const user = userEvent.setup()
    renderWithProviders(<UnknownVehicleApprovalDialog />)
    await screen.findByRole('button', { name: 'Dejar entrar' })

    await user.click(screen.getByRole('button', { name: 'Cerrar sin responder' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Dejar entrar' })).not.toBeInTheDocument())
    expect(apiMock.patch).not.toHaveBeenCalled()
  })

  it('Escape cierra sin decidir', async () => {
    const user = userEvent.setup()
    renderWithProviders(<UnknownVehicleApprovalDialog />)
    await screen.findByRole('button', { name: 'Dejar entrar' })

    await user.keyboard('{Escape}')

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Dejar entrar' })).not.toBeInTheDocument())
    expect(apiMock.patch).not.toHaveBeenCalled()
  })

  it('con el aviso del portón sin respuesta no hay X: solo "Entendido"', async () => {
    apiMock.patch.mockResolvedValueOnce({ data: { decision: 'approved', gate: { opened: false, modules: 0 } } })
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    await clickWhenReady('Dejar entrar')

    await screen.findByRole('alert')
    expect(screen.queryByRole('button', { name: 'Cerrar sin responder' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Aprobar sin abrir' })).not.toBeInTheDocument()
  })
})

describe('UnknownVehicleApprovalDialog: aviso de la puerta peatonal', () => {
  const serveStatus = (status: string) =>
    apiMock.get.mockImplementation(async (path: string) =>
      path === '/gate-safety/status' ? { data: { status } } : { data: { active: true } },
    )

  it('con una persona en la puerta avisa sobre los botones y "Dejar entrar" abre sin confirmación extra', async () => {
    serveStatus('occupied')
    apiMock.patch.mockResolvedValueOnce({ data: { decision: 'approved', gate: { opened: true, modules: 1 } } })
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Hay una persona en la puerta peatonal')
    expect(alert).toHaveTextContent('El portón se mueve hacia esa puerta. Espera a que se aparte antes de abrir.')
    expect(screen.getByRole('button', { name: 'Aprobar sin abrir' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeEnabled()

    await clickWhenReady('Dejar entrar')

    await waitFor(() => expect(apiMock.patch).toHaveBeenCalledTimes(1))
    expect(screen.queryByText('¿Abrir de todos modos?')).not.toBeInTheDocument()
  })

  it('sin señal avisa; despejada o sin zona no muestra nada', async () => {
    serveStatus('no-signal')
    const { unmount } = renderWithProviders(<UnknownVehicleApprovalDialog />)
    expect(await screen.findByText('Sin señal de la cámara de la puerta peatonal')).toBeInTheDocument()
    unmount()

    for (const status of ['clear', 'not-configured']) {
      serveStatus(status)
      const view = renderWithProviders(<UnknownVehicleApprovalDialog />)
      await screen.findByRole('button', { name: 'Dejar entrar' })
      await waitFor(() => expect(apiMock.get).toHaveBeenCalledWith('/gate-safety/status'))
      expect(screen.queryByText('Hay una persona en la puerta peatonal')).not.toBeInTheDocument()
      expect(screen.queryByText('Sin señal de la cámara de la puerta peatonal')).not.toBeInTheDocument()
      view.unmount()
    }
  })

  it('si la consulta falla no se muestra nada y los botones siguen operativos', async () => {
    apiMock.get.mockImplementation(async (path: string) => {
      if (path === '/gate-safety/status') throw new Error('boom')
      return { data: { active: true } }
    })
    renderWithProviders(<UnknownVehicleApprovalDialog />)

    await screen.findByRole('button', { name: 'Dejar entrar' })
    await waitFor(() => expect(apiMock.get).toHaveBeenCalledWith('/gate-safety/status'))
    expect(screen.queryByText('Hay una persona en la puerta peatonal')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Dejar entrar' })).toBeEnabled())
  })
})
