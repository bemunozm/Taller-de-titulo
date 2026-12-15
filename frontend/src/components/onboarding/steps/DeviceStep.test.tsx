import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { INVITATION_STORAGE_KEY, parseInvitationState } from '@/helpers/pushInvitation'
import type { PlatformEnv } from '@/helpers/pushPlatform'
import type { PushChannel } from '@/hooks/usePushChannel'
import { makeSessionUser } from '@/test/onboardingFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import { DeviceStep } from './DeviceStep'

const store = vi.hoisted(() => ({
  snapshot: { available: false, installed: false },
  promptInstall: vi.fn(),
}))
vi.mock('@/services/installPromptStore', () => ({
  getInstallPromptSnapshot: () => store.snapshot,
  subscribeInstallPrompt: () => () => undefined,
  promptInstall: store.promptInstall,
}))

const platform = vi.hoisted(() => ({ readPlatformEnv: vi.fn() }))
vi.mock('@/helpers/pushPlatform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/helpers/pushPlatform')>()),
  readPlatformEnv: platform.readPlatformEnv,
}))

const channelState = vi.hoisted(() => ({ current: null as unknown }))
vi.mock('@/hooks/usePushChannel', () => ({ usePushChannel: () => channelState.current }))
vi.mock('@/hooks/usePushDeviceActions', () => ({ usePushDeviceActions: () => ({ testFeedback: null, sendTest: vi.fn() }) }))

const DESKTOP_ENV: PlatformEnv = {
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126',
  platform: 'Win32',
  maxTouchPoints: 0,
  standalone: false,
  hasServiceWorker: true,
  hasPushManager: true,
  hasNotification: true,
  isSecureContext: true,
}
const IPHONE_ENV: PlatformEnv = {
  ...DESKTOP_ENV,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Safari/604.1',
  platform: 'iPhone',
  maxTouchPoints: 5,
}

function makeChannel(overrides: Partial<PushChannel> = {}): PushChannel {
  return {
    status: 'ready',
    platform: 'android',
    support: { status: 'supported', platform: 'android', standalone: false },
    permission: 'default',
    devices: [],
    thisDevice: null,
    devicesStatus: 'success',
    activation: { phase: 'idle', message: null, device: null },
    activate: vi.fn(async () => undefined),
    recheck: vi.fn(async () => undefined),
    resetActivation: vi.fn(),
    retryConfig: vi.fn(),
    ...overrides,
  }
}

const mediaDevices = vi.hoisted(() => ({ getUserMedia: vi.fn() }))
const track = { stop: vi.fn() }

function setCameraApi(enabled: boolean) {
  Object.defineProperty(navigator, 'mediaDevices', { value: enabled ? mediaDevices : undefined, configurable: true })
}

function setCameraPermission(state: 'granted' | 'denied' | 'prompt' | null) {
  Object.defineProperty(navigator, 'permissions', {
    value: state === null ? undefined : { query: vi.fn(async () => ({ state, addEventListener: vi.fn(), removeEventListener: vi.fn() })) },
    configurable: true,
  })
}

function renderStep() {
  const props = { onNext: vi.fn(), onBack: vi.fn(), onSkip: vi.fn(), goToStep: vi.fn() }
  const view = renderWithProviders(<DeviceStep user={makeSessionUser()} {...props} />)
  return { ...props, ...view }
}

const block = (name: string) => screen.getByRole('region', { name }) as HTMLElement

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  store.snapshot = { available: false, installed: false }
  platform.readPlatformEnv.mockReturnValue(DESKTOP_ENV)
  channelState.current = makeChannel()
  setCameraApi(true)
  setCameraPermission(null)
  mediaDevices.getUserMedia.mockResolvedValue({ getTracks: () => [track] })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Paso "Instala Vigilia y activa los permisos"', () => {
  it('muestra tres bloques, cada uno con su estado y para qué sirve, y no pide ningún permiso por su cuenta', async () => {
    renderStep()

    expect(await screen.findByRole('heading', { level: 1, name: 'Instala Vigilia y activa los permisos' })).toHaveFocus()
    for (const name of ['Instalar la aplicación', 'Avisos', 'Cámara']) {
      expect(within(block(name)).getByText(/Pendiente|No disponible|Listo|Revisando/)).toBeInTheDocument()
    }
    expect(screen.getByText(/Vigilia queda en tu pantalla de inicio/)).toBeInTheDocument()
    expect(screen.getByText('Te avisamos aunque tengas Vigilia cerrada: cuando llega una visita y cuando el conserje te llama.')).toBeInTheDocument()
    expect(screen.getByText('La usamos para tu foto de perfil y, si lo autorizas, para registrar tu rostro. Solo se enciende cuando tú lo pides.')).toBeInTheDocument()

    // Nada se pide solo: ni el permiso de avisos, ni la cámara, ni el diálogo de instalación.
    expect(mediaDevices.getUserMedia).not.toHaveBeenCalled()
    expect((channelState.current as PushChannel).activate).not.toHaveBeenCalled()
    expect(store.promptInstall).not.toHaveBeenCalled()
    // El micrófono no se pide en ningún caso.
    expect(screen.queryByText(/micrófono/i)).not.toBeInTheDocument()
  })

  it('solo el titular lee que le avisan cuando la administración responde a una solicitud suya', () => {
    const props = { onNext: vi.fn(), onBack: vi.fn(), onSkip: vi.fn(), goToStep: vi.fn() }
    renderWithProviders(<DeviceStep user={makeSessionUser({ isHouseholdHead: true })} {...props} />)

    expect(screen.getByText(/cuando la administración responde a una solicitud tuya/)).toBeInTheDocument()
  })

  describe('instalar la aplicación', () => {
    it('Android y computador: "Instalar" abre el diálogo del navegador', async () => {
      store.snapshot = { available: true, installed: false }
      store.promptInstall.mockResolvedValue('accepted')
      renderStep()

      await userEvent.click(within(block('Instalar la aplicación')).getByRole('button', { name: 'Instalar' }))

      expect(store.promptInstall).toHaveBeenCalledTimes(1)
      expect(within(block('Instalar la aplicación')).getByText('Pendiente')).toBeInTheDocument()
    })

    it('si la persona rechaza el diálogo se lo dice sin tratarlo como error', async () => {
      store.snapshot = { available: true, installed: false }
      // Como el almacén real: el evento del navegador solo sirve una vez.
      store.promptInstall.mockImplementation(async () => {
        store.snapshot = { available: false, installed: false }
        return 'dismissed'
      })
      renderStep()

      await userEvent.click(within(block('Instalar la aplicación')).getByRole('button', { name: 'Instalar' }))

      expect(await screen.findByText(/No se instaló\. Si cambias de idea/)).toBeInTheDocument()
    })

    it('iPhone sin instalar: guía de tres toques y aviso de que seguirá en este paso', () => {
      platform.readPlatformEnv.mockReturnValue(IPHONE_ENV)
      renderStep()

      const install = block('Instalar la aplicación')
      expect(within(install).getByText('Toca el botón Compartir')).toBeInTheDocument()
      expect(within(install).getByText('Elige “Agregar a inicio”')).toBeInTheDocument()
      expect(within(install).getByText('Abre Vigilia desde su icono')).toBeInTheDocument()
      expect(within(install).getByText(/seguirás justo en este paso/)).toBeInTheDocument()
      expect(within(install).queryByRole('button', { name: 'Instalar' })).not.toBeInTheDocument()
    })

    it('ya instalada: lo dice y marca "Listo"', () => {
      store.snapshot = { available: false, installed: true }
      renderStep()

      const install = block('Instalar la aplicación')
      expect(within(install).getByText('Listo')).toBeInTheDocument()
      expect(within(install).getByText(/Ya está instalada/)).toBeInTheDocument()
      expect(within(install).queryByRole('button', { name: 'Instalar' })).not.toBeInTheDocument()
    })

    it('un navegador que no sabe instalar queda "No disponible" y sin botón', () => {
      renderStep()

      const install = block('Instalar la aplicación')
      expect(within(install).getByText('No disponible')).toBeInTheDocument()
      expect(within(install).getByText(/Este navegador no ofrece instalar Vigilia/)).toBeInTheDocument()
    })
  })

  describe('avisos', () => {
    it('listo para activar: "Activar avisos" llama a activate directo desde el clic', async () => {
      const channel = makeChannel()
      channelState.current = channel
      renderStep()

      await userEvent.click(within(block('Avisos')).getByRole('button', { name: 'Activar avisos' }))

      expect(channel.activate).toHaveBeenCalledTimes(1)
      expect(within(block('Avisos')).getByText('Pendiente')).toBeInTheDocument()
    })

    it('iPhone sin instalar: dice que primero hay que instalar y no ofrece activar', () => {
      platform.readPlatformEnv.mockReturnValue(IPHONE_ENV)
      channelState.current = makeChannel({ status: 'ios-install', platform: 'ios', support: { status: 'ios-install', platform: 'ios', standalone: false } })
      renderStep()

      const notices = block('Avisos')
      expect(within(notices).getByText(/En iPhone los avisos solo funcionan con Vigilia instalada/)).toBeInTheDocument()
      expect(within(notices).queryByRole('button', { name: 'Activar avisos' })).not.toBeInTheDocument()
      // La guía de instalación vive una sola vez, en su bloque.
      expect(screen.getAllByText('Toca el botón Compartir')).toHaveLength(1)
    })

    it('bloqueados: explica cómo desbloquearlos en los ajustes y deja volver a revisar', async () => {
      const channel = makeChannel({ status: 'blocked', permission: 'denied' })
      channelState.current = channel
      renderStep()

      const notices = block('Avisos')
      expect(within(notices).getByText(/hay que permitirlos en los ajustes del navegador/)).toBeInTheDocument()
      await userEvent.click(within(notices).getByRole('button', { name: 'Ya los permití' }))
      expect(channel.recheck).toHaveBeenCalledTimes(1)
    })

    it.each(['disabled', 'unsupported', 'unavailable'] as const)('%s: texto neutro, sin error ni alerta', (status) => {
      channelState.current = makeChannel({ status })
      renderStep()

      const notices = block('Avisos')
      expect(within(notices).getByText(/Los avisos no están disponibles en este equipo/)).toBeInTheDocument()
      expect(within(notices).getByText('No disponible')).toBeInTheDocument()
      expect(within(notices).queryByRole('alert')).not.toBeInTheDocument()
    })

    it('mientras se averigua dice "Revisando…" sin ofrecer nada', () => {
      channelState.current = makeChannel({ status: 'loading' })
      renderStep()

      expect(within(block('Avisos')).getByText('Revisando…')).toBeInTheDocument()
    })

    it('activos: "Listo"', () => {
      channelState.current = makeChannel({ status: 'active', thisDevice: { id: 'd1', label: 'Chrome', createdAt: null, lastSeenAt: null, lastSuccessAt: null, current: true } })
      renderStep()

      expect(within(block('Avisos')).getByText('Listo')).toBeInTheDocument()
    })
  })

  describe('cámara', () => {
    it('"Permitir cámara" la pide con un toque, la suelta de inmediato y refleja que quedó concedida', async () => {
      renderStep()

      await userEvent.click(within(block('Cámara')).getByRole('button', { name: 'Permitir cámara' }))

      await waitFor(() => expect(mediaDevices.getUserMedia).toHaveBeenCalledTimes(1))
      expect(await within(block('Cámara')).findByText(/Vigilia puede usar la cámara cuando se lo pidas/)).toBeInTheDocument()
      expect(within(block('Cámara')).getByText('Listo')).toBeInTheDocument()
      // La luz de la cámara se apaga al instante: no queda ninguna captura en marcha.
      expect(track.stop).toHaveBeenCalled()
    })

    it('denegada: explica cómo reactivarla y deja volver a probar', async () => {
      mediaDevices.getUserMedia.mockRejectedValue(Object.assign(new Error('no'), { name: 'NotAllowedError' }))
      renderStep()

      await userEvent.click(within(block('Cámara')).getByRole('button', { name: 'Permitir cámara' }))

      expect(await within(block('Cámara')).findByText(/La cámara está bloqueada/)).toBeInTheDocument()
      expect(within(block('Cámara')).getByRole('button', { name: 'Ya la permití, volver a probar' })).toBeInTheDocument()
    })

    it('sin cámara en el equipo: lo dice y no ofrece pedirla', () => {
      setCameraApi(false)
      renderStep()

      expect(within(block('Cámara')).getByText(/Este equipo no tiene una cámara disponible/)).toBeInTheDocument()
      expect(within(block('Cámara')).queryByRole('button', { name: 'Permitir cámara' })).not.toBeInTheDocument()
    })

    it('si no encuentra ninguna cámara al pedirla, queda como no disponible', async () => {
      mediaDevices.getUserMedia.mockRejectedValue(Object.assign(new Error('nada'), { name: 'NotFoundError' }))
      renderStep()

      await userEvent.click(within(block('Cámara')).getByRole('button', { name: 'Permitir cámara' }))

      expect(await within(block('Cámara')).findByText(/Este equipo no tiene una cámara disponible/)).toBeInTheDocument()
    })

    it('otra app la está usando: avisa y deja reintentar', async () => {
      mediaDevices.getUserMedia.mockRejectedValue(Object.assign(new Error('busy'), { name: 'NotReadableError' }))
      renderStep()

      await userEvent.click(within(block('Cámara')).getByRole('button', { name: 'Permitir cámara' }))

      expect(await within(block('Cámara')).findByRole('alert')).toHaveTextContent('No pudimos encender la cámara')
      expect(within(block('Cámara')).getByRole('button', { name: 'Reintentar' })).toBeInTheDocument()
    })

    it('con permissions.query muestra el estado actual sin preguntar', async () => {
      setCameraPermission('granted')
      renderStep()

      expect(await within(block('Cámara')).findByText(/Vigilia puede usar la cámara cuando se lo pidas/)).toBeInTheDocument()
      expect(mediaDevices.getUserMedia).not.toHaveBeenCalled()
    })

    it('con permissions.query en "denied" muestra la guía sin preguntar', async () => {
      setCameraPermission('denied')
      renderStep()

      expect(await within(block('Cámara')).findByText(/La cámara está bloqueada/)).toBeInTheDocument()
      expect(mediaDevices.getUserMedia).not.toHaveBeenCalled()
    })
  })

  describe('seguir adelante', () => {
    const storedDismissals = () => parseInvitationState(window.localStorage.getItem(INVITATION_STORAGE_KEY)).dismissals

    it('"Ahora no" con avisos pendientes avanza y cuenta como descartado para la invitación automática', async () => {
      const { onSkip } = renderStep()

      await userEvent.click(screen.getByRole('button', { name: 'Ahora no' }))

      expect(onSkip).toHaveBeenCalledTimes(1)
      expect(storedDismissals()).toBe(1)
    })

    it('"Continuar" sin activar los avisos también cuenta como descartado', async () => {
      const { onNext } = renderStep()

      await userEvent.click(screen.getByRole('button', { name: 'Continuar' }))

      expect(onNext).toHaveBeenCalledTimes(1)
      expect(storedDismissals()).toBe(1)
    })

    it('con los avisos ya activos no hay "Ahora no" ni se registra ningún descarte', async () => {
      channelState.current = makeChannel({ status: 'active', thisDevice: { id: 'd1', label: 'Chrome', createdAt: null, lastSeenAt: null, lastSuccessAt: null, current: true } })
      const { onNext } = renderStep()

      expect(screen.queryByRole('button', { name: 'Ahora no' })).not.toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Continuar' }))

      expect(onNext).toHaveBeenCalledTimes(1)
      expect(storedDismissals()).toBe(0)
    })

    it('si los avisos no están disponibles en el equipo no se registra ningún descarte', async () => {
      channelState.current = makeChannel({ status: 'unsupported' })
      renderStep()

      await userEvent.click(screen.getByRole('button', { name: 'Continuar' }))

      expect(storedDismissals()).toBe(0)
    })

    it('"Atrás" vuelve al paso anterior', async () => {
      const { onBack } = renderStep()

      await userEvent.click(screen.getByRole('button', { name: 'Atrás' }))

      expect(onBack).toHaveBeenCalledTimes(1)
    })
  })
})
