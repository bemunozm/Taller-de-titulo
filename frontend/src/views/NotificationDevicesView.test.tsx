import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import type { PlatformEnv } from '@/helpers/pushPlatform'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { PushDevice } from '@/types/notificationSettings'
import { NotificationDevicesView } from './NotificationDevicesView'

const pushApi = vi.hoisted(() => ({
  getPushConfig: vi.fn(),
  listPushDevices: vi.fn(),
  registerPushDevice: vi.fn(),
  removePushDevice: vi.fn(),
  sendPushDeviceTest: vi.fn(),
  PUSH_TEST_UNREGISTERED: 410,
}))
vi.mock('@/api/PushAPI', () => pushApi)
// La lista que arma la app (con 'este equipo' ya marcado) sale de aquí: los casos entregan los equipos ya marcados.
vi.mock('@/services/pushDeviceSession', () => ({
  loadPushDevices: () => pushApi.listPushDevices(),
  registerThisDevice: (subscription: { toJSON: () => unknown }) => pushApi.registerPushDevice(subscription.toJSON()),
}))

const client = vi.hoisted(() => ({
  getBrowserPermission: vi.fn(),
  getCurrentSubscription: vi.fn(),
  subscribeToPush: vi.fn(),
  unsubscribeFromPush: vi.fn(),
}))
vi.mock('@/services/pushClient', () => client)

const platform = vi.hoisted(() => ({ readPlatformEnv: vi.fn() }))
vi.mock('@/helpers/pushPlatform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/helpers/pushPlatform')>()),
  readPlatformEnv: platform.readPlatformEnv,
}))

vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'user-1' } }) }))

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

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()

const THIS_DEVICE: PushDevice = { id: 'dev-this', label: 'Chrome en Android', createdAt: daysAgo(30), lastSeenAt: daysAgo(0), lastSuccessAt: null, current: true }
const PC: PushDevice = { id: 'dev-pc', label: 'Edge en Windows', createdAt: daysAgo(20), lastSeenAt: daysAgo(3), lastSuccessAt: null, current: false }
const STALE: PushDevice = { id: 'dev-old', label: 'Safari en iPhone', createdAt: daysAgo(90), lastSeenAt: daysAgo(40), lastSuccessAt: null, current: false }
const SUBSCRIPTION = { endpoint: 'https://push.test/abc', toJSON: () => ({}) }

function withDevices(devices: PushDevice[], { thisActive = true }: { thisActive?: boolean } = {}) {
  client.getBrowserPermission.mockReturnValue(thisActive ? 'granted' : 'default')
  client.getCurrentSubscription.mockResolvedValue(thisActive ? SUBSCRIPTION : null)
  pushApi.listPushDevices.mockResolvedValue(devices)
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }))
  platform.readPlatformEnv.mockReturnValue(DESKTOP_ENV)
  pushApi.getPushConfig.mockResolvedValue({ enabled: true, publicKey: 'clave' })
  pushApi.removePushDevice.mockResolvedValue(undefined)
  pushApi.sendPushDeviceTest.mockResolvedValue(undefined)
  client.unsubscribeFromPush.mockResolvedValue(true)
  withDevices([])
})

describe('Dónde recibo avisos: lista de equipos', () => {
  it('muestra este equipo primero, con su etiqueta y actividad, y luego los demás', async () => {
    withDevices([PC, THIS_DEVICE])
    renderWithProviders(<NotificationDevicesView />)

    const list = await screen.findByRole('region', { name: 'Equipos con avisos activados' })
    const rows = within(list).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('Este equipo')
    expect(rows[0]).toHaveTextContent('Avisos activados')
    expect(rows[0]).toHaveTextContent('Chrome en Android · activo hoy')
    expect(rows[1]).toHaveTextContent('Edge en Windows')
    expect(rows[1]).toHaveTextContent('activo hace 3 días')
  })

  it('avisa de un equipo sin actividad hace semanas: puede que ya no reciba avisos', async () => {
    withDevices([THIS_DEVICE, STALE])
    renderWithProviders(<NotificationDevicesView />)

    expect(await screen.findByText(/sin actividad hace 40 días/)).toBeInTheDocument()
    expect(screen.getByText('Puede que ya no reciba avisos. Si no vuelve a abrir Vigilia, se quitará solo.')).toBeInTheDocument()
  })

  it('incluye la nota honesta sobre demoras por ahorro de batería', async () => {
    withDevices([THIS_DEVICE])
    renderWithProviders(<NotificationDevicesView />)

    expect(await screen.findByText(/pueden demorar si el teléfono está en ahorro de batería/i)).toBeInTheDocument()
    expect(screen.getByText(/lo urgente también aparece dentro de vigilia/i)).toBeInTheDocument()
  })

  it('invita a activar en otro equipo', async () => {
    withDevices([THIS_DEVICE])
    renderWithProviders(<NotificationDevicesView />)

    expect(await screen.findByText('¿Quieres recibir avisos en otro equipo?')).toBeInTheDocument()
    expect(screen.getByText(/toca “Activar avisos”/)).toBeInTheDocument()
  })
})

describe('Dónde recibo avisos: quitar un equipo', () => {
  it('pide confirmar con un segundo toque y recién entonces lo quita', async () => {
    withDevices([THIS_DEVICE, PC])
    renderWithProviders(<NotificationDevicesView />)
    const list = await screen.findByRole('region', { name: 'Equipos con avisos activados' })
    const row = within(list).getByText('Edge en Windows').closest('li') as HTMLElement

    await userEvent.click(within(row).getByRole('button', { name: 'Quitar' }))
    expect(pushApi.removePushDevice).not.toHaveBeenCalled()

    await userEvent.click(within(row).getByRole('button', { name: 'Confirmar: quitar' }))

    await waitFor(() => expect(pushApi.removePushDevice).toHaveBeenCalledWith('dev-pc'))
    // Otro equipo: no se toca la suscripción de este navegador.
    expect(client.unsubscribeFromPush).not.toHaveBeenCalled()
  })

  it('quitar ESTE equipo también cancela la suscripción del navegador', async () => {
    withDevices([THIS_DEVICE])
    renderWithProviders(<NotificationDevicesView />)
    const list = await screen.findByRole('region', { name: 'Equipos con avisos activados' })

    await userEvent.click(within(list).getByRole('button', { name: 'Quitar este equipo' }))
    await userEvent.click(within(list).getByRole('button', { name: 'Confirmar: quitar' }))

    await waitFor(() => expect(pushApi.removePushDevice).toHaveBeenCalledWith('dev-this'))
    await waitFor(() => expect(client.unsubscribeFromPush).toHaveBeenCalledTimes(1))
  })

  it('si no se pudo quitar, lo dice', async () => {
    withDevices([THIS_DEVICE, PC])
    pushApi.removePushDevice.mockRejectedValue(new ApiError('No pudimos quitar el equipo. Inténtalo de nuevo.', 500))
    renderWithProviders(<NotificationDevicesView />)
    const list = await screen.findByRole('region', { name: 'Equipos con avisos activados' })
    const row = within(list).getByText('Edge en Windows').closest('li') as HTMLElement

    await userEvent.click(within(row).getByRole('button', { name: 'Quitar' }))
    await userEvent.click(within(row).getByRole('button', { name: 'Confirmar: quitar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos quitar el equipo')
  })
})

describe('Dónde recibo avisos: aviso de prueba', () => {
  it('envía la prueba al equipo elegido y confirma', async () => {
    withDevices([THIS_DEVICE, PC])
    renderWithProviders(<NotificationDevicesView />)

    await userEvent.click(await screen.findByRole('button', { name: 'Enviar aviso de prueba a Edge en Windows' }))

    expect(pushApi.sendPushDeviceTest).toHaveBeenCalledWith('dev-pc')
    expect(await screen.findByText(/debería llegar en unos segundos/i)).toBeInTheDocument()
  })

  it('410: explica que el equipo ya no recibe avisos y vuelve a cargar la lista', async () => {
    withDevices([THIS_DEVICE, PC])
    pushApi.sendPushDeviceTest.mockRejectedValue(new ApiError('Este equipo ya no recibe avisos. Actívalos de nuevo para volver a recibirlos.', 410))
    renderWithProviders(<NotificationDevicesView />)
    await screen.findByRole('region', { name: 'Equipos con avisos activados' })
    const callsBefore = pushApi.listPushDevices.mock.calls.length

    await userEvent.click(screen.getByRole('button', { name: 'Enviar aviso de prueba a este equipo' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('ya no recibe avisos')
    await waitFor(() => expect(pushApi.listPushDevices.mock.calls.length).toBeGreaterThan(callsBefore))
  })

  it('429: pide esperar un momento', async () => {
    withDevices([THIS_DEVICE])
    pushApi.sendPushDeviceTest.mockRejectedValue(new ApiError('Demasiados intentos. Espera un momento e intenta de nuevo.', 429))
    renderWithProviders(<NotificationDevicesView />)

    await userEvent.click(await screen.findByRole('button', { name: 'Enviar aviso de prueba a este equipo' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Espera un momento')
  })
})

describe('Dónde recibo avisos: estados', () => {
  it('canal apagado en el servidor: lo explica con calma, sin botones ni errores', async () => {
    pushApi.getPushConfig.mockResolvedValue({ enabled: false, publicKey: null })
    renderWithProviders(<NotificationDevicesView />)

    expect(await screen.findByText('Los avisos con Vigilia cerrada no están disponibles por ahora')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Activar avisos' })).not.toBeInTheDocument()
    expect(pushApi.listPushDevices).not.toHaveBeenCalled()
  })

  it('sin equipos y con permiso por pedir: ofrece activar este equipo', async () => {
    renderWithProviders(<NotificationDevicesView />)

    expect(await screen.findByRole('button', { name: 'Activar avisos' })).toBeInTheDocument()
    expect(screen.getByText('Todavía no tienes equipos con avisos activados.')).toBeInTheDocument()
  })

  it('con otros equipos pero sin activar este, ofrece activarlo sin esconder la lista', async () => {
    withDevices([PC], { thisActive: false })
    renderWithProviders(<NotificationDevicesView />)

    expect(await screen.findByText('Edge en Windows')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Activar avisos' })).toBeInTheDocument()
  })

  it('iPhone sin instalar: muestra la guía de instalación una sola vez, no pide permiso', async () => {
    platform.readPlatformEnv.mockReturnValue({ ...DESKTOP_ENV, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Safari/604.1', platform: 'iPhone', maxTouchPoints: 5 })
    renderWithProviders(<NotificationDevicesView />)

    expect(await screen.findAllByText('Toca el botón Compartir')).toHaveLength(1)
    expect(screen.getByText('Son tres toques y se hace una sola vez.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Activar avisos' })).not.toBeInTheDocument()
  })

  it('si falla la lista de equipos, lo dice y deja reintentar', async () => {
    pushApi.listPushDevices.mockRejectedValueOnce(new ApiError('boom', 500))
    pushApi.listPushDevices.mockResolvedValue([PC])
    client.getBrowserPermission.mockReturnValue('default')
    renderWithProviders(<NotificationDevicesView />)

    expect(await screen.findByText('No pudimos cargar tus equipos')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(await screen.findByText('Edge en Windows')).toBeInTheDocument()
  })

  it('no se pudo consultar la configuración: lo dice y deja reintentar', async () => {
    pushApi.getPushConfig.mockRejectedValueOnce(new Error('sin red'))
    pushApi.getPushConfig.mockRejectedValueOnce(new Error('sin red'))
    renderWithProviders(<NotificationDevicesView />)

    expect(await screen.findByText('No pudimos revisar tus equipos', undefined, { timeout: 4000 })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(await screen.findByRole('button', { name: 'Activar avisos' })).toBeInTheDocument()
  })

  it('mientras carga muestra un estado accesible', () => {
    pushApi.getPushConfig.mockReturnValue(new Promise(() => undefined))
    renderWithProviders(<NotificationDevicesView />)

    expect(screen.getByText('Cargando tus equipos')).toBeInTheDocument()
  })

  it('el texto de la pantalla no usa jerga técnica ni rayas largas', async () => {
    withDevices([THIS_DEVICE, PC, STALE])
    renderWithProviders(<NotificationDevicesView />)
    await screen.findByRole('region', { name: 'Equipos con avisos activados' })

    const text = document.body.textContent ?? ''
    expect(text).not.toMatch(/\bpush\b|\bpwa\b|service worker|suscripci|vapid/i)
    expect(text).not.toContain('—')
  })
})
