import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import type { PushChannel } from '@/hooks/usePushChannel'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { PushDevice } from '@/types/notificationSettings'
import { PushActivationContent } from './PushActivationContent'
import { getActivationTitle } from './pushActivationTitle'

const api = vi.hoisted(() => ({ removePushDevice: vi.fn(), sendPushDeviceTest: vi.fn(), PUSH_TEST_UNREGISTERED: 410 }))
vi.mock('@/api/PushAPI', () => api)
vi.mock('@/services/pushClient', () => ({ unsubscribeFromPush: vi.fn(async () => true) }))

const DEVICE: PushDevice = { id: 'dev-1', label: 'Chrome en Android', createdAt: null, lastSeenAt: null, lastSuccessAt: null, current: true }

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

beforeEach(() => {
  vi.clearAllMocks()
})

describe('PushActivationContent: invitación', () => {
  it('"Activar avisos" pide la activación (un toque, un llamado) y la hoja muestra ejemplos de lo que llegará', async () => {
    const channel = makeChannel()
    renderWithProviders(<PushActivationContent channel={channel} variant="sheet" onSkip={vi.fn()} />)

    expect(screen.getByText('Hay una visita esperando en la portería')).toBeInTheDocument()
    expect(screen.getByText('Llegó una visita')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Activar avisos' }))

    expect(channel.activate).toHaveBeenCalledTimes(1)
  })

  it('"Ahora no" llama a onSkip y no activa nada', async () => {
    const channel = makeChannel()
    const onSkip = vi.fn()
    renderWithProviders(<PushActivationContent channel={channel} variant="sheet" onSkip={onSkip} />)

    await userEvent.click(screen.getByRole('button', { name: 'Ahora no' }))

    expect(onSkip).toHaveBeenCalledTimes(1)
    expect(channel.activate).not.toHaveBeenCalled()
  })

  it('la versión compacta no lleva ejemplos ni "Ahora no" si nadie lo pide', () => {
    renderWithProviders(<PushActivationContent channel={makeChannel()} variant="card" />)

    expect(screen.queryByText('Llegó una visita')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ahora no' })).not.toBeInTheDocument()
  })

  it('mientras activa, el botón dice "Activando…" y no se puede tocar de nuevo', () => {
    renderWithProviders(
      <PushActivationContent channel={makeChannel({ activation: { phase: 'working', message: null, device: null } })} variant="card" />,
    )

    expect(screen.getByRole('button', { name: 'Activando…' })).toBeDisabled()
  })

  it('un error se muestra como alerta con "Reintentar"', async () => {
    const channel = makeChannel({
      activation: { phase: 'error', message: 'No pudimos activar los avisos en este equipo.', device: null },
    })
    renderWithProviders(<PushActivationContent channel={channel} variant="card" />)

    expect(screen.getByRole('alert')).toHaveTextContent('No pudimos activar los avisos en este equipo.')
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(channel.activate).toHaveBeenCalledTimes(1)
  })

  it('si cerró el diálogo del sistema sin elegir, se lo recuerda con calma', () => {
    renderWithProviders(
      <PushActivationContent
        channel={makeChannel({ activation: { phase: 'dismissed', message: 'No diste el permiso. Puedes activar los avisos cuando quieras.', device: null } })}
        variant="card"
      />,
    )

    expect(screen.getByRole('status')).toHaveTextContent('No diste el permiso')
    expect(screen.getByRole('button', { name: 'Activar avisos' })).toBeEnabled()
  })
})

describe('PushActivationContent: casos en que no se puede activar', () => {
  it('bloqueado en el navegador: pasos para permitirlo y "Ya los permití" vuelve a revisar', async () => {
    const channel = makeChannel({ status: 'blocked' })
    renderWithProviders(<PushActivationContent channel={channel} variant="sheet" onSkip={vi.fn()} />)

    expect(screen.getByText('Abre los ajustes del sitio')).toBeInTheDocument()
    expect(screen.getByText('Entra a Permisos')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Ya los permití' }))

    expect(channel.recheck).toHaveBeenCalledTimes(1)
    // Sigue bloqueado: se dice sin culpar a nadie.
    expect(await screen.findByText(/todavía están bloqueados/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Seguir sin avisos' })).toBeInTheDocument()
  })

  it('bloqueado en iPhone: los pasos son los de Ajustes del teléfono', () => {
    renderWithProviders(<PushActivationContent channel={makeChannel({ status: 'blocked', platform: 'ios' })} variant="card" />)

    expect(screen.getByText('Abre los Ajustes del iPhone')).toBeInTheDocument()
    expect(screen.queryByText('Abre los ajustes del sitio')).not.toBeInTheDocument()
  })

  it('iPhone sin instalar: guía de 3 pasos con el nombre real de la opción y la nota de mientras tanto', async () => {
    const onSkip = vi.fn()
    renderWithProviders(<PushActivationContent channel={makeChannel({ status: 'ios-install', platform: 'ios' })} variant="sheet" onSkip={onSkip} />)

    expect(screen.getByText('Toca el botón Compartir')).toBeInTheDocument()
    expect(screen.getByText('Elige “Agregar a inicio”')).toBeInTheDocument()
    expect(screen.getByText(/dice “Agregar a pantalla de inicio”/)).toBeInTheDocument()
    expect(screen.getByText('Abre Vigilia desde su icono')).toBeInTheDocument()
    expect(screen.getByText(/mientras tanto verás los avisos al abrir vigilia/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Activar avisos' })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Ahora no' }))
    expect(onSkip).toHaveBeenCalled()
  })

  it.each([
    ['ios-too-old', /iOS 16\.4/],
    ['insecure-context', /conexión segura/],
    ['no-browser-support', /otro navegador/],
  ] as const)('no compatible (%s): lo explica sin ofrecer activar', (reason, pattern) => {
    const channel = makeChannel({ status: 'unsupported', support: { status: 'unsupported', platform: 'desktop', standalone: false, reason } })
    renderWithProviders(<PushActivationContent channel={channel} variant="card" />)

    expect(screen.getByText(pattern)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Activar avisos' })).not.toBeInTheDocument()
  })

  it('no se pudo consultar al servidor: "Reintentar" vuelve a pedir la configuración', async () => {
    const channel = makeChannel({ status: 'unavailable' })
    renderWithProviders(<PushActivationContent channel={channel} variant="card" />)

    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(channel.retryConfig).toHaveBeenCalledTimes(1)
  })

  it('canal desactivado en el servidor: no ofrece nada ni muestra errores', () => {
    const { container } = renderWithProviders(<PushActivationContent channel={makeChannel({ status: 'disabled' })} variant="sheet" />)

    expect(container).toBeEmptyDOMElement()
  })

  it('mientras carga, avisa con un estado accesible', () => {
    renderWithProviders(<PushActivationContent channel={makeChannel({ status: 'loading' })} variant="card" />)

    expect(screen.getByRole('status')).toHaveTextContent(/revisando/i)
  })
})

const done = () =>
  makeChannel({
    status: 'active',
    thisDevice: DEVICE,
    activation: { phase: 'done', message: null, device: DEVICE },
  })

describe('PushActivationContent: confirmación', () => {
  it('tras activar ofrece un aviso de prueba, "Listo" y el camino a "Qué me avisan"', async () => {
    api.sendPushDeviceTest.mockResolvedValue(undefined)
    const onFinish = vi.fn()
    renderWithProviders(<PushActivationContent channel={done()} variant="sheet" onFinish={onFinish} />)

    await userEvent.click(screen.getByRole('button', { name: 'Enviar un aviso de prueba' }))

    expect(api.sendPushDeviceTest).toHaveBeenCalledWith('dev-1')
    expect(await screen.findByText(/debería llegar en unos segundos/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Qué me avisan' })).toHaveAttribute('href', '/profile/notifications')

    await userEvent.click(screen.getByRole('button', { name: 'Listo' }))
    expect(onFinish).toHaveBeenCalledTimes(1)
  })

  it('si la prueba falla, dice por qué (410: el equipo ya no recibe avisos)', async () => {
    api.sendPushDeviceTest.mockRejectedValue(new ApiError('Este equipo ya no recibe avisos. Actívalos de nuevo para volver a recibirlos.', 410))
    renderWithProviders(<PushActivationContent channel={done()} variant="sheet" />)

    await userEvent.click(screen.getByRole('button', { name: 'Enviar un aviso de prueba' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Este equipo ya no recibe avisos')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Enviar un aviso de prueba' })).toBeEnabled())
  })

  it('el equipo activo, sin confirmación, muestra el resumen y el enlace a "Dónde recibo avisos"', () => {
    renderWithProviders(
      <PushActivationContent channel={makeChannel({ status: 'active', thisDevice: DEVICE, devices: [DEVICE] })} variant="card" />,
    )

    expect(screen.getByRole('link', { name: 'Dónde recibo avisos' })).toHaveAttribute('href', '/profile/notifications/devices')
    expect(screen.getByRole('button', { name: 'Enviar un aviso de prueba' })).toBeInTheDocument()
  })
})

describe('getActivationTitle', () => {
  it('cada estado tiene su título, sin jerga técnica', () => {
    const titles = (['ready', 'blocked', 'ios-install', 'unsupported', 'unavailable', 'active', 'loading'] as const).map((status) =>
      getActivationTitle(makeChannel({ status })),
    )

    expect(titles).toEqual([
      'Recibe los avisos aunque tengas Vigilia cerrada',
      'Los avisos están bloqueados en este navegador',
      'En iPhone, Vigilia necesita estar en tu pantalla de inicio para avisarte',
      'Este equipo no puede recibir avisos con Vigilia cerrada',
      'No pudimos revisar los avisos con Vigilia cerrada',
      'Este equipo recibe tus avisos',
      'Avisos con Vigilia cerrada',
    ])
    titles.forEach((title) => expect(title).not.toMatch(/push|pwa|service worker|suscripci|vapid/i))
    expect(getActivationTitle(done())).toBe('Listo. Este equipo recibirá tus avisos.')
  })
})
