import { act, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RecentCheck } from '@/api/VisitAPI'
import { ApiError } from '@/helpers/httpErrors'
import { SCAN_RETURN_MS } from '@/hooks/useQrScanner'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { Visit } from '@/types/index'
import { QRScannerView } from './QRScannerView'

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }))

const visitApi = vi.hoisted(() => ({
  lookupVisit: vi.fn<(code: string) => Promise<Visit>>(),
  checkInVisit: vi.fn<(id: string) => Promise<Visit>>(),
  checkOutVisit: vi.fn<(id: string) => Promise<Visit>>(),
  getMyRecentChecks: vi.fn<() => Promise<RecentCheck[]>>(),
}))
vi.mock('@/api/VisitAPI', () => visitApi)

const permissions = vi.hoisted(() => ({ canCheckIn: true, canCheckOut: true }))
vi.mock('@/hooks/useVisitPermissions', () => ({
  useVisitPermissions: () => ({ canCreate: false, canUpdate: false, canDelete: false, ...permissions }),
}))

// Cámara falsa (ver useQrScanner.test): `start` se controla desde el test.
const camera = vi.hoisted(() => {
  const state = {
    onDecoded: undefined as ((text: string) => void) | undefined,
    startMode: 'ok' as 'ok' | 'denied' | 'no-camera' | 'fail',
    startArgs: [] as unknown[],
  }
  return {
    state,
    start: vi.fn(async (cameraArg: unknown, _config: unknown, onSuccess: (text: string) => void) => {
      state.onDecoded = onSuccess
      state.startArgs.push(cameraArg)
      if (state.startMode === 'denied') throw new Error('NotAllowedError: Permission denied')
      if (state.startMode === 'no-camera') throw new Error('Requested device not found')
      if (state.startMode === 'fail') throw new Error('Could not start video source')
    }),
    stop: vi.fn(async (): Promise<void> => undefined),
    clear: vi.fn(),
  }
})
vi.mock('html5-qrcode', () => ({
  Html5Qrcode: class {
    static getCameras = async () => [{ id: 'cam-rear', label: 'Trasera' }]
    start = camera.start
    stop = camera.stop
    clear = camera.clear
    getRunningTrackSettings = () => ({ facingMode: 'environment', deviceId: 'cam-rear' })
    getRunningTrackCameraCapabilities = () => ({
      torchFeature: () => ({ isSupported: () => false, apply: async () => undefined }),
    })
  },
}))

const SECRET = 'ABCD1234EFGH5678'
const HOUR_MS = 3_600_000

function makeVisit(overrides: Partial<Visit> = {}): Visit {
  const now = Date.now()
  return {
    id: '00000000-0000-4000-8000-000000000001',
    type: 'pedestrian',
    status: 'pending',
    visitorName: 'María González',
    usedCount: 0,
    maxUses: 2,
    validFrom: new Date(now - HOUR_MS),
    validUntil: new Date(now + HOUR_MS),
    createdAt: new Date(now - 2 * HOUR_MS),
    updatedAt: new Date(now - 2 * HOUR_MS),
    host: { id: 'host-1', name: 'Camila Rojas' },
    ...overrides,
  }
}

const RECENT: RecentCheck[] = [
  { id: 'c1', visitId: 'v-a', visitorName: 'Ana Silva', kind: 'check-in', at: new Date(2026, 11, 5, 17, 52).toISOString() },
  { id: 'c2', visitId: 'v-b', visitorName: 'Pedro Soto', kind: 'check-out', at: new Date(2026, 11, 5, 17, 31).toISOString() },
]

async function flush(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve()
    }
  })
}

async function decode(text: string): Promise<void> {
  await act(async () => {
    camera.state.onDecoded?.(text)
  })
  await flush()
}

async function openView() {
  const view = renderWithProviders(<QRScannerView />)
  await flush()
  return view
}

function stubMobile() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  camera.state.onDecoded = undefined
  camera.state.startMode = 'ok'
  camera.state.startArgs.length = 0
  permissions.canCheckIn = true
  permissions.canCheckOut = true
  visitApi.getMyRecentChecks.mockResolvedValue(RECENT)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'permissions')
})

describe('QRScannerView: en reposo (PC)', () => {
  it('la cámara parte sola: no hay botón "Iniciar Escaneo" ni instrucciones fijas', async () => {
    await openView()

    expect(camera.start).toHaveBeenCalledTimes(1)
    expect(camera.state.startArgs[0]).toEqual({ facingMode: 'environment' })
    expect(screen.queryByRole('button', { name: /Iniciar Escaneo/i })).not.toBeInTheDocument()
    expect(screen.queryByText(/Instrucciones de uso/i)).not.toBeInTheDocument()
  })

  it('muestra el título, el visor con su marco y el panel "Listo para escanear" con lo último registrado', async () => {
    await openView()

    expect(screen.getByRole('heading', { level: 1, name: 'Escanear' })).toBeInTheDocument()
    expect(screen.getByText('Apunta la cámara al código del pase')).toBeInTheDocument()
    // El video en vivo no es una imagen para el lector de pantalla: se anuncia el estado.
    expect(screen.queryByRole('img', { name: 'Imagen de la cámara' })).not.toBeInTheDocument()
    expect(screen.getByText('Cámara encendida, buscando un código')).toHaveAttribute('role', 'status')
    expect(screen.getByText('Pon el código dentro del marco')).toBeInTheDocument()
    expect(screen.getByText('Cámara trasera')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Listo para escanear' })).toBeInTheDocument()
    expect(screen.getByText('Ana Silva')).toBeInTheDocument()
    expect(screen.getByText('Pedro Soto')).toBeInTheDocument()
  })

  it('ofrece escribir el código desde el visor y desde el panel', async () => {
    await openView()

    expect(screen.getByRole('button', { name: 'Escribir el código' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /¿El código no se lee\?/ })).toBeInTheDocument()
  })

  it('sin cambio de cámara ni linterna cuando el equipo no los ofrece', async () => {
    await openView()

    expect(screen.queryByRole('button', { name: 'Cambiar de cámara' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /linterna/i })).not.toBeInTheDocument()
  })
})

describe('QRScannerView: leer y registrar una entrada', () => {
  it('lee un código, responde "Puede entrar" con el pase y el foco en el veredicto', async () => {
    visitApi.lookupVisit.mockResolvedValue(makeVisit())
    await openView()

    await decode(SECRET)

    expect(visitApi.lookupVisit).toHaveBeenCalledWith(SECRET)
    const panel = screen.getByRole('complementary', { name: 'Resultado de la lectura' })
    const verdict = within(panel).getByRole('status')
    expect(verdict).toHaveTextContent('Puede entrar')
    expect(verdict).toHaveFocus()
    expect(screen.getByRole('heading', { name: 'María González' })).toBeInTheDocument()
    expect(screen.getByText('Visita a Camila Rojas')).toBeInTheDocument()
    expect(screen.getByText('Código leído')).toBeInTheDocument()
    expect(camera.stop).not.toHaveBeenCalled()
  })

  it('el código leído nunca se muestra en pantalla', async () => {
    visitApi.lookupVisit.mockRejectedValue(new ApiError('x', 404))
    await openView()

    await decode(SECRET)

    expect(screen.getByText('No reconocemos este código')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain(SECRET)
  })

  it('"Registrar entrada" es un toque: confirma, refresca lo último y la cámara vuelve sola a los 3 s', async () => {
    const visit = makeVisit()
    visitApi.lookupVisit.mockResolvedValue(visit)
    visitApi.checkInVisit.mockResolvedValue({ ...visit, status: 'active', usedCount: 1 })
    await openView()
    await decode(SECRET)
    expect(visitApi.getMyRecentChecks).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Registrar entrada' }))
    await flush()

    expect(visitApi.checkInVisit).toHaveBeenCalledTimes(1)
    expect(visitApi.checkInVisit).toHaveBeenCalledWith(visit.id)
    expect(screen.getByRole('heading', { name: 'Entrada registrada' })).toBeInTheDocument()
    expect(screen.getByText(/María González · \d{2}:\d{2} · le queda 1 ingreso/)).toBeInTheDocument()
    expect(screen.getByText('La cámara vuelve sola en 3 segundos')).toBeInTheDocument()
    // La lista "Lo último que registraste" se pidió de nuevo.
    expect(visitApi.getMyRecentChecks).toHaveBeenCalledTimes(2)

    await flush(SCAN_RETURN_MS)

    expect(screen.queryByRole('heading', { name: 'Entrada registrada' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Listo para escanear' })).toBeInTheDocument()
  })

  it('"Escanear otro ahora" no espera a los 3 s', async () => {
    const visit = makeVisit()
    visitApi.lookupVisit.mockResolvedValue(visit)
    visitApi.checkInVisit.mockResolvedValue({ ...visit, status: 'active', usedCount: 1 })
    await openView()
    await decode(SECRET)
    fireEvent.click(screen.getByRole('button', { name: 'Registrar entrada' }))
    await flush()

    fireEvent.click(screen.getByRole('button', { name: 'Escanear otro ahora' }))

    expect(screen.getByRole('heading', { name: 'Listo para escanear' })).toBeInTheDocument()
  })

  it('registra la salida de quien está adentro', async () => {
    const visit = makeVisit({ status: 'active', usedCount: 1, entryTime: new Date(Date.now() - HOUR_MS / 2) })
    visitApi.lookupVisit.mockResolvedValue(visit)
    visitApi.checkOutVisit.mockResolvedValue({ ...visit, status: 'ready' })
    await openView()
    await decode(SECRET)
    expect(screen.getByRole('complementary', { name: 'Resultado de la lectura' })).toHaveTextContent('Está adentro')

    fireEvent.click(screen.getByRole('button', { name: 'Registrar salida' }))
    await flush()

    expect(visitApi.checkOutVisit).toHaveBeenCalledWith(visit.id)
    expect(screen.getByRole('heading', { name: 'Salida registrada' })).toBeInTheDocument()
  })

  it('si el servidor rechaza el registro muestra su motivo, sin salir del resultado', async () => {
    const visit = makeVisit()
    visitApi.lookupVisit.mockResolvedValueOnce(visit)
    visitApi.checkInVisit.mockRejectedValue(
      new ApiError('La visita cambió mientras se registraba la entrada; vuelve a intentarlo', 409),
    )
    await openView()
    await decode(SECRET)

    visitApi.lookupVisit.mockResolvedValueOnce({ ...visit, status: 'active', usedCount: 1 })
    fireEvent.click(screen.getByRole('button', { name: 'Registrar entrada' }))
    await flush()

    const alerts = screen.getAllByRole('alert').map((alert) => alert.textContent)
    expect(alerts.some((text) => text?.includes('La visita cambió mientras se registraba la entrada; vuelve a intentarlo'))).toBe(true)
    // El resultado se actualizó: ahora está adentro y se ofrece la salida, pero avisada y sin toque reflejo.
    expect(alerts.some((text) => text?.includes('Esta visita cambió. Revisa antes de registrar.'))).toBe(true)
    expect(screen.getByRole('complementary', { name: 'Resultado de la lectura' })).toHaveTextContent('Está adentro')
    expect(screen.getByRole('button', { name: 'Registrar salida' })).toBeDisabled()
  })

  it('una visita vencida no ofrece registrar nada', async () => {
    visitApi.lookupVisit.mockResolvedValue(
      makeVisit({ status: 'expired', validFrom: new Date(Date.now() - 30 * HOUR_MS), validUntil: new Date(Date.now() - 24 * HOUR_MS) }),
    )
    await openView()

    await decode(SECRET)

    expect(screen.getByRole('complementary', { name: 'Resultado de la lectura' })).toHaveTextContent('No puede entrar')
    expect(screen.queryByRole('button', { name: /Registrar/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Escanear otro código' })).toBeInTheDocument()
  })

  it('"Escanear otro código" vuelve al visor listo', async () => {
    visitApi.lookupVisit.mockResolvedValue(makeVisit())
    await openView()
    await decode(SECRET)

    fireEvent.click(screen.getByRole('button', { name: 'Escanear otro código' }))

    expect(screen.getByRole('heading', { name: 'Listo para escanear' })).toBeInTheDocument()
    expect(screen.queryByText('Puede entrar')).not.toBeInTheDocument()
  })
})

describe('QRScannerView: lecturas que no son un pase', () => {
  it('un QR que no es de Vigilia avisa y la cámara sigue buscando', async () => {
    await openView()

    await decode('https://example.com/promo')

    expect(visitApi.lookupVisit).not.toHaveBeenCalled()
    expect(screen.getByText('Este código no es de Vigilia')).toBeInTheDocument()
    expect(screen.getByText('Pídele a la visita el código de su pase')).toBeInTheDocument()
    expect(screen.getByText('Pon el código dentro del marco')).toBeInTheDocument()
    expect(camera.stop).not.toHaveBeenCalled()
  })

  it('sin conexión ofrece reintentar con el mismo código', async () => {
    visitApi.lookupVisit.mockRejectedValueOnce(new Error('Network Error'))
    await openView()
    await decode(SECRET)
    expect(screen.getByRole('complementary', { name: 'Resultado de la lectura' })).toHaveTextContent('No pudimos verificar el código')

    visitApi.lookupVisit.mockResolvedValueOnce(makeVisit())
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    await flush()

    expect(visitApi.lookupVisit).toHaveBeenCalledTimes(2)
    expect(visitApi.lookupVisit).toHaveBeenLastCalledWith(SECRET)
    expect(screen.getByRole('complementary', { name: 'Resultado de la lectura' })).toHaveTextContent('Puede entrar')
  })

  it('un 403 dice que la cuenta no puede validar pases', async () => {
    visitApi.lookupVisit.mockRejectedValue(new ApiError('Forbidden', 403))
    await openView()

    await decode(SECRET)

    expect(screen.getByRole('complementary', { name: 'Resultado de la lectura' })).toHaveTextContent('Tu cuenta no puede validar pases')
  })
})

describe('QRScannerView: el código escrito', () => {
  it('desde el visor: se verifica solo al completar los 8 y muestra el mismo resultado', async () => {
    visitApi.lookupVisit.mockResolvedValue(makeVisit())
    await openView()

    fireEvent.click(screen.getByRole('button', { name: 'Escribir el código' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Código del pase' }), { target: { value: 'k7mq-2rx9' } })
    await flush()

    expect(visitApi.lookupVisit).toHaveBeenCalledWith('K7MQ2RX9')
    expect(screen.getByRole('complementary', { name: 'Resultado de la lectura' })).toHaveTextContent('Puede entrar')
    expect(screen.queryByRole('textbox', { name: 'Código del pase' })).not.toBeInTheDocument()
  })

  it('un código que no existe se corrige en el campo, con el error bajo él', async () => {
    visitApi.lookupVisit.mockRejectedValue(new ApiError('x', 404))
    await openView()
    fireEvent.click(screen.getByRole('button', { name: /¿El código no se lee\?/ }))

    // El 0 no es parte del alfabeto: se descarta y quedan 7 caracteres, que no se envían.
    fireEvent.change(screen.getByRole('textbox', { name: 'Código del pase' }), { target: { value: 'K7MQ2RX0' } })
    await flush()
    expect(visitApi.lookupVisit).not.toHaveBeenCalled()

    fireEvent.change(screen.getByRole('textbox', { name: 'Código del pase' }), { target: { value: 'K7MQ2RX8' } })
    await flush()

    expect(screen.getByRole('alert')).toHaveTextContent('No hay ningún pase con este código. Revisa las letras.')
    expect(screen.getByRole('textbox', { name: 'Código del pase' })).toBeInTheDocument()

    fireEvent.change(screen.getByRole('textbox', { name: 'Código del pase' }), { target: { value: 'K7MQ2RX' } })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('"Cerrar" vuelve al panel de espera', async () => {
    await openView()
    fireEvent.click(screen.getByRole('button', { name: /¿El código no se lee\?/ }))
    expect(screen.getByRole('heading', { name: 'Escribir el código' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))

    expect(screen.getByRole('heading', { name: 'Listo para escanear' })).toBeInTheDocument()
  })

  it('desde un código desconocido se abre con "Escribir el código"', async () => {
    visitApi.lookupVisit.mockRejectedValue(new ApiError('x', 404))
    await openView()
    await decode(SECRET)

    const panel = screen.getByRole('complementary', { name: 'Resultado de la lectura' })
    fireEvent.click(within(panel).getByRole('button', { name: 'Escribir el código' }))

    expect(screen.getByRole('textbox', { name: 'Código del pase' })).toBeInTheDocument()
  })
})

describe('QRScannerView: la cámara', () => {
  it.each([
    ['denied', 'La cámara está bloqueada', 'Actívala en el candado de la barra de direcciones.'],
    ['no-camera', 'Este equipo no tiene cámara', 'Puedes escribir el código del pase.'],
    ['fail', 'No pudimos encender la cámara', 'Puede que otra aplicación la esté usando.'],
  ] as const)('%s: explica qué pasó y deja escribir el código', async (startMode, title, description) => {
    camera.state.startMode = startMode
    await openView()

    expect(screen.getByRole('alert')).toHaveTextContent(title)
    expect(screen.getByText(description)).toBeInTheDocument()
    expect(within(screen.getByRole('alert')).getByRole('button', { name: 'Escribir el código' })).toBeInTheDocument()
  })

  it('una falla se puede reintentar', async () => {
    camera.state.startMode = 'fail'
    await openView()
    camera.state.startMode = 'ok'

    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    await flush()

    expect(camera.start).toHaveBeenCalledTimes(2)
    expect(screen.getByText('Pon el código dentro del marco')).toBeInTheDocument()
  })

  it('sin cámara no ofrece reintentar', async () => {
    camera.state.startMode = 'no-camera'
    await openView()

    expect(within(screen.getByRole('alert')).queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument()
  })

  it('la primera vez explica el permiso antes de que el navegador pregunte', async () => {
    // Se define sobre el navigator real: un objeto derivado rompe a quien lea `userAgent` (react-aria, de Headless UI).
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: { query: vi.fn().mockResolvedValue({ state: 'prompt' }) },
    })
    await openView()

    expect(screen.getByText('Permite usar la cámara')).toBeInTheDocument()
    expect(screen.getByText('El navegador te lo va a preguntar.')).toBeInTheDocument()
    expect(camera.start).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Activar cámara' }))
    await flush()

    expect(camera.start).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Pon el código dentro del marco')).toBeInTheDocument()
  })
})

describe('QRScannerView: celular', () => {
  beforeEach(() => {
    stubMobile()
  })

  it('el visor lleva el título dentro y no hay panel lateral', async () => {
    await openView()

    expect(screen.getByRole('heading', { level: 1, name: 'Escanear' })).toBeInTheDocument()
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    expect(screen.queryByText('Apunta la cámara al código del pase')).not.toBeInTheDocument()
  })

  it('el resultado aparece en una hoja inferior con la acción', async () => {
    visitApi.lookupVisit.mockResolvedValue(makeVisit())
    await openView()

    await decode(SECRET)

    const sheet = screen.getByRole('region', { name: 'Resultado de la lectura' })
    expect(within(sheet).getByRole('status')).toHaveTextContent('Puede entrar')
    expect(within(sheet).getByRole('button', { name: 'Registrar entrada' })).toBeInTheDocument()
  })

  it('tras registrar, la hoja confirma y la cámara vuelve sola', async () => {
    const visit = makeVisit()
    visitApi.lookupVisit.mockResolvedValue(visit)
    visitApi.checkInVisit.mockResolvedValue({ ...visit, status: 'active', usedCount: 1 })
    await openView()
    await decode(SECRET)

    fireEvent.click(screen.getByRole('button', { name: 'Registrar entrada' }))
    await flush()
    expect(screen.getByRole('heading', { name: 'Entrada registrada' })).toBeInTheDocument()

    await flush(SCAN_RETURN_MS)

    expect(screen.queryByRole('region', { name: 'Resultado de la lectura' })).not.toBeInTheDocument()
    expect(screen.getByText('Pon el código dentro del marco')).toBeInTheDocument()
  })

  it('los últimos registros se abren desde un botón y se cierran', async () => {
    await openView()
    expect(screen.queryByText('Ana Silva')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Últimos registros' }))
    await flush()

    // Es una hoja modal, la misma que "Abrir acceso": un diálogo, no un panel en línea.
    const sheet = screen.getByRole('dialog', { name: 'Últimos registros' })
    expect(within(sheet).getByText('Ana Silva')).toBeInTheDocument()

    fireEvent.click(within(sheet).getByRole('button', { name: 'Cerrar' }))
    await flush(400)
    expect(screen.queryByRole('dialog', { name: 'Últimos registros' })).not.toBeInTheDocument()
  })

  it('el código escrito se abre en la hoja', async () => {
    await openView()

    fireEvent.click(screen.getByRole('button', { name: 'Escribir el código' }))

    const sheet = screen.getByRole('dialog', { name: 'Escribir el código' })
    expect(within(sheet).getByRole('textbox', { name: 'Código del pase' })).toBeInTheDocument()
  })

  it('una lectura nueva cierra la hoja de últimos registros', async () => {
    visitApi.lookupVisit.mockResolvedValue(makeVisit())
    await openView()
    fireEvent.click(screen.getByRole('button', { name: 'Últimos registros' }))

    await decode(SECRET)

    await flush(400)
    expect(screen.queryByRole('dialog', { name: 'Últimos registros' })).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Resultado de la lectura' })).toBeInTheDocument()
  })
})
