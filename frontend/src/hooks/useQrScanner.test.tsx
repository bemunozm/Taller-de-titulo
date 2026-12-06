import { QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { createTestQueryClient } from '@/test/renderWithProviders'
import type { Visit } from '@/types/index'
import {
  SCAN_ACTION_LOCK_MS,
  SCAN_NOTICE_MS,
  SCAN_REREAD_AFTER_REGISTER_MS,
  SCAN_REREAD_COOLDOWN_MS,
  SCAN_RETURN_MS,
  useQrScanner,
} from './useQrScanner'

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }))

const visitApi = vi.hoisted(() => ({
  lookupVisit: vi.fn<(code: string) => Promise<Visit>>(),
  checkInVisit: vi.fn<(id: string) => Promise<Visit>>(),
  checkOutVisit: vi.fn<(id: string) => Promise<Visit>>(),
}))
vi.mock('@/api/VisitAPI', () => visitApi)

// Cámara falsa: cada `new Html5Qrcode` queda registrado; `start` se controla desde el test.
const camera = vi.hoisted(() => {
  const state = {
    ids: [] as string[],
    onDecoded: undefined as ((text: string) => void) | undefined,
    startMode: 'ok' as 'ok' | 'denied' | 'no-camera' | 'fail' | 'hang',
    resolveStart: (): void => undefined,
    startArgs: [] as unknown[],
    facing: 'environment' as string,
    currentId: 'cam-rear',
    cameras: [
      { id: 'cam-rear', label: 'Trasera' },
      { id: 'cam-front', label: 'Frontal' },
    ],
    torchSupported: true,
  }
  return {
    state,
    start: vi.fn(async (cameraArg: unknown, _config: unknown, onSuccess: (text: string) => void) => {
      state.onDecoded = onSuccess
      state.startArgs.push(cameraArg)
      state.currentId = typeof cameraArg === 'string' ? cameraArg : 'cam-rear'
      if (state.startMode === 'denied') throw new Error('NotAllowedError: Permission denied')
      if (state.startMode === 'no-camera') throw new Error('Requested device not found')
      if (state.startMode === 'fail') throw new Error('Could not start video source')
      if (state.startMode === 'hang') {
        await new Promise<void>((resolve) => {
          state.resolveStart = resolve
        })
      }
    }),
    stop: vi.fn(async (): Promise<void> => undefined),
    clear: vi.fn(),
    applyTorch: vi.fn<(value: boolean) => Promise<void>>(async () => undefined),
    getCameras: vi.fn(async (): Promise<never> => {
      throw new Error('Html5Qrcode.getCameras abre otro getUserMedia')
    }),
    enumerateDevices: vi.fn(async () => [] as Array<{ kind: string; deviceId: string }>),
  }
})
vi.mock('html5-qrcode', () => ({
  Html5Qrcode: class {
    // Abre un segundo `getUserMedia` (la cámara frontal) y congela la trasera en Android: no debe llamarse nunca.
    static getCameras = camera.getCameras
    constructor(elementId: string) {
      camera.state.ids.push(elementId)
    }
    start = camera.start
    stop = camera.stop
    clear = camera.clear
    getRunningTrackSettings = () => ({ facingMode: camera.state.facing, deviceId: camera.state.currentId })
    getRunningTrackCameraCapabilities = () => ({
      torchFeature: () => ({ isSupported: () => camera.state.torchSupported, apply: camera.applyTorch }),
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
    ...overrides,
  }
}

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

function setup() {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const queryClient = createTestQueryClient()
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  }
  // La ref es estable, como la de una vista real: una nueva en cada render reiniciaría la cámara sin parar.
  const containerRef = { current: container }
  const view = renderHook(() => useQrScanner({ containerRef }), { wrapper: Wrapper })
  return { ...view, container, invalidate }
}

async function openScanner() {
  const scanner = setup()
  await flush()
  return scanner
}

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  camera.state.ids.length = 0
  camera.state.startArgs.length = 0
  camera.state.onDecoded = undefined
  camera.state.startMode = 'ok'
  camera.state.facing = 'environment'
  camera.state.currentId = 'cam-rear'
  camera.state.torchSupported = true
  camera.state.cameras = [
    { id: 'cam-rear', label: 'Trasera' },
    { id: 'cam-front', label: 'Frontal' },
  ]
  setVisibility('visible')
  camera.enumerateDevices.mockImplementation(async () => [
    ...camera.state.cameras.map((entry) => ({ kind: 'videoinput', deviceId: entry.id })),
    { kind: 'audioinput', deviceId: 'mic-1' },
  ])
  Object.defineProperty(navigator, 'mediaDevices', { value: { enumerateDevices: camera.enumerateDevices }, configurable: true })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('useQrScanner: arranque y permiso', () => {
  it('la cámara parte sola (trasera) y pasa a "buscando"', async () => {
    const { result } = await openScanner()

    expect(camera.start).toHaveBeenCalledTimes(1)
    expect(camera.state.startArgs[0]).toEqual({ facingMode: 'environment' })
    expect(result.current.stage).toBe('searching')
    expect(result.current.camera.facing).toBe('rear')
  })

  it('mientras la cámara arranca el estado es "encendiendo"', async () => {
    camera.state.startMode = 'hang'
    const { result } = await openScanner()

    expect(result.current.stage).toBe('starting')

    await act(async () => {
      camera.state.resolveStart()
    })
    await flush()
    expect(result.current.stage).toBe('searching')
  })

  it('si el navegador todavía va a preguntar, primero explica el permiso y no enciende la cámara', async () => {
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { permissions: { query: vi.fn().mockResolvedValue({ state: 'prompt' }) } }))
    const { result } = await openScanner()

    expect(result.current.stage).toBe('permission')
    expect(camera.start).not.toHaveBeenCalled()

    await act(async () => {
      result.current.activateCamera()
    })
    await flush()
    expect(camera.start).toHaveBeenCalledTimes(1)
    expect(result.current.stage).toBe('searching')
  })

  it('el permiso pasa de "prompt" a "granted" con la cámara encendida: sigue encendida y leyendo', async () => {
    const permission = Object.assign(new EventTarget(), { state: 'prompt' as PermissionState })
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { permissions: { query: vi.fn().mockResolvedValue(permission) } }))
    const { result } = await openScanner()
    expect(result.current.stage).toBe('permission')

    await act(async () => {
      result.current.activateCamera()
    })
    await flush()
    expect(result.current.stage).toBe('searching')

    permission.state = 'granted'
    await act(async () => {
      permission.dispatchEvent(new Event('change'))
    })
    await flush()

    expect(camera.start).toHaveBeenCalledTimes(1)
    expect(camera.stop).not.toHaveBeenCalled()
    expect(result.current.stage).toBe('searching')
    expect(result.current.camera.status).toBe('running')

    visitApi.lookupVisit.mockResolvedValue(makeVisit())
    await decode(SECRET)
    expect(visitApi.lookupVisit).toHaveBeenCalledWith(SECRET)
  })

  it('con el permiso ya concedido parte sola', async () => {
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { permissions: { query: vi.fn().mockResolvedValue({ state: 'granted' }) } }))
    const { result } = await openScanner()

    expect(camera.start).toHaveBeenCalledTimes(1)
    expect(result.current.stage).toBe('searching')
  })

  it('cada arranque usa su propio contenedor con id único', async () => {
    const first = await openScanner()
    first.unmount()
    await openScanner()

    expect(new Set(camera.state.ids).size).toBe(2)
  })
})

describe('useQrScanner: errores de cámara', () => {
  it.each([
    ['denied', 'denied'],
    ['no-camera', 'no-camera'],
    ['fail', 'failed'],
  ] as const)('arranque "%s": error de cámara "%s"', async (startMode, kind) => {
    camera.state.startMode = startMode
    const { result } = await openScanner()

    expect(result.current.stage).toBe('camera-error')
    expect(result.current.camera.errorKind).toBe(kind)
  })

  it('"Reintentar" vuelve a encender la cámara', async () => {
    camera.state.startMode = 'fail'
    const { result } = await openScanner()
    expect(result.current.stage).toBe('camera-error')

    camera.state.startMode = 'ok'
    await act(async () => {
      result.current.camera.retry()
    })
    await flush()

    expect(camera.start).toHaveBeenCalledTimes(2)
    expect(result.current.stage).toBe('searching')
  })

  it('con la cámara fallando se puede seguir escribiendo el código', async () => {
    camera.state.startMode = 'denied'
    visitApi.lookupVisit.mockResolvedValue(makeVisit())
    const { result } = await openScanner()

    act(() => result.current.openManual())
    await act(async () => {
      result.current.submitManual('K7MQ-2RX9')
    })
    await flush()

    expect(visitApi.lookupVisit).toHaveBeenCalledWith('K7MQ2RX9')
    expect(result.current.stage).toBe('result')
  })
})

describe('useQrScanner: cámara, linterna y pestaña', () => {
  it('ofrece cambiar de cámara solo si el equipo tiene más de una', async () => {
    const withTwo = await openScanner()
    expect(withTwo.result.current.camera.canSwitch).toBe(true)
    withTwo.unmount()

    camera.state.cameras = [{ id: 'cam-rear', label: 'Trasera' }]
    const withOne = await openScanner()
    expect(withOne.result.current.camera.canSwitch).toBe(false)
  })

  it('cambiar de cámara reinicia con el id de la otra y libera la anterior', async () => {
    const { result } = await openScanner()

    await act(async () => {
      result.current.camera.switchCamera()
    })
    await flush()

    expect(camera.start).toHaveBeenCalledTimes(2)
    expect(camera.state.startArgs[1]).toBe('cam-front')
    expect(camera.stop).toHaveBeenCalledTimes(1)
  })

  it('la linterna solo se ofrece si el equipo la tiene', async () => {
    camera.state.torchSupported = false
    const { result } = await openScanner()

    expect(result.current.camera.torchSupported).toBe(false)
  })

  it('enciende la linterna con la capacidad de la cámara', async () => {
    const { result } = await openScanner()
    expect(result.current.camera.torchSupported).toBe(true)

    await act(async () => {
      await result.current.camera.toggleTorch()
    })

    expect(camera.applyTorch).toHaveBeenCalledWith(true)
    expect(result.current.camera.torchOn).toBe(true)
  })

  it('no abre una segunda cámara para listarlas: la trasera en marcha no se toca', async () => {
    const { result } = await openScanner()

    expect(camera.getCameras).not.toHaveBeenCalled()
    expect(camera.enumerateDevices).toHaveBeenCalledTimes(1)
    expect(camera.stop).not.toHaveBeenCalled()
    expect(result.current.camera.status).toBe('running')
    expect(result.current.camera.canSwitch).toBe(true)
  })

  it('sin permiso de etiquetas (ids vacíos) no ofrece cambiar de cámara', async () => {
    camera.enumerateDevices.mockResolvedValue([{ kind: 'videoinput', deviceId: '' }])
    const { result } = await openScanner()

    expect(result.current.camera.canSwitch).toBe(false)
    expect(result.current.camera.status).toBe('running')
  })

  it('si el equipo declara la linterna recién con el video corriendo, el botón aparece', async () => {
    camera.state.torchSupported = false
    camera.enumerateDevices.mockImplementation(async () => {
      camera.state.torchSupported = true
      return [{ kind: 'videoinput', deviceId: 'cam-rear' }]
    })
    const { result } = await openScanner()

    expect(result.current.camera.torchSupported).toBe(true)
  })

  it('alterna la linterna encendida y apagada', async () => {
    const { result } = await openScanner()

    await act(async () => {
      await result.current.camera.toggleTorch()
    })
    await act(async () => {
      await result.current.camera.toggleTorch()
    })

    expect(camera.applyTorch.mock.calls.map(([value]) => value)).toEqual([true, false])
    expect(result.current.camera.torchOn).toBe(false)
  })

  it('al cambiar de cámara la linterna se apaga y se vuelve a consultar', async () => {
    const { result } = await openScanner()
    await act(async () => {
      await result.current.camera.toggleTorch()
    })
    expect(result.current.camera.torchOn).toBe(true)

    camera.state.torchSupported = false
    await act(async () => {
      result.current.camera.switchCamera()
    })
    await flush()

    expect(result.current.camera.torchOn).toBe(false)
    expect(result.current.camera.torchSupported).toBe(false)
  })

  it('si el equipo rechaza la linterna, queda como estaba', async () => {
    camera.applyTorch.mockRejectedValueOnce(new Error('OverconstrainedError'))
    const { result } = await openScanner()

    await act(async () => {
      await result.current.camera.toggleTorch()
    })

    expect(result.current.camera.torchOn).toBe(false)
  })

  it('si la pestaña queda oculta libera la cámara, y al volver la enciende', async () => {
    const { result } = await openScanner()
    expect(camera.start).toHaveBeenCalledTimes(1)

    await act(async () => setVisibility('hidden'))
    await flush()
    expect(camera.stop).toHaveBeenCalledTimes(1)
    expect(result.current.camera.status).toBe('off')

    await act(async () => setVisibility('visible'))
    await flush()
    expect(camera.start).toHaveBeenCalledTimes(2)
    expect(result.current.stage).toBe('searching')
  })

  it('al desmontar libera la cámara y retira su contenedor', async () => {
    const { unmount, container } = await openScanner()
    expect(container.querySelector('[id^="qr-scanner-reader-"]')).not.toBeNull()

    unmount()
    await flush()

    expect(camera.stop).toHaveBeenCalledTimes(1)
    expect(camera.clear).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[id^="qr-scanner-reader-"]')).toBeNull()
  })

  it('al desmontar con la cámara arrancando la detiene apenas arranca', async () => {
    camera.state.startMode = 'hang'
    const { unmount } = await openScanner()

    unmount()
    await flush()
    expect(camera.stop).not.toHaveBeenCalled()

    await act(async () => {
      camera.state.resolveStart()
    })
    await flush()
    expect(camera.stop).toHaveBeenCalledTimes(1)
  })
})

describe('useQrScanner: una lectura', () => {
  it('busca el código leído (sin espacios), muestra el veredicto y deja la cámara encendida', async () => {
    visitApi.lookupVisit.mockResolvedValue(makeVisit())
    const { result } = await openScanner()

    await decode(`  ${SECRET}  `)

    expect(visitApi.lookupVisit).toHaveBeenCalledTimes(1)
    expect(visitApi.lookupVisit).toHaveBeenCalledWith(SECRET)
    expect(result.current.stage).toBe('result')
    expect(result.current.verdict).toMatchObject({ id: 'can-enter', action: 'check-in' })
    expect(camera.stop).not.toHaveBeenCalled()
  })

  it('mientras verifica el estado es "verificando"', async () => {
    visitApi.lookupVisit.mockImplementation(() => new Promise<Visit>(() => undefined))
    const { result } = await openScanner()

    await decode(SECRET)

    expect(result.current.stage).toBe('verifying')
    expect(result.current.isVerifying).toBe(true)
  })

  it('ignora las lecturas repetidas mientras verifica y mientras hay un resultado abierto', async () => {
    let resolveLookup: (visit: Visit) => void = () => undefined
    visitApi.lookupVisit.mockImplementation(
      () =>
        new Promise<Visit>((resolve) => {
          resolveLookup = resolve
        }),
    )
    const { result } = await openScanner()

    await decode(SECRET)
    await decode(SECRET)
    await decode('ZZZZ9999YYYY0000')
    expect(visitApi.lookupVisit).toHaveBeenCalledTimes(1)

    resolveLookup(makeVisit())
    await flush()
    await decode(SECRET)
    await decode('ZZZZ9999YYYY0000')

    expect(visitApi.lookupVisit).toHaveBeenCalledTimes(1)
    expect(result.current.stage).toBe('result')
  })

  it('dos lecturas en el mismo instante (antes de re-renderizar) buscan una sola vez', async () => {
    visitApi.lookupVisit.mockImplementation(() => new Promise<Visit>(() => undefined))
    await openScanner()

    await act(async () => {
      camera.state.onDecoded?.(SECRET)
      camera.state.onDecoded?.(SECRET)
    })

    expect(visitApi.lookupVisit).toHaveBeenCalledTimes(1)
  })

  it('el código leído no aparece en nada de lo que expone el hook', async () => {
    visitApi.lookupVisit.mockResolvedValue(makeVisit({ qrCode: null }))
    const { result } = await openScanner()

    await decode(SECRET)

    // Se serializa todo lo que expone el hook (menos las funciones): el código no puede estar en ninguna parte.
    const serialized = JSON.stringify(result.current, (_key, value: unknown) => (typeof value === 'function' ? undefined : value))
    expect(serialized).not.toContain(SECRET)
  })

  it('"Escanear otro código" cierra el resultado y la cámara vuelve a buscar', async () => {
    visitApi.lookupVisit.mockResolvedValue(makeVisit())
    const { result } = await openScanner()
    await decode(SECRET)

    act(() => result.current.dismiss())

    expect(result.current.stage).toBe('searching')
    expect(result.current.outcome).toBeNull()
  })

  it('el mismo código que sigue frente a la cámara no se relee en el enfriamiento, pero otro sí', async () => {
    visitApi.lookupVisit.mockResolvedValue(makeVisit())
    const { result } = await openScanner()
    await decode(SECRET)
    act(() => result.current.dismiss())

    await decode(SECRET)
    expect(visitApi.lookupVisit).toHaveBeenCalledTimes(1)

    await decode('QQQQ9999RRRR0000')
    expect(visitApi.lookupVisit).toHaveBeenCalledTimes(2)
  })

  it('pasado el enfriamiento el mismo código se puede volver a leer', async () => {
    visitApi.lookupVisit.mockResolvedValue(makeVisit())
    const { result } = await openScanner()
    await decode(SECRET)
    act(() => result.current.dismiss())

    await flush(SCAN_REREAD_COOLDOWN_MS)
    await decode(SECRET)

    expect(visitApi.lookupVisit).toHaveBeenCalledTimes(2)
  })
})

describe('useQrScanner: un QR que no es de Vigilia', () => {
  it('avisa, no busca nada y no detiene la cámara', async () => {
    const { result } = await openScanner()

    await decode('https://example.com/promo')

    expect(visitApi.lookupVisit).not.toHaveBeenCalled()
    expect(result.current.stage).toBe('searching')
    expect(result.current.noticeVerdict).toMatchObject({ id: 'not-vigilia' })
    expect(camera.stop).not.toHaveBeenCalled()
  })

  it('el aviso se va solo cuando el QR deja de estar a la vista', async () => {
    const { result } = await openScanner()
    await decode('https://example.com/promo')

    await flush(SCAN_NOTICE_MS - 1)
    expect(result.current.noticeVerdict).not.toBeNull()

    await flush(1)
    expect(result.current.noticeVerdict).toBeNull()
  })

  it('después de un QR ajeno un código de Vigilia se lee normal', async () => {
    visitApi.lookupVisit.mockResolvedValue(makeVisit())
    const { result } = await openScanner()
    await decode('https://example.com/promo')

    await decode(SECRET)

    expect(result.current.stage).toBe('result')
    expect(result.current.noticeVerdict).toBeNull()
  })
})

describe('useQrScanner: errores de la búsqueda', () => {
  it.each([
    [404, 'unknown-code'],
    [403, 'forbidden'],
    [400, 'not-vigilia'],
    [500, 'cannot-verify'],
  ])('un %i da el veredicto "%s"', async (status, id) => {
    visitApi.lookupVisit.mockRejectedValue(new ApiError('x', status))
    const { result } = await openScanner()

    await decode(SECRET)

    expect(result.current.stage).toBe('result')
    expect(result.current.verdict?.id).toBe(id)
  })

  it('una red caída (sin estado) da "No pudimos verificar" y "Reintentar" usa el mismo código', async () => {
    visitApi.lookupVisit.mockRejectedValueOnce(new Error('Network Error'))
    const { result } = await openScanner()
    await decode(SECRET)
    expect(result.current.verdict?.id).toBe('cannot-verify')

    visitApi.lookupVisit.mockResolvedValueOnce(makeVisit())
    await act(async () => {
      result.current.retry()
    })
    await flush()

    expect(visitApi.lookupVisit).toHaveBeenCalledTimes(2)
    expect(visitApi.lookupVisit).toHaveBeenLastCalledWith(SECRET)
    expect(result.current.verdict?.id).toBe('can-enter')
  })

  it('un código escrito que no existe se corrige en el campo, sin pasar a un resultado', async () => {
    visitApi.lookupVisit.mockRejectedValue(new ApiError('x', 404))
    const { result } = await openScanner()

    act(() => result.current.openManual())
    await act(async () => {
      result.current.submitManual('K7MQ2RX9')
    })
    await flush()

    expect(result.current.stage).toBe('searching')
    expect(result.current.manualOpen).toBe(true)
    expect(result.current.manualError).toBe('No hay ningún pase con este código. Revisa las letras.')

    act(() => result.current.editManual())
    expect(result.current.manualError).toBeNull()
  })

  it('un código escrito incompleto o con símbolos de más no se envía', async () => {
    const { result } = await openScanner()

    act(() => result.current.openManual())
    await act(async () => {
      result.current.submitManual('K7MQ')
    })

    expect(visitApi.lookupVisit).not.toHaveBeenCalled()
  })

  it('mientras el código escrito está abierto, las lecturas de la cámara se ignoran', async () => {
    const { result } = await openScanner()

    act(() => result.current.openManual())
    await decode(SECRET)

    expect(visitApi.lookupVisit).not.toHaveBeenCalled()
  })

  it('un código escrito encontrado cierra el campo y muestra el resultado', async () => {
    visitApi.lookupVisit.mockResolvedValue(makeVisit())
    const { result } = await openScanner()

    act(() => result.current.openManual())
    await act(async () => {
      result.current.submitManual('k7mq-2rx9')
    })
    await flush()

    expect(visitApi.lookupVisit).toHaveBeenCalledWith('K7MQ2RX9')
    expect(result.current.manualOpen).toBe(false)
    expect(result.current.stage).toBe('result')
  })
})

describe('useQrScanner: registrar entrada y salida', () => {
  it('registra la entrada, avisa cuánto le queda, invalida las listas y vuelve sola a los 3 s', async () => {
    const visit = makeVisit()
    visitApi.lookupVisit.mockResolvedValue(visit)
    visitApi.checkInVisit.mockResolvedValue({ ...visit, status: 'active', usedCount: 1 })
    const { result, invalidate } = await openScanner()
    await decode(SECRET)

    await act(async () => {
      await result.current.registerCheck('check-in')
    })
    await flush()

    expect(visitApi.checkInVisit).toHaveBeenCalledWith(visit.id)
    expect(result.current.stage).toBe('registered')
    expect(result.current.registered).toMatchObject({ kind: 'check-in', visitorName: 'María González', remainingUses: 1 })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['visits'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['my-recent-checks'] })

    await flush(SCAN_RETURN_MS - 1)
    expect(result.current.stage).toBe('registered')
    await flush(1)
    expect(result.current.stage).toBe('searching')
    expect(result.current.registered).toBeNull()
  })

  it('"Escanear otro ahora" no espera a los 3 s', async () => {
    const visit = makeVisit()
    visitApi.lookupVisit.mockResolvedValue(visit)
    visitApi.checkInVisit.mockResolvedValue({ ...visit, status: 'active', usedCount: 1 })
    const { result } = await openScanner()
    await decode(SECRET)
    await act(async () => {
      await result.current.registerCheck('check-in')
    })

    act(() => result.current.dismiss())

    expect(result.current.stage).toBe('searching')
  })

  it('registra la salida', async () => {
    const visit = makeVisit({ status: 'active', usedCount: 1 })
    visitApi.lookupVisit.mockResolvedValue(visit)
    visitApi.checkOutVisit.mockResolvedValue({ ...visit, status: 'ready' })
    const { result } = await openScanner()
    await decode(SECRET)
    expect(result.current.verdict?.action).toBe('check-out')

    await act(async () => {
      await result.current.registerCheck('check-out')
    })

    expect(visitApi.checkOutVisit).toHaveBeenCalledWith(visit.id)
    expect(result.current.registered).toMatchObject({ kind: 'check-out', remainingUses: null })
  })

  it('no permite registrar dos veces mientras se envía', async () => {
    const visit = makeVisit()
    visitApi.lookupVisit.mockResolvedValue(visit)
    visitApi.checkInVisit.mockImplementation(() => new Promise<Visit>(() => undefined))
    const { result } = await openScanner()
    await decode(SECRET)

    await act(async () => {
      void result.current.registerCheck('check-in')
    })
    expect(result.current.register).toEqual({ status: 'saving' })
    await act(async () => {
      void result.current.registerCheck('check-in')
    })

    expect(visitApi.checkInVisit).toHaveBeenCalledTimes(1)
  })

  it('si el servidor rechaza el registro muestra su motivo y actualiza el resultado', async () => {
    const visit = makeVisit()
    visitApi.lookupVisit.mockResolvedValueOnce(visit)
    visitApi.checkInVisit.mockRejectedValue(new ApiError('La visita cambió mientras se registraba la entrada; vuelve a intentarlo', 409))
    const { result } = await openScanner()
    await decode(SECRET)

    visitApi.lookupVisit.mockResolvedValueOnce({ ...visit, status: 'active', usedCount: 1, entryTime: new Date() })
    await act(async () => {
      await result.current.registerCheck('check-in')
    })
    await flush()

    expect(result.current.stage).toBe('result')
    expect(result.current.register).toEqual({
      status: 'error',
      message: 'La visita cambió mientras se registraba la entrada; vuelve a intentarlo',
    })
    // El resultado se actualizó con lo que hay ahora: ya está adentro.
    expect(result.current.verdict?.id).toBe('inside')
    expect(visitApi.lookupVisit).toHaveBeenLastCalledWith(SECRET)
  })
})

describe('useQrScanner: respuestas viejas y acciones que cambian', () => {
  const OTHER = 'QQQQ9999RRRR0000'
  const OTHER_ID = '00000000-0000-4000-8000-000000000002'

  it('el refresco tras un fallo de registro no pisa una lectura nueva que llegó antes', async () => {
    const visit = makeVisit()
    visitApi.lookupVisit.mockResolvedValueOnce(visit)
    visitApi.checkInVisit.mockRejectedValue(new ApiError('La visita cambió', 409))
    const { result } = await openScanner()
    await decode(SECRET)

    let resolveRefresh: (value: Visit) => void = () => undefined
    visitApi.lookupVisit.mockImplementationOnce(
      () =>
        new Promise<Visit>((resolve) => {
          resolveRefresh = resolve
        }),
    )
    await act(async () => {
      await result.current.registerCheck('check-in')
    })
    // Mientras el refresco viaja, se cierra el resultado y se lee otro pase.
    act(() => result.current.dismiss())
    visitApi.lookupVisit.mockResolvedValueOnce(makeVisit({ id: OTHER_ID, visitorName: 'Otra Persona' }))
    await decode(OTHER)
    expect(result.current.outcome).toMatchObject({ kind: 'visit', visit: { id: OTHER_ID } })

    await act(async () => {
      resolveRefresh({ ...visit, status: 'active', usedCount: 1 })
    })
    await flush()

    expect(result.current.outcome).toMatchObject({ kind: 'visit', visit: { id: OTHER_ID } })
    expect(result.current.verdict?.id).toBe('can-enter')
  })

  it('si tras el fallo la acción pasa de entrada a salida, avisa y bloquea el botón un instante', async () => {
    const visit = makeVisit()
    visitApi.lookupVisit.mockResolvedValueOnce(visit)
    visitApi.checkInVisit.mockRejectedValue(new ApiError('La visita cambió', 409))
    const { result } = await openScanner()
    await decode(SECRET)

    visitApi.lookupVisit.mockResolvedValueOnce({ ...visit, status: 'active', usedCount: 1, entryTime: new Date() })
    await act(async () => {
      await result.current.registerCheck('check-in')
    })
    await flush()

    expect(result.current.verdict?.action).toBe('check-out')
    expect(result.current.actionChanged).toBe(true)
    expect(result.current.actionLocked).toBe(true)

    // Un toque reflejo no registra la salida.
    await act(async () => {
      await result.current.registerCheck('check-out')
    })
    expect(visitApi.checkOutVisit).not.toHaveBeenCalled()

    await flush(SCAN_ACTION_LOCK_MS)
    expect(result.current.actionLocked).toBe(false)
    expect(result.current.actionChanged).toBe(true)
  })

  it('si la acción no cambió tras el fallo no hay aviso ni bloqueo', async () => {
    const visit = makeVisit()
    visitApi.lookupVisit.mockResolvedValue(visit)
    visitApi.checkInVisit.mockRejectedValue(new Error('Sin conexión'))
    const { result } = await openScanner()
    await decode(SECRET)

    await act(async () => {
      await result.current.registerCheck('check-in')
    })
    await flush()

    expect(result.current.actionChanged).toBe(false)
    expect(result.current.actionLocked).toBe(false)
  })

  it('el pase que sigue frente a la cámara tras registrar no reabre el resultado al volver sola', async () => {
    const visit = makeVisit()
    visitApi.lookupVisit.mockResolvedValue(visit)
    visitApi.checkInVisit.mockResolvedValue({ ...visit, status: 'active', usedCount: 1 })
    const { result } = await openScanner()
    await decode(SECRET)
    await act(async () => {
      await result.current.registerCheck('check-in')
    })
    await flush(SCAN_RETURN_MS)
    expect(result.current.stage).toBe('searching')

    await decode(SECRET)
    expect(visitApi.lookupVisit).toHaveBeenCalledTimes(1)
    expect(result.current.stage).toBe('searching')

    await flush(SCAN_REREAD_AFTER_REGISTER_MS)
    await decode(SECRET)
    expect(visitApi.lookupVisit).toHaveBeenCalledTimes(2)
  })
})

describe('useQrScanner: arranques de cámara encadenados', () => {
  it('al cambiar de cámara el nuevo arranque espera a que termine de apagarse la anterior', async () => {
    const { result } = await openScanner()
    let finishStop: () => void = () => undefined
    camera.stop.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishStop = resolve
        }),
    )

    await act(async () => {
      result.current.camera.switchCamera()
    })
    await flush()
    expect(camera.start).toHaveBeenCalledTimes(1)

    await act(async () => {
      finishStop()
    })
    await flush()
    expect(camera.start).toHaveBeenCalledTimes(2)
    expect(camera.state.startArgs[1]).toBe('cam-front')
  })

  it('un arranque descartado mientras esperaba no llega a pedir la cámara', async () => {
    const { result, unmount } = await openScanner()
    let finishStop: () => void = () => undefined
    camera.stop.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishStop = resolve
        }),
    )
    await act(async () => {
      result.current.camera.switchCamera()
    })
    await flush()

    unmount()
    await act(async () => {
      finishStop()
    })
    await flush()

    expect(camera.start).toHaveBeenCalledTimes(1)
  })

  it('al apagarse la cámara se olvida de cuál era y de su linterna', async () => {
    const { result } = await openScanner()
    expect(result.current.camera.facing).toBe('rear')
    expect(result.current.camera.torchSupported).toBe(true)

    await act(async () => setVisibility('hidden'))
    await flush()

    expect(result.current.camera.status).toBe('off')
    expect(result.current.camera.facing).toBe('unknown')
    expect(result.current.camera.torchSupported).toBe(false)
    expect(result.current.camera.torchOn).toBe(false)
  })
})
