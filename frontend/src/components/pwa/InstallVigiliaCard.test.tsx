import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlatformEnv } from '@/helpers/pushPlatform'
import { INSTALL_SNOOZE_KEY, InstallVigiliaCard } from './InstallVigiliaCard'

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

function setStandalone(value: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: value && query === '(display-mode: standalone)',
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
}

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  store.snapshot = { available: false, installed: false }
  platform.readPlatformEnv.mockReturnValue(DESKTOP_ENV)
  setStandalone(false)
})

describe('InstallVigiliaCard', () => {
  it('Android y computador: ofrece "Instalar Vigilia" y "Ahora no", y aclara que no es obligatorio', () => {
    store.snapshot = { available: true, installed: false }

    render(<InstallVigiliaCard />)

    expect(screen.getByRole('heading', { name: 'Instala Vigilia en este equipo' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Instalar Vigilia' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ahora no' })).toBeInTheDocument()
    expect(screen.getByText('No es obligatorio: los avisos llegan igual si no la instalas.')).toBeInTheDocument()
  })

  it('"Instalar Vigilia" abre el diálogo del navegador', async () => {
    store.snapshot = { available: true, installed: false }
    store.promptInstall.mockResolvedValue('accepted')
    render(<InstallVigiliaCard />)

    await userEvent.click(screen.getByRole('button', { name: 'Instalar Vigilia' }))

    expect(store.promptInstall).toHaveBeenCalledTimes(1)
  })

  it('si la persona lo rechaza en el diálogo del navegador, no queda un botón muerto: se le dice cómo hacerlo después', async () => {
    store.snapshot = { available: true, installed: false }
    store.promptInstall.mockImplementation(async () => {
      store.snapshot = { available: false, installed: false }
      return 'dismissed'
    })
    const { rerender } = render(<InstallVigiliaCard />)

    await userEvent.click(screen.getByRole('button', { name: 'Instalar Vigilia' }))
    rerender(<InstallVigiliaCard />)

    expect(await screen.findByText(/usa la opción “Instalar” del menú del navegador/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Instalar Vigilia' })).not.toBeInTheDocument()
  })

  it('"Ahora no" la oculta y no vuelve a aparecer en las próximas visitas', async () => {
    store.snapshot = { available: true, installed: false }
    const { unmount } = render(<InstallVigiliaCard />)

    await userEvent.click(screen.getByRole('button', { name: 'Ahora no' }))

    expect(screen.queryByRole('heading', { name: 'Instala Vigilia en este equipo' })).not.toBeInTheDocument()
    expect(window.localStorage.getItem(INSTALL_SNOOZE_KEY)).not.toBeNull()

    unmount()
    render(<InstallVigiliaCard />)
    expect(screen.queryByRole('heading', { name: 'Instala Vigilia en este equipo' })).not.toBeInTheDocument()
  })

  it('ya instalada (abierta como app): lo dice y no ofrece nada', () => {
    store.snapshot = { available: true, installed: false }
    setStandalone(true)

    render(<InstallVigiliaCard />)

    expect(screen.getByText('Vigilia está instalada en este equipo')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Instalar Vigilia' })).not.toBeInTheDocument()
  })

  it('el navegador avisó que se instaló (appinstalled): pasa a "instalada" sin recargar', () => {
    store.snapshot = { available: false, installed: true }

    render(<InstallVigiliaCard />)

    expect(screen.getByText('Vigilia está instalada en este equipo')).toBeInTheDocument()
  })

  it('iPhone: no hay botón de instalar, hay una guía de tres toques', () => {
    platform.readPlatformEnv.mockReturnValue(IPHONE_ENV)

    render(<InstallVigiliaCard />)

    expect(screen.getByText('En iPhone, Vigilia necesita estar en tu pantalla de inicio para avisarte')).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.queryByRole('button', { name: 'Instalar Vigilia' })).not.toBeInTheDocument()
  })

  it('iPhone con Vigilia ya en la pantalla de inicio: solo confirma que está instalada', () => {
    platform.readPlatformEnv.mockReturnValue({ ...IPHONE_ENV, standalone: true })
    setStandalone(true)

    render(<InstallVigiliaCard />)

    expect(screen.getByText('Vigilia está instalada en este equipo')).toBeInTheDocument()
    expect(screen.queryByText('Toca el botón Compartir')).not.toBeInTheDocument()
  })

  it('en un navegador que no sabe instalar (sin evento) no muestra nada', () => {
    const { container } = render(<InstallVigiliaCard />)

    expect(container).toBeEmptyDOMElement()
  })
})
