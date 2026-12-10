import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { INVITATION_STORAGE_KEY } from '@/helpers/pushInvitation'
import type { PushChannel, PushChannelStatus } from '@/hooks/usePushChannel'
import { renderWithProviders } from '@/test/renderWithProviders'
import { PushInvitation } from './PushInvitation'

// La espera real es de 30 s: aquí se acorta para no depender de relojes simulados (la hoja usa transiciones).
const TEST_DELAY_MS = 40
vi.mock('@/helpers/pushInvitation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/helpers/pushInvitation')>()),
  INVITATION_DELAY_MS: 40,
}))

const channelState = vi.hoisted(() => ({ value: null as unknown as PushChannel }))
vi.mock('@/hooks/usePushChannel', () => ({ usePushChannel: () => channelState.value }))

const auth = vi.hoisted(() => ({ user: { id: 'user-1' } as { id: string; onboardingCompletedAt?: string | null } | undefined }))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: auth.user }) }))

vi.mock('@/hooks/usePushDeviceActions', () => ({
  usePushDeviceActions: () => ({ sendTest: vi.fn(), testFeedback: null, remove: vi.fn(), removing: false, removingId: null, removeError: null }),
}))

function makeChannel(status: PushChannelStatus, overrides: Partial<PushChannel> = {}): PushChannel {
  return {
    status,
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

function seed(visits: number, extra: Record<string, number> = {}) {
  window.localStorage.setItem(INVITATION_STORAGE_KEY, JSON.stringify({ visits, dismissals: 0, snoozedUntil: 0, ...extra }))
}

/** Deja pasar la espera de la invitación (y un poco más). */
async function waitForInvitation(factor = 3) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, TEST_DELAY_MS * factor))
  })
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 450))
  })

const invitation = () => screen.queryByRole('dialog')

beforeEach(() => {
  window.localStorage.clear()
  // La apertura de esta sesión ya se cuenta en la prueba; la hoja inferior pide matchMedia.
  window.sessionStorage.setItem('vigilia-push-invitation-session', '1')
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('min-width'), addEventListener: () => undefined, removeEventListener: () => undefined }))
  auth.user = { id: 'user-1' }
  channelState.value = makeChannel('ready')
})

describe('PushInvitation: cuándo aparece', () => {
  it('nunca al cargar: espera unos segundos dentro de la app', async () => {
    seed(3)
    renderWithProviders(<PushInvitation />, { route: '/visits' })

    // Al montar no hay nada: la invitación espera su tiempo.
    expect(invitation()).toBeNull()

    await waitForInvitation()
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })

  it('no aparece en la primera apertura de la app', async () => {
    seed(1)
    renderWithProviders(<PushInvitation />, { route: '/visits' })

    await waitForInvitation()

    expect(invitation()).toBeNull()
  })

  it('con la invitación pospuesta ("Ahora no" reciente) no insiste', async () => {
    seed(5, { snoozedUntil: Date.now() + 5 * 24 * 60 * 60 * 1000, dismissals: 1 })
    renderWithProviders(<PushInvitation />, { route: '/visits' })

    await waitForInvitation()

    expect(invitation()).toBeNull()
  })

  it.each([
    ['active'],
    ['disabled'],
    ['unsupported'],
    ['loading'],
    ['unavailable'],
  ] as const)('con el canal en estado "%s" no hay nada que invitar', async (status) => {
    seed(5)
    channelState.value = makeChannel(status)
    renderWithProviders(<PushInvitation />, { route: '/visits' })

    await waitForInvitation()

    expect(invitation()).toBeNull()
  })

  it('sin sesión no aparece', async () => {
    seed(5)
    auth.user = undefined
    renderWithProviders(<PushInvitation />, { route: '/visits' })

    await waitForInvitation()

    expect(invitation()).toBeNull()
  })

  it.each([['/'], ['/auth/login'], ['/profile/notifications'], ['/profile/notifications/devices'], ['/welcome']])(
    'tampoco en %s (sin sesión, o ya hay una invitación en la propia pantalla)',
    async (route) => {
      seed(5)
      renderWithProviders(<PushInvitation />, { route })

      await waitForInvitation()

      expect(invitation()).toBeNull()
    },
  )

  it('mientras la configuración guiada esté pendiente no aparece en ninguna ruta: el asistente ya ofrece los avisos en su paso', async () => {
    seed(5)
    auth.user = { id: 'user-1', onboardingCompletedAt: null }
    renderWithProviders(<PushInvitation />, { route: '/resident' })

    await waitForInvitation()

    expect(invitation()).toBeNull()
  })

  it('con la configuración terminada sí aparece (la pendiente no deja huella)', async () => {
    seed(5)
    auth.user = { id: 'user-1', onboardingCompletedAt: '2026-12-09T10:00:00.000Z' }
    renderWithProviders(<PushInvitation />, { route: '/resident' })

    await waitForInvitation()

    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })

  it('si la persona descartó los avisos en el asistente ("Ahora no" registrado) no se le insiste al terminar', async () => {
    seed(5, { dismissals: 1, snoozedUntil: Date.now() + 14 * 24 * 60 * 60 * 1000 })
    auth.user = { id: 'user-1', onboardingCompletedAt: '2026-12-09T10:00:00.000Z' }
    renderWithProviders(<PushInvitation />, { route: '/resident' })

    await waitForInvitation()

    expect(invitation()).toBeNull()
  })

  it('si hay otro diálogo abierto (p. ej. una visita esperando respuesta), espera en vez de taparlo', async () => {
    seed(5)
    const other = document.createElement('div')
    other.setAttribute('role', 'dialog')
    document.body.appendChild(other)
    renderWithProviders(<PushInvitation />, { route: '/visits' })

    await waitForInvitation()
    expect(screen.queryByText('Recibe los avisos aunque tengas Vigilia cerrada')).not.toBeInTheDocument()

    other.remove()
    await waitForInvitation()
    expect(await screen.findByText('Recibe los avisos aunque tengas Vigilia cerrada')).toBeInTheDocument()
  })
})

describe('PushInvitation: recorrido', () => {
  async function openInvitation(channel = makeChannel('ready')) {
    seed(3)
    channelState.value = channel
    const view = renderWithProviders(<PushInvitation />, { route: '/visits' })
    await waitForInvitation()
    return { dialog: await screen.findByRole('dialog'), rerender: view.rerender }
  }

  it('muestra la invitación propia con ejemplos ANTES de cualquier permiso del sistema', async () => {
    const channel = makeChannel('ready')
    const { dialog } = await openInvitation(channel)

    expect(dialog).toHaveTextContent('Recibe los avisos aunque tengas Vigilia cerrada')
    expect(dialog).toHaveTextContent('Hay una visita esperando en la portería')
    expect(channel.activate).not.toHaveBeenCalled()
  })

  it('"Activar avisos" pide la activación recién con el gesto de la persona', async () => {
    const channel = makeChannel('ready')
    await openInvitation(channel)

    await userEvent.click(await screen.findByRole('button', { name: 'Activar avisos' }))

    expect(channel.activate).toHaveBeenCalledTimes(1)
  })

  it('"Ahora no" cierra la hoja y la pospone semanas (se guarda en este navegador)', async () => {
    await openInvitation()

    await userEvent.click(await screen.findByRole('button', { name: 'Ahora no' }))

    const stored = JSON.parse(window.localStorage.getItem(INVITATION_STORAGE_KEY) ?? '{}') as { dismissals: number; snoozedUntil: number }
    expect(stored.dismissals).toBe(1)
    expect(stored.snoozedUntil).toBeGreaterThan(Date.now() + 13 * 24 * 60 * 60 * 1000)
  })

  it('en iPhone sin instalar la invitación es la guía de instalación', async () => {
    const { dialog } = await openInvitation(makeChannel('ios-install', { platform: 'ios' }))

    expect(dialog).toHaveTextContent('En iPhone, Vigilia necesita estar en tu pantalla de inicio para avisarte')
    expect(dialog).toHaveTextContent('Toca el botón Compartir')
    expect(screen.queryByRole('button', { name: 'Activar avisos' })).not.toBeInTheDocument()
  })

  it('tras activar sigue abierta con la confirmación y "Listo" la cierra sin contar como rechazo', async () => {
    const device = { id: 'dev-1', label: 'Chrome en Android', createdAt: null, lastSeenAt: null, lastSuccessAt: null, current: true }
    const { rerender } = await openInvitation()

    // La activación terminó: el estado ya es "active", pero la confirmación sigue a la vista.
    channelState.value = makeChannel('active', { thisDevice: device, activation: { phase: 'done', message: null, device } })
    rerender(<PushInvitation />)

    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Listo. Este equipo recibirá tus avisos.')
    expect(await screen.findByRole('button', { name: 'Enviar un aviso de prueba' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Listo' }))

    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(JSON.parse(window.localStorage.getItem(INVITATION_STORAGE_KEY) ?? '{}')).toMatchObject({ dismissals: 0 })
  })

  it('si el estado cambia a uno donde ya no tiene sentido (p. ej. otro equipo lo activó), se retira sola', async () => {
    const { rerender } = await openInvitation()

    channelState.value = makeChannel('disabled')
    rerender(<PushInvitation />)

    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
