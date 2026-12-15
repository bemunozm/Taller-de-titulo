import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { ConciergeAPI, type KioskQrRedeemResult } from '@/api/ConciergeAPI'
import { SHORT_CODE_ALPHABET } from '@/helpers/shortCode'
import { KIOSK_QR_RESULT_MS } from '@/hooks/kiosk/useKioskQrRedeem'
import { KIOSK_TYPED_IDLE_MS } from '@/hooks/kiosk/useKioskTypedCode'
import { KioskQrMode } from './KioskQrMode'

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn(), request: vi.fn() } }))

const camera = vi.hoisted(() => ({
  start: vi.fn(async (): Promise<void> => undefined),
  stop: vi.fn(async (): Promise<void> => undefined),
  clear: vi.fn(),
}))
vi.mock('html5-qrcode', () => ({
  Html5Qrcode: class {
    start = camera.start
    stop = camera.stop
    clear = camera.clear
  },
}))

function httpError(status: number): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() }
  const response: AxiosResponse = { status, statusText: '', headers: {}, config, data: {} }
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response)
}

async function flush(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve()
    }
  })
}

async function openTyped(onExit = vi.fn()) {
  const view = render(<KioskQrMode onExit={onExit} />)
  await flush()
  fireEvent.click(screen.getByRole('button', { name: 'No puedo mostrar mi código' }))
  await flush()
  return { ...view, onExit }
}

const keyName = (char: string): string => (/[0-9]/.test(char) ? `Número ${char}` : `Letra ${char}`)

function key(char: string): HTMLElement {
  return screen.getByRole('button', { name: keyName(char) })
}

function type(code: string): void {
  for (const char of code) fireEvent.click(key(char))
}

const enter = () => screen.getByRole('button', { name: /^(Entrar|Revisando el código…)$/ })

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('KioskQrMode: "No puedo mostrar mi código"', () => {
  it('la pantalla de la cámara lo ofrece y al tocarlo libera la cámara', async () => {
    render(<KioskQrMode onExit={vi.fn()} />)
    await flush()

    fireEvent.click(screen.getByRole('button', { name: 'No puedo mostrar mi código' }))
    await flush()

    expect(screen.getByRole('heading', { name: 'Escribe tu código' })).toBeInTheDocument()
    expect(screen.getByText('Son 8 letras y números. Están bajo el código QR de tu pase.')).toBeInTheDocument()
    expect(camera.stop).toHaveBeenCalledTimes(1)
    expect(camera.clear).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('heading', { name: 'Acerque su código QR' })).not.toBeInTheDocument()
  })

  it('"Volver a la cámara" regresa a la cámara y la enciende de nuevo', async () => {
    await openTyped()
    expect(camera.start).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Volver a la cámara' }))
    await flush()

    expect(screen.getByRole('heading', { name: 'Acerque su código QR' })).toBeInTheDocument()
    expect(camera.start).toHaveBeenCalledTimes(2)
  })
})

describe('KioskQrMode: el teclado', () => {
  it('tiene las 31 teclas del alfabeto, sin 0, 1, O, I ni L, más Borrar y Entrar', async () => {
    await openTyped()

    for (const char of SHORT_CODE_ALPHABET) {
      expect(key(char)).toBeInTheDocument()
    }
    for (const forbidden of '01OIL') {
      expect(screen.queryByRole('button', { name: keyName(forbidden) })).not.toBeInTheDocument()
    }
    expect(screen.getByRole('button', { name: 'Borrar' })).toBeInTheDocument()
    expect(enter()).toBeInTheDocument()
    expect(SHORT_CODE_ALPHABET).toHaveLength(31)
  })

  it('escribe en las casillas y "Entrar" espera a los 8 caracteres', async () => {
    await openTyped()
    expect(enter()).toBeDisabled()

    type('K7MQ2RX')
    expect(screen.getByRole('group', { name: 'Código escrito' })).toHaveTextContent('K7MQ2RX')
    expect(enter()).toBeDisabled()

    type('9')
    expect(enter()).toBeEnabled()
  })

  it('no admite más de 8 caracteres', async () => {
    await openTyped()

    type('K7MQ2RX9')

    expect(key('A')).toBeDisabled()
    expect(screen.getByRole('group', { name: 'Código escrito' })).toHaveTextContent('K7MQ2RX9')
  })

  it('"Borrar" quita el último carácter y está apagado sin nada escrito', async () => {
    await openTyped()
    expect(screen.getByRole('button', { name: 'Borrar' })).toBeDisabled()

    type('K7M')
    fireEvent.click(screen.getByRole('button', { name: 'Borrar' }))

    expect(screen.getByRole('group', { name: 'Código escrito' })).toHaveTextContent(/^K7$/)
  })

  it('cada tecla se lee como "Letra K" o "Número 7" para los lectores de pantalla', async () => {
    await openTyped()

    expect(screen.getByRole('button', { name: 'Letra K' })).toHaveTextContent('K')
    expect(screen.getByRole('button', { name: 'Número 7' })).toHaveTextContent('7')
  })

  it('las teclas se reparten el alto disponible (cinco filas) y nunca bajan de 44px', async () => {
    await openTyped()

    // jsdom no mide: se verifican las clases que garantizan el piso de 44px (min-h-11) y el reparto del alto (h-full).
    // Medido en navegador: 76px en 360×740 y 56px en 360×640 (el piso garantizado es 44px).
    expect(key('K').className).toMatch(/\bh-full\b/)
    expect(key('K').className).toMatch(/\bmin-h-11\b/)
  })
})

describe('KioskQrMode: canje del código escrito', () => {
  it('envía el código con su origen "typed", una sola vez, y muestra "Revisando el código…" mientras espera', async () => {
    const redeem = vi
      .spyOn(ConciergeAPI, 'redeemVisitQr')
      .mockImplementation(() => new Promise<KioskQrRedeemResult>(() => undefined))
    await openTyped()
    type('K7MQ2RX9')

    fireEvent.click(enter())
    await flush()

    expect(redeem).toHaveBeenCalledTimes(1)
    expect(redeem).toHaveBeenCalledWith('K7MQ2RX9', 'typed')
    expect(enter()).toHaveTextContent('Revisando el código…')
    expect(enter()).toBeDisabled()
    fireEvent.click(enter())
    expect(redeem).toHaveBeenCalledTimes(1)
  })

  it('permitido: la misma pantalla de bienvenida que con el QR y vuelve al inicio a los 6 s', async () => {
    vi.spyOn(ConciergeAPI, 'redeemVisitQr').mockResolvedValue({ status: 'granted', access: 'pedestrian', doorOpened: true })
    const { onExit } = await openTyped()
    type('K7MQ2RX9')

    fireEvent.click(enter())
    await flush()

    expect(screen.getByRole('heading', { name: 'Bienvenido' })).toBeInTheDocument()
    expect(screen.getByText('La puerta se está abriendo.')).toBeInTheDocument()

    await flush(KIOSK_QR_RESULT_MS)
    expect(onExit).toHaveBeenCalledTimes(1)
  })

  it('un código que no existe se corrige en la misma pantalla, sin decir si se parece a uno real', async () => {
    vi.spyOn(ConciergeAPI, 'redeemVisitQr').mockResolvedValue({ status: 'denied', reason: 'invalid' })
    const { onExit } = await openTyped()
    type('K7MQ2RX8')

    fireEvent.click(enter())
    await flush()

    expect(screen.getByRole('alert')).toHaveTextContent('Ese código no sirve')
    expect(screen.getByRole('alert')).toHaveTextContent('Revisa las letras o pídele un pase nuevo a quien visitas.')
    expect(screen.getByRole('group', { name: 'Código escrito' })).toHaveTextContent('K7MQ2RX8')
    // Sigue en el teclado: se puede corregir una letra.
    fireEvent.click(screen.getByRole('button', { name: 'Borrar' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await flush(KIOSK_QR_RESULT_MS)
    expect(onExit).not.toHaveBeenCalled()
  })

  it('mientras se revisa el código "Volver a la cámara" no se puede tocar', async () => {
    vi.spyOn(ConciergeAPI, 'redeemVisitQr').mockImplementation(() => new Promise<KioskQrRedeemResult>(() => undefined))
    await openTyped()
    type('K7MQ2RX9')

    fireEvent.click(enter())
    await flush()

    expect(screen.getByRole('button', { name: 'Volver a la cámara' })).toBeDisabled()
  })

  it('un rechazo habla de "ese código no sirve" y no revela si existió (vencido y desconocido se ven igual)', async () => {
    vi.spyOn(ConciergeAPI, 'redeemVisitQr').mockResolvedValue({ status: 'denied', reason: 'invalid' })
    await openTyped()
    type('K7MQ2RX8')

    fireEvent.click(enter())
    await flush()

    expect(screen.getByRole('alert')).not.toHaveTextContent(/existe|venci|vigente/i)
  })

  it('el resultado recibe el foco al aparecer', async () => {
    vi.spyOn(ConciergeAPI, 'redeemVisitQr').mockResolvedValue({ status: 'denied', reason: 'already_inside' })
    await openTyped()
    type('K7MQ2RX9')

    fireEvent.click(enter())
    await flush()

    expect(screen.getByRole('alert')).toHaveFocus()
  })

  it.each<[string, KioskQrRedeemResult, string]>([
    ['vencido', { status: 'denied', reason: 'expired' }, 'Código vencido'],
    ['aún no válido', { status: 'denied', reason: 'not_yet_valid' }, 'Todavía no puede ingresar'],
    ['sin usos', { status: 'denied', reason: 'no_uses_left' }, 'Código sin usos disponibles'],
  ])('%s: pantalla propia, igual que con el QR', async (_label, result, title) => {
    vi.spyOn(ConciergeAPI, 'redeemVisitQr').mockResolvedValue(result)
    await openTyped()
    type('K7MQ2RX9')

    fireEvent.click(enter())
    await flush()

    expect(screen.getByRole('heading', { name: title })).toBeInTheDocument()
  })

  it.each([
    ['un 429', httpError(429), 'Espere un momento'],
    ['sin red', new AxiosError('Network Error', 'ERR_NETWORK'), 'No pudimos confirmar el código'],
  ])('%s: avisa y no afirma nada del código', async (_label, error, title) => {
    vi.spyOn(ConciergeAPI, 'redeemVisitQr').mockRejectedValue(error)
    await openTyped()
    type('K7MQ2RX9')

    fireEvent.click(enter())
    await flush()

    expect(screen.getByRole('heading', { name: title })).toBeInTheDocument()
    expect(screen.queryByText('Bienvenido')).not.toBeInTheDocument()
  })
})

describe('KioskQrMode: demasiados intentos', () => {
  async function triggerPause(retryAfterSeconds = 48) {
    vi.spyOn(ConciergeAPI, 'redeemVisitQr').mockResolvedValue({
      status: 'denied',
      reason: 'too_many_attempts',
      retryAfterSeconds,
    })
    const opened = await openTyped()
    type('K7MQ2RX9')
    fireEvent.click(enter())
    await flush()
    return opened
  }

  it('avisa con cuenta regresiva y pausa SOLO el teclado', async () => {
    await triggerPause()

    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Demasiados intentos')
    expect(alert).toHaveTextContent('Podrás escribir de nuevo en 0:48')
    expect(alert).toHaveTextContent('Mientras tanto puedes mostrar tu QR o llamar a la casa.')
    expect(key('K')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Borrar' })).toBeDisabled()
    expect(enter()).toBeDisabled()
    // El resto del kiosko sigue disponible.
    expect(screen.getByRole('button', { name: 'Volver a la cámara' })).toBeEnabled()
  })

  it('la cuenta regresiva baja cada segundo y al llegar a cero el teclado vuelve', async () => {
    await triggerPause(3)
    expect(screen.getByRole('alert')).toHaveTextContent('0:03')

    await flush(1_000)
    expect(screen.getByRole('alert')).toHaveTextContent('0:02')

    await flush(2_000)

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Borrar' })).toBeEnabled()
    // El código escrito se conserva: se puede reintentar sin volver a teclearlo.
    expect(screen.getByRole('group', { name: 'Código escrito' })).toHaveTextContent('K7MQ2RX9')
    expect(enter()).toBeEnabled()
  })

  it('mientras dura la pausa tocar el teclado no hace nada ni se envía nada', async () => {
    const { onExit } = await triggerPause()
    const redeem = vi.mocked(ConciergeAPI.redeemVisitQr)
    redeem.mockClear()

    fireEvent.click(key('K'))
    fireEvent.click(enter())

    expect(redeem).not.toHaveBeenCalled()
    expect(onExit).not.toHaveBeenCalled()
  })

  it('"Volver a la cámara" sigue sirviendo durante la pausa (el QR sigue funcionando)', async () => {
    await triggerPause()

    fireEvent.click(screen.getByRole('button', { name: 'Volver a la cámara' }))
    await flush()

    expect(screen.getByRole('heading', { name: 'Acerque su código QR' })).toBeInTheDocument()
  })

  it('el aviso no repite la cuenta a los lectores de pantalla cada segundo', async () => {
    await triggerPause()
    const alert = screen.getByRole('alert')

    expect(within(alert).getByText('0:48')).toHaveAttribute('aria-hidden', 'true')
  })
})

describe('KioskQrMode: inactividad y pausa', () => {
  it('la inactividad no saca a la persona mientras dura la pausa, y la cuenta sigue', async () => {
    vi.spyOn(ConciergeAPI, 'redeemVisitQr').mockResolvedValue({ status: 'denied', reason: 'too_many_attempts', retryAfterSeconds: 120 })
    const { onExit } = await openTyped()
    type('K7MQ2RX9')
    fireEvent.click(enter())
    await flush()

    await flush(KIOSK_TYPED_IDLE_MS + 5_000)

    expect(onExit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Demasiados intentos')
    expect(screen.getByRole('alert')).toHaveTextContent('1:10')
  })

  it('al terminar la pausa el plazo de inactividad vuelve a correr desde cero', async () => {
    vi.spyOn(ConciergeAPI, 'redeemVisitQr').mockResolvedValue({ status: 'denied', reason: 'too_many_attempts', retryAfterSeconds: 60 })
    const { onExit } = await openTyped()
    type('K7MQ2RX9')
    fireEvent.click(enter())
    await flush()

    await flush(60_000)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(onExit).not.toHaveBeenCalled()

    await flush(KIOSK_TYPED_IDLE_MS)
    expect(onExit).toHaveBeenCalledTimes(1)
  })
})

describe('KioskQrMode: salida', () => {
  it('sin tocar el teclado en 45 s vuelve al inicio', async () => {
    const { onExit } = await openTyped()

    await flush(KIOSK_TYPED_IDLE_MS - 1)
    expect(onExit).not.toHaveBeenCalled()
    await flush(1)

    expect(onExit).toHaveBeenCalledTimes(1)
  })

  it('cada toque reinicia el plazo de inactividad', async () => {
    const { onExit } = await openTyped()

    await flush(KIOSK_TYPED_IDLE_MS - 1_000)
    fireEvent.click(key('K'))
    await flush(KIOSK_TYPED_IDLE_MS - 1_000)

    expect(onExit).not.toHaveBeenCalled()
  })

  it('al desmontar no queda ningún timer vivo ni se llama a onExit', async () => {
    const { onExit, unmount } = await openTyped()

    unmount()
    await flush(KIOSK_TYPED_IDLE_MS * 2)

    expect(onExit).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('una respuesta que llega tras desmontar no hace nada', async () => {
    let resolveRedeem: (result: KioskQrRedeemResult) => void = () => undefined
    vi.spyOn(ConciergeAPI, 'redeemVisitQr').mockImplementation(
      () =>
        new Promise<KioskQrRedeemResult>((resolve) => {
          resolveRedeem = resolve
        }),
    )
    const { onExit, unmount } = await openTyped()
    type('K7MQ2RX9')
    fireEvent.click(enter())
    await flush()

    unmount()
    resolveRedeem({ status: 'granted', access: 'pedestrian', doorOpened: true })
    await flush(KIOSK_QR_RESULT_MS * 2)

    expect(onExit).not.toHaveBeenCalled()
  })
})
