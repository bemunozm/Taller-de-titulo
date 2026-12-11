import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { CameraPlayerProps } from '@/components/CameraPlayer'
import { CAMERAS_STORAGE_KEYS } from '@/helpers/camerasPreferences'
import { accessUser, ADMIN_PERMISSIONS, CONCIERGE_PERMISSIONS } from '@/test/accessUsers'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { Camera } from '@/types/index'
import CamerasView from './CamerasView'

const listCamerasMock = vi.hoisted(() => vi.fn())
const authState = vi.hoisted(() => ({ user: undefined as unknown }))

vi.mock('@/api/CameraAPI', () => ({ listCameras: listCamerasMock }))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: authState.user }) }))
vi.mock('@/components/CameraPlayer', () => ({
  CameraPlayer: ({ name, cameraId, variant, quality, onExpand, unavailableReason }: CameraPlayerProps) => (
    <div
      data-testid="player"
      data-variant={variant}
      data-camera={cameraId}
      data-quality={quality ?? ''}
      data-unavailable={unavailableReason ?? ''}
    >
      <span>{name}</span>
      {onExpand ? (
        <button type="button" onClick={onExpand}>
          {`Ampliar ${name}`}
        </button>
      ) : null}
    </div>
  ),
}))

function makeCamera(index: number, overrides: Partial<Camera> = {}): Camera {
  return {
    id: `id-${index}`,
    name: `Cámara ${index}`,
    location: `Zona ${index}`,
    mountPath: `mount-${index}`,
    registeredInMediamtx: true,
    active: true,
    ...overrides,
  }
}

function makeCameras(count: number): Camera[] {
  return Array.from({ length: count }, (_, index) => makeCamera(index + 1))
}

const NAMED_CAMERAS: Camera[] = [
  makeCamera(1, { name: 'Acceso principal', location: 'Portón vehicular' }),
  makeCamera(2, { name: 'Quincho', location: 'Área común' }),
  makeCamera(3, { name: 'Piscina', location: 'Área común' }),
]

function stubMobileViewport() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
}

function selectedRow(): HTMLElement | undefined {
  return screen.queryAllByRole('button').find((button) => button.getAttribute('aria-current') === 'true')
}

beforeEach(() => {
  window.localStorage.clear()
  authState.user = accessUser('Conserje', CONCIERGE_PERMISSIONS)
  listCamerasMock.mockResolvedValue(NAMED_CAMERAS)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('CamerasView: estados de la página', () => {
  it('mientras carga muestra siluetas, no una lista vacía', async () => {
    listCamerasMock.mockReturnValue(new Promise(() => undefined))
    renderWithProviders(<CamerasView />)

    expect(await screen.findByText('Cargando cámaras…')).toBeInTheDocument()
    expect(screen.queryByText('Aún no hay cámaras')).not.toBeInTheDocument()
  })

  it('ante un error ofrece reintentar y recupera la lista', async () => {
    listCamerasMock.mockRejectedValueOnce(new Error('network'))
    renderWithProviders(<CamerasView />)

    expect(await screen.findByText('No pudimos cargar las cámaras')).toBeInTheDocument()
    expect(screen.queryByText('Aún no hay cámaras')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(await screen.findAllByTestId('player')).toHaveLength(1)
    expect(screen.queryByText('No pudimos cargar las cámaras')).not.toBeInTheDocument()
  })

  it('sin cámaras, la administración ve un acceso directo para agregarlas', async () => {
    listCamerasMock.mockResolvedValue([])
    authState.user = accessUser('Administrador', ADMIN_PERMISSIONS)
    renderWithProviders(<CamerasView />)

    expect(await screen.findByText('Aún no hay cámaras')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Agregar cámara' })).toHaveAttribute('href', '/settings/cameras')
  })

  it('sin cámaras, quien no gestiona cámaras lee que la administración no las ha habilitado', async () => {
    listCamerasMock.mockResolvedValue([])
    renderWithProviders(<CamerasView />)

    expect(await screen.findByText("La administración aún no ha habilitado cámaras.")).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Agregar cámara' })).not.toBeInTheDocument()
  })

  it('una búsqueda sin resultados lo dice y "Limpiar búsqueda" restaura la lista', async () => {
    renderWithProviders(<CamerasView />)
    await screen.findAllByTestId('player')

    await userEvent.type(screen.getByRole('searchbox', { name: 'Buscar cámara' }), 'zzz')

    expect(await screen.findByText('Ninguna cámara coincide con "zzz"')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Limpiar búsqueda' }))

    expect(await screen.findAllByTestId('player')).toHaveLength(1)
    expect(screen.getByRole('searchbox', { name: 'Buscar cámara' })).toHaveValue('')
    expect(window.localStorage.getItem(CAMERAS_STORAGE_KEYS.search)).toBe('')
  })
})

describe('CamerasView: barra de herramientas', () => {
  it('cuenta como en línea solo las activas y registradas', async () => {
    listCamerasMock.mockResolvedValue([
      makeCamera(1),
      makeCamera(2, { active: false }),
      makeCamera(3, { registeredInMediamtx: false }),
      makeCamera(4),
    ])
    renderWithProviders(<CamerasView />)

    expect(await screen.findByText('2 de 4 en línea')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Cámaras' })).toBeInTheDocument()
  })

  it('el selector de modo lo ve cualquiera que vea la vista, y recuerda la elección', async () => {
    const { unmount } = renderWithProviders(<CamerasView />)
    await screen.findAllByTestId('player')

    expect(screen.getByRole('button', { name: 'Una cámara' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(screen.getByRole('button', { name: 'Mosaico' }))

    expect(window.localStorage.getItem(CAMERAS_STORAGE_KEYS.mode)).toBe('mosaic')
    expect(screen.getAllByTestId('player').every((player) => player.dataset.variant === 'tile')).toBe(true)

    unmount()
    renderWithProviders(<CamerasView />)
    await screen.findAllByTestId('player')

    expect(screen.getByRole('button', { name: 'Mosaico' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('filtra por nombre o ubicación, sin distinguir tildes', async () => {
    renderWithProviders(<CamerasView />)
    await screen.findAllByTestId('player')

    await userEvent.type(screen.getByRole('searchbox', { name: 'Buscar cámara' }), 'area comun')

    await waitFor(() => expect(screen.getByRole('list').querySelectorAll('li')).toHaveLength(2))
  })
})

describe('CamerasView: una cámara', () => {
  it('muestra la primera cámara en grande y la marca en la lista', async () => {
    renderWithProviders(<CamerasView />)
    const player = await screen.findByTestId('player')

    expect(player).toHaveAttribute('data-variant', 'stage')
    expect(player).toHaveAttribute('data-camera', 'mount-1')
    expect(selectedRow()).toHaveAccessibleName(/Acceso principal/)
    expect(screen.getByText('Cámara 1 de 3')).toBeInTheDocument()
  })

  it('elegir una fila cambia la cámara', async () => {
    renderWithProviders(<CamerasView />)
    await screen.findByTestId('player')

    await userEvent.click(screen.getByRole('button', { name: /Quincho/ }))

    expect(screen.getByTestId('player')).toHaveAttribute('data-camera', 'mount-2')
    expect(selectedRow()).toHaveAccessibleName(/Quincho/)
  })

  it('las flechas del teclado cambian de cámara', async () => {
    renderWithProviders(<CamerasView />)
    await screen.findByTestId('player')

    fireEvent.keyDown(document.body, { key: 'ArrowRight' })
    expect(screen.getByTestId('player')).toHaveAttribute('data-camera', 'mount-2')

    fireEvent.keyDown(document.body, { key: 'ArrowLeft' })
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' })
    expect(screen.getByTestId('player')).toHaveAttribute('data-camera', 'mount-3')
  })

  it('las flechas se ignoran mientras se escribe en el buscador', async () => {
    renderWithProviders(<CamerasView />)
    await screen.findByTestId('player')

    const search = screen.getByRole('searchbox', { name: 'Buscar cámara' })
    await userEvent.click(search)
    await userEvent.keyboard('{ArrowRight}{ArrowRight}')

    expect(screen.getByTestId('player')).toHaveAttribute('data-camera', 'mount-1')
  })

  it('los botones laterales avanzan y retroceden', async () => {
    renderWithProviders(<CamerasView />)
    await screen.findByTestId('player')

    await userEvent.click(screen.getByRole('button', { name: 'Cámara siguiente' }))
    expect(screen.getByTestId('player')).toHaveAttribute('data-camera', 'mount-2')

    await userEvent.click(screen.getByRole('button', { name: 'Cámara anterior' }))
    expect(screen.getByTestId('player')).toHaveAttribute('data-camera', 'mount-1')
  })

  it('si la búsqueda deja fuera la cámara elegida, pasa a la primera del resultado', async () => {
    renderWithProviders(<CamerasView />)
    await screen.findByTestId('player')
    await userEvent.click(screen.getByRole('button', { name: /Quincho/ }))
    expect(screen.getByTestId('player')).toHaveAttribute('data-camera', 'mount-2')

    await userEvent.type(screen.getByRole('searchbox', { name: 'Buscar cámara' }), 'pisc')

    await waitFor(() => expect(screen.getByTestId('player')).toHaveAttribute('data-camera', 'mount-3'))
    expect(selectedRow()).toHaveAccessibleName(/Piscina/)
  })

  it('la cámara elegida se conserva por id aunque cambie su posición al filtrar', async () => {
    renderWithProviders(<CamerasView />)
    await screen.findByTestId('player')
    await userEvent.click(screen.getByRole('button', { name: /Piscina/ }))

    await userEvent.type(screen.getByRole('searchbox', { name: 'Buscar cámara' }), 'area')

    await waitFor(() => expect(screen.getByRole('list').querySelectorAll('li')).toHaveLength(2))
    expect(screen.getByTestId('player')).toHaveAttribute('data-camera', 'mount-3')
    expect(screen.getByText('Cámara 2 de 2')).toBeInTheDocument()
  })

  it('marca con texto, no solo con color, las cámaras desactivadas o sin conexión', async () => {
    listCamerasMock.mockResolvedValue([
      makeCamera(1),
      makeCamera(2, { name: 'Quincho', active: false }),
      makeCamera(3, { name: 'Bodega', registeredInMediamtx: false }),
    ])
    renderWithProviders(<CamerasView />)
    await screen.findByTestId('player')

    expect(within(screen.getByRole('button', { name: /Quincho/ })).getByText('Desactivada')).toBeInTheDocument()
    expect(within(screen.getByRole('button', { name: /Bodega/ })).getByText('Sin conexión')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /Quincho/ }))
    expect(screen.getByTestId('player')).toHaveAttribute('data-unavailable', 'inactive')
  })

  it('no escribe "undefined" cuando una cámara no tiene ubicación', async () => {
    listCamerasMock.mockResolvedValue([makeCamera(1, { location: undefined }), makeCamera(2)])
    renderWithProviders(<CamerasView />)
    await screen.findByTestId('player')

    expect(document.body.innerHTML).not.toContain('undefined')
  })
})

describe('CamerasView: mosaico', () => {
  beforeEach(() => {
    window.localStorage.setItem(CAMERAS_STORAGE_KEYS.mode, 'mosaic')
    listCamerasMock.mockResolvedValue(makeCameras(15))
  })

  it('monta todas las cámaras filtradas y no hay controles de paginación ni de tamaño de página', async () => {
    renderWithProviders(<CamerasView />)

    expect(await screen.findAllByTestId('player')).toHaveLength(15)
    expect(screen.queryByRole('button', { name: 'Página anterior' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Página siguiente' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Cámaras por página' })).not.toBeInTheDocument()
    expect(screen.queryByText(/d+ a d+ de d+/)).not.toBeInTheDocument()
    expect(
      screen.getByText('Clic en una cámara para verla en grande. Las cámaras fuera de pantalla se pausan solas.'),
    ).toBeInTheDocument()
  })

  it('al buscar, el mosaico muestra todas las que coinciden', async () => {
    renderWithProviders(<CamerasView />)
    await screen.findAllByTestId('player')

    await userEvent.type(screen.getByRole('searchbox', { name: 'Buscar cámara' }), 'Cámara 1')

    await waitFor(() => expect(screen.getAllByTestId('player')).toHaveLength(7))
  })

  it('pide el sub-stream solo para las cámaras que lo tienen y la principal para el resto', async () => {
    listCamerasMock.mockResolvedValue([
      makeCamera(1, { hasSubStream: true }),
      makeCamera(2, { hasSubStream: false }),
      makeCamera(3),
    ])
    renderWithProviders(<CamerasView />)

    const players = await screen.findAllByTestId('player')
    const qualityOf = (mount: string) => players.find((player) => player.dataset.camera === mount)?.dataset.quality

    expect(players.every((player) => player.dataset.variant === 'tile')).toBe(true)
    expect(qualityOf('mount-1')).toBe('sub')
    expect(qualityOf('mount-2')).toBe('main')
    expect(qualityOf('mount-3')).toBe('main')
  })

  it('al abrir una cámara con sub-stream desde el mosaico, la vista de una cámara pide la principal', async () => {
    listCamerasMock.mockResolvedValue([makeCamera(1, { hasSubStream: true }), makeCamera(2, { hasSubStream: true })])
    renderWithProviders(<CamerasView />)
    await screen.findAllByTestId('player')

    await userEvent.click(screen.getByRole('button', { name: 'Ampliar Cámara 2' }))

    const stage = screen.getByTestId('player')
    expect(stage).toHaveAttribute('data-variant', 'stage')
    expect(stage).toHaveAttribute('data-camera', 'mount-2')
    expect(stage).toHaveAttribute('data-quality', 'main')
  })

  it('un clic en un cuadro abre esa cámara en modo una cámara', async () => {
    renderWithProviders(<CamerasView />)
    await screen.findAllByTestId('player')

    await userEvent.click(screen.getByRole('button', { name: 'Ampliar Cámara 4' }))

    expect(screen.getByRole('button', { name: 'Una cámara' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('player')).toHaveAttribute('data-camera', 'mount-4')
    expect(selectedRow()).toHaveAccessibleName(/Cámara 4/)
    expect(window.localStorage.getItem(CAMERAS_STORAGE_KEYS.mode)).toBe('single')
  })
})

describe('CamerasView: una cámara en escritorio', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('la lista tiene el alto del video y scroll propio con muchas cámaras', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1400)
    vi.stubGlobal('innerHeight', 900)
    listCamerasMock.mockResolvedValue(makeCameras(40))
    renderWithProviders(<CamerasView />)
    await screen.findByTestId('player')

    const panel = screen.getByRole('heading', { name: 'Todas las cámaras' }).parentElement as HTMLElement
    const scroller = panel.querySelector('ul')?.parentElement as HTMLElement

    // 1400 - 340 (lista) - 20 (gap) = 1040 de ancho; 1040·9/16 = 585 de alto.
    expect(panel.style.height).toBe('585px')
    expect(scroller.className).toContain('overflow-y-auto')
    expect(scroller.className).toContain('min-h-0')
    expect(within(scroller).getAllByRole('button')).toHaveLength(40)
  })
})

describe('CamerasView: celular', () => {
  beforeEach(() => {
    stubMobileViewport()
  })

  it('el mosaico muestra todas las cámaras, sin paginar', async () => {
    window.localStorage.setItem(CAMERAS_STORAGE_KEYS.mode, 'mosaic')
    listCamerasMock.mockResolvedValue(makeCameras(15))
    renderWithProviders(<CamerasView />)

    expect(await screen.findAllByTestId('player')).toHaveLength(15)
    expect(screen.queryByRole('button', { name: 'Página siguiente' })).not.toBeInTheDocument()
    expect(screen.getByText('Toca una cámara para ampliarla.')).toBeInTheDocument()
  })

  it('con una cámara en grande, el buscador baja junto a la lista y no se duplica', async () => {
    renderWithProviders(<CamerasView />)
    await screen.findByTestId('player')

    expect(screen.getAllByRole('searchbox')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Capturar foto de Acceso principal' })).toBeInTheDocument()
    expect(screen.getByText('1 de 3')).toBeInTheDocument()
  })
})
