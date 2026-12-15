import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes, useLocation } from 'react-router-dom'
import { toast } from 'react-toastify'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CamerasStatusResponse } from '@/api/CameraAPI'
import { ApiError } from '@/helpers/httpErrors'
import {
  ALL_CAMERA_PERMISSIONS,
  CAMERA_ID,
  OTHER_CAMERA_ID,
  makeCamera,
  makeEntry,
  type PermissionsState,
} from '@/test/cameraFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { Camera } from '@/types/index'
import { CamerasSettingsView } from './CamerasSettingsView'

const cameraApi = vi.hoisted(() => ({
  listCameras: vi.fn(),
  getCamerasStatus: vi.fn(),
  getCameraHasSource: vi.fn(),
  getCameraSourceUrl: vi.fn(),
  createCamera: vi.fn(),
  updateCamera: vi.fn(),
  deleteCamera: vi.fn(),
  enableCameraLpr: vi.fn(),
  enableCameraGuardian: vi.fn(),
  registerCamera: vi.fn(),
}))
vi.mock('@/api/CameraAPI', () => cameraApi)

vi.mock('@/api/RoleAPI', () => ({ listRoles: async () => [{ id: '33333333-3333-4333-8333-333333333333', name: 'Administración' }] }))
vi.mock('@/api/OnboardingAPI', () => ({ listCondominiums: async () => [] }))
vi.mock('@/components/CameraPlayer', async () => await import('@/test/cameraPlayerMock'))
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }))

// Las hojas de configuración tienen sus propias pruebas: aquí solo importa que la vista las abra con la cámara correcta.
vi.mock('@/components/camera-settings/sheets', () => ({
  PlatesSheet: ({ camera, canEdit, open }: { camera: { name: string }; canEdit: boolean; open: boolean }) =>
    open ? <div data-testid="plates-sheet">{`Patentes de ${camera.name} (${canEdit ? 'edita' : 'lee'})`}</div> : null,
  GuardianSheet: ({
    camera,
    initialTool,
    open,
    faceModes,
    faceFunctionEnabled,
  }: {
    camera: { name: string }
    initialTool: string
    open: boolean
    faceModes: string[]
    faceFunctionEnabled?: boolean
  }) =>
    open ? (
      <div data-testid="guardian-sheet" data-face-modes={faceModes.join(',')} data-face-enabled={String(faceFunctionEnabled)}>
        {`Guardián de ${camera.name} (${initialTool})`}
      </div>
    ) : null,
}))

const biometricState = vi.hoisted(() => ({ data: undefined as { enabled: boolean } | undefined, enabledArg: false }))
vi.mock('@/hooks/useBiometrics', () => ({
  useBiometricState: (enabled: boolean) => {
    biometricState.enabledArg = enabled
    return { data: enabled ? biometricState.data : undefined }
  },
}))

const permissionsState = vi.hoisted<PermissionsState>(() => ({ permissions: [], isSuperAdmin: false }))
vi.mock('@/hooks/usePermissions', async () => {
  const { permissionsStub } = await import('@/test/cameraFixtures')
  return { usePermissions: () => permissionsStub(permissionsState) }
})

const mediaState = vi.hoisted(() => ({ isDesktop: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => mediaState.isDesktop }))

const PORTON = makeCamera({ enableLpr: true, lprSettings: { action: 'access' } })
const CERCO = makeCamera({ id: OTHER_CAMERA_ID, name: 'Cerco norte', location: 'Muro perimetral', mountPath: 'cerco-norte' })
const BODEGA = makeCamera({ id: '55555555-5555-4555-8555-555555555555', name: 'Bodega', location: 'Subterráneo', active: false })

const STATUS: CamerasStatusResponse = {
  system: { video: 'ok', plates: 'degraded', guardian: 'ok', platesStopped: 1, guardianStopped: 0 },
  cameras: [makeEntry({ state: 'working' }), makeEntry({ id: OTHER_CAMERA_ID, state: 'unregistered' })],
}

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="location">{location.search}</output>
}

function renderView(route = '/settings/cameras') {
  const view = renderWithProviders(
    <>
      <Routes>
        <Route path="/settings/cameras" element={<CamerasSettingsView />} />
      </Routes>
      <LocationProbe />
    </>,
    { route },
  )
  return { ...view, user: userEvent.setup() }
}

const search = () => screen.getByTestId('location').textContent

beforeEach(() => {
  vi.clearAllMocks()
  mediaState.isDesktop = true
  permissionsState.isSuperAdmin = false
  permissionsState.isLoading = false
  permissionsState.permissions = ALL_CAMERA_PERMISSIONS
  cameraApi.listCameras.mockResolvedValue([BODEGA, PORTON, CERCO])
  cameraApi.getCamerasStatus.mockResolvedValue(STATUS)
  cameraApi.getCameraHasSource.mockResolvedValue({ hasSource: true })
  cameraApi.updateCamera.mockResolvedValue(PORTON)
})

describe('CamerasSettingsView: lista', () => {
  it('muestra la cabecera con la ruta y el título "Cámaras"', async () => {
    renderView()
    expect(await screen.findByRole('heading', { level: 1, name: 'Cámaras' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Configuración' })).toHaveAttribute('href', '/settings')
  })

  it('lista las cámaras con las desactivadas al final y el estado de cada una', async () => {
    renderView()
    const list = within(await screen.findByRole('list', { name: 'Cámaras' }))
    const rows = list.getAllByRole('link')
    expect(rows.map((row) => within(row).getByText(/Portón principal|Cerco norte|Bodega/).textContent)).toEqual([
      'Portón principal',
      'Cerco norte',
      'Bodega',
    ])
    expect(within(rows[0]).getByText('Abre el portón')).toBeInTheDocument()
    expect(within(rows[0]).getByText('Funcionando')).toBeInTheDocument()
    expect(within(rows[1]).getByText('Sin registrar')).toBeInTheDocument()
    expect(within(rows[2]).getByText('Desactivada')).toBeInTheDocument()
  })

  it('la línea de salud dice cuántas cámaras hay y pinta solo lo que falla', async () => {
    renderView()
    expect(await screen.findByText('3 cámaras')).toBeInTheDocument()
    expect(screen.getByText('Lectura de patentes: 1 cámara detenida').closest('span')).toHaveClass('text-warning')
    expect(screen.getByText('Video funcionando').closest('span')).not.toHaveClass('text-warning')
  })

  it('la salud se refresca cada 30 s (refetchInterval) y la consulta es la del estado', async () => {
    const { queryClient } = renderView()
    await screen.findByText('3 cámaras')
    const state = queryClient.getQueryCache().find({ queryKey: ['cameras', 'status'] })
    expect((state?.observers[0].options as { refetchInterval?: number }).refetchInterval).toBe(30_000)
    expect((state?.observers[0].options as { refetchIntervalInBackground?: boolean }).refetchIntervalInBackground).toBe(false)
  })

  it('un fallo del estado no rompe la lista: queda sin la línea de salud', async () => {
    cameraApi.getCamerasStatus.mockRejectedValue(new Error('500'))
    renderView()
    expect(await screen.findByText('Portón principal')).toBeInTheDocument()
    expect(screen.getByText('3 cámaras')).toBeInTheDocument()
    expect(screen.queryByText(/Video funcionando/)).not.toBeInTheDocument()
  })

  it('el super administrador ve el condominio junto al lugar', async () => {
    permissionsState.isSuperAdmin = true
    cameraApi.listCameras.mockResolvedValue([makeCamera({ organizationName: 'San Lorenzo' })])
    renderView()
    expect(await screen.findByText('Acceso vehicular · San Lorenzo')).toBeInTheDocument()
  })

  it('sin selección en PC hay un recuadro "Elige una cámara para ver su detalle"', async () => {
    renderView()
    await screen.findByText('Portón principal')
    expect(screen.getByText('Elige una cámara para ver su detalle.')).toBeInTheDocument()
  })

  it('la lista y el panel van a su altura natural, cada uno con items-start', async () => {
    const { container } = renderView(`/settings/cameras?camera=${CAMERA_ID}`)
    await screen.findByRole('complementary', { name: 'Detalle de la cámara' })
    const layout = container.querySelector('.lg\\:items-start')
    expect(layout).toBeInTheDocument()
    const panelColumn = screen.getByRole('complementary').parentElement
    expect(panelColumn).toHaveClass('w-[440px]', 'lg:sticky', 'self-start')
  })
})

describe('CamerasSettingsView: búsqueda', () => {
  it('filtra por nombre o lugar sin tildes', async () => {
    const { user } = renderView()
    await screen.findByText('Portón principal')
    await user.type(screen.getByRole('searchbox', { name: 'Buscar por nombre o lugar' }), 'perimetral')

    const list = within(screen.getByRole('list', { name: 'Cámaras' }))
    expect(list.getAllByRole('link')).toHaveLength(1)
    expect(list.getByText('Cerco norte')).toBeInTheDocument()
  })

  it('sin resultados dice qué se buscó y se puede limpiar', async () => {
    const { user } = renderView()
    await screen.findByText('Portón principal')
    await user.type(screen.getByRole('searchbox', { name: 'Buscar por nombre o lugar' }), 'patio')

    expect(screen.getByText('Ninguna cámara coincide con "patio"')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Limpiar búsqueda' }))
    expect(await screen.findByText('Portón principal')).toBeInTheDocument()
  })
})

describe('CamerasSettingsView: estados de página', () => {
  it('muestra siluetas mientras carga', () => {
    cameraApi.listCameras.mockReturnValue(new Promise(() => undefined))
    renderView()
    expect(screen.getByText('Cargando cámaras').closest('[aria-busy]')).toHaveAttribute('aria-busy', 'true')
  })

  it('un fallo no se ve como "no hay cámaras": dice el error y reintenta', async () => {
    cameraApi.listCameras.mockRejectedValueOnce(new ApiError('boom', 500))
    const { user } = renderView()

    expect(await screen.findByText('No pudimos cargar las cámaras')).toBeInTheDocument()
    expect(screen.queryByText('Aún no hay cámaras')).not.toBeInTheDocument()

    cameraApi.listCameras.mockResolvedValue([PORTON])
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByText('Portón principal')).toBeInTheDocument()
  })

  it('sin cámaras ofrece agregar la primera', async () => {
    cameraApi.listCameras.mockResolvedValue([])
    const { user } = renderView()
    expect(await screen.findByText('Aún no hay cámaras')).toBeInTheDocument()
    const empty = screen.getByText('Aún no hay cámaras').closest('div') as HTMLElement
    await user.click(within(empty).getByRole('button', { name: 'Agregar cámara' }))
    expect(search()).toBe('?new=1')
  })

  it('sin cameras.create el vacío no ofrece botones', async () => {
    permissionsState.permissions = ['cameras.read', 'cameras.update']
    cameraApi.listCameras.mockResolvedValue([])
    renderView()
    await screen.findByText('Aún no hay cámaras')
    expect(screen.queryByRole('button', { name: 'Agregar cámara' })).not.toBeInTheDocument()
  })

  it('un enlace a una cámara que no existe dice "No encontramos esa cámara" y vuelve a la lista', async () => {
    const { user } = renderView('/settings/cameras?camera=99999999-9999-4999-8999-999999999999')
    expect(await screen.findByText('No encontramos esa cámara')).toBeInTheDocument()
    // La URL no queda colgada con el id que no existe.
    await waitFor(() => expect(search()).toBe(''))
    await user.click(screen.getByRole('button', { name: 'Ver todas' }))
    expect(screen.queryByText('No encontramos esa cámara')).not.toBeInTheDocument()
  })
})

describe('CamerasSettingsView: estado en la URL', () => {
  it('elegir una fila pone ?camera= y abre el panel; cerrar lo quita', async () => {
    const { user } = renderView()
    await user.click(await screen.findByRole('link', { name: /Portón principal/ }))

    expect(search()).toBe(`?camera=${CAMERA_ID}`)
    const panel = await screen.findByRole('complementary', { name: 'Detalle de la cámara' })
    expect(within(panel).getByRole('heading', { level: 2, name: 'Portón principal' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Cerrar detalle' }))
    expect(search()).toBe('')
    await waitFor(() => expect(screen.queryByRole('complementary')).not.toBeInTheDocument())
  })

  it('abre directo la cámara del enlace', async () => {
    renderView(`/settings/cameras?camera=${OTHER_CAMERA_ID}`)
    const panel = await screen.findByRole('complementary', { name: 'Detalle de la cámara' })
    expect(within(panel).getByRole('heading', { level: 2, name: 'Cerco norte' })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'Reconectar' })).toBeInTheDocument()
  })

  it('en celular el detalle es una página completa', async () => {
    mediaState.isDesktop = false
    renderView(`/settings/cameras?camera=${CAMERA_ID}`)
    const page = await screen.findByRole('dialog', { name: 'Detalle de la cámara' })
    expect(within(page).getByRole('button', { name: 'Volver' })).toBeInTheDocument()
  })

  it('?sheet=plates abre la hoja de Patentes con la cámara elegida y permiso de edición', async () => {
    renderView(`/settings/cameras?camera=${CAMERA_ID}&sheet=plates`)
    expect(await screen.findByTestId('plates-sheet')).toHaveTextContent('Patentes de Portón principal (edita)')
  })

  it('sin cameras.enable-ia la hoja de Patentes es de solo lectura', async () => {
    permissionsState.permissions = ['cameras.read', 'cameras.update']
    renderView(`/settings/cameras?camera=${CAMERA_ID}&sheet=plates`)
    expect(await screen.findByTestId('plates-sheet')).toHaveTextContent('(lee)')
  })

  it('?sheet=guardian y ?sheet=passage abren el Guardián con la herramienta correcta', async () => {
    const view = renderView(`/settings/cameras?camera=${CAMERA_ID}&sheet=guardian`)
    expect(await screen.findByTestId('guardian-sheet')).toHaveTextContent('Guardián de Portón principal (zones)')
    view.unmount()
    renderView(`/settings/cameras?camera=${CAMERA_ID}&sheet=passage`)
    expect(await screen.findByTestId('guardian-sheet')).toHaveTextContent('(passage-line)')
  })

  it('al Guardián le pasa los niveles de rostro que la persona puede poner', async () => {
    permissionsState.permissions = ['cameras.read', 'cameras.update']
    const first = renderView(`/settings/cameras?camera=${CAMERA_ID}&sheet=guardian`)
    expect(await screen.findByTestId('guardian-sheet')).toHaveAttribute('data-face-modes', '')
    first.unmount()

    permissionsState.permissions = ['cameras.read', 'cameras.update', 'cameras.enable-ia']
    const second = renderView(`/settings/cameras?camera=${CAMERA_ID}&sheet=guardian`)
    expect(await screen.findByTestId('guardian-sheet')).toHaveAttribute('data-face-modes', 'off,bestshot')
    expect(biometricState.enabledArg).toBe(false)
    second.unmount()

    permissionsState.permissions = ['cameras.read', 'cameras.update', 'cameras.enable-ia', 'biometrics.manage']
    renderView(`/settings/cameras?camera=${CAMERA_ID}&sheet=guardian`)
    expect(await screen.findByTestId('guardian-sheet')).toHaveAttribute('data-face-modes', 'off,bestshot,shadow')
  })

  it('no lee el estado de la función de rostro sin la hoja del Guardián abierta', async () => {
    permissionsState.permissions = ['cameras.read', 'cameras.update', 'cameras.enable-ia', 'biometrics.manage']
    biometricState.data = { enabled: false }
    renderView(`/settings/cameras?camera=${CAMERA_ID}`)
    await screen.findByRole('complementary', { name: 'Detalle de la cámara' })
    expect(biometricState.enabledArg).toBe(false)
  })

  it('con la función de rostro apagada se lo dice a la hoja del Guardián', async () => {
    permissionsState.permissions = ['cameras.read', 'cameras.update', 'cameras.enable-ia', 'biometrics.manage']
    biometricState.data = { enabled: false }
    renderView(`/settings/cameras?camera=${CAMERA_ID}&sheet=guardian`)
    expect(await screen.findByTestId('guardian-sheet')).toHaveAttribute('data-face-enabled', 'false')
    expect(biometricState.enabledArg).toBe(true)
  })

  it('"Configurar" del panel pone ?sheet= en la URL', async () => {
    const { user } = renderView(`/settings/cameras?camera=${CAMERA_ID}`)
    const panel = await screen.findByRole('complementary', { name: 'Detalle de la cámara' })
    await user.click(within(panel).getByRole('button', { name: /Dibujar la línea/ }))
    expect(search()).toBe(`?camera=${CAMERA_ID}&sheet=passage`)
  })

  it('un ?sheet= sin cámara no abre nada y se limpia', async () => {
    renderView('/settings/cameras?sheet=plates')
    await screen.findByText('Portón principal')
    expect(screen.queryByTestId('plates-sheet')).not.toBeInTheDocument()
    await waitFor(() => expect(search()).toBe(''))
  })

  it('un ?sheet= desconocido se limpia pero conserva la cámara', async () => {
    renderView(`/settings/cameras?camera=${CAMERA_ID}&sheet=otra`)
    await screen.findByRole('complementary', { name: 'Detalle de la cámara' })
    await waitFor(() => expect(search()).toBe(`?camera=${CAMERA_ID}`))
  })

  it('un ?edit= de una cámara que no existe avisa y se limpia, sin abrir el formulario', async () => {
    renderView('/settings/cameras?edit=99999999-9999-4999-8999-999999999999')
    await screen.findByText('Portón principal')
    await waitFor(() => expect(search()).toBe(''))
    expect(toast.info).toHaveBeenCalledWith('No encontramos esa cámara.')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('un ?edit= sin cameras.update se limpia', async () => {
    permissionsState.permissions = ['cameras.read']
    renderView(`/settings/cameras?edit=${CAMERA_ID}`)
    await screen.findByText('Portón principal')
    await waitFor(() => expect(search()).toBe(''))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('un ?camera= inexistente con ?sheet= limpia los dos', async () => {
    renderView('/settings/cameras?camera=99999999-9999-4999-8999-999999999999&sheet=guardian')
    await screen.findByText('No encontramos esa cámara')
    await waitFor(() => expect(search()).toBe(''))
  })

  it('mientras los permisos cargan no se limpia nada', async () => {
    permissionsState.isLoading = true
    renderView('/settings/cameras?new=1')
    await screen.findByText('Portón principal')
    expect(search()).toBe('?new=1')
  })

  it('?new=1 abre el formulario de agregar y "Agregar cámara" lo pone cada vez (ya no funciona un clic de cada dos)', async () => {
    const { user } = renderView()
    const header = await screen.findByRole('heading', { level: 1, name: 'Cámaras' })
    const add = within(header.closest('header') as HTMLElement).getByRole('button', { name: 'Agregar cámara' })

    await user.click(add)
    expect(search()).toBe('?new=1')
    expect(await screen.findByRole('dialog', { name: 'Agregar cámara' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(search()).toBe('')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Agregar cámara' })).not.toBeInTheDocument())

    await user.click(add)
    expect(search()).toBe('?new=1')
    expect(await screen.findByRole('dialog', { name: 'Agregar cámara' })).toBeInTheDocument()
  })

  it('?edit= abre el formulario de editar esa cámara', async () => {
    renderView(`/settings/cameras?camera=${CAMERA_ID}&edit=${CAMERA_ID}`)
    const dialog = await screen.findByRole('dialog', { name: 'Editar cámara' })
    expect(within(dialog).getByLabelText('Nombre')).toHaveValue('Portón principal')
  })

  it('"Editar" del panel pone ?edit= y guardar lo quita', async () => {
    const { user } = renderView(`/settings/cameras?camera=${CAMERA_ID}`)
    const panel = await screen.findByRole('complementary', { name: 'Detalle de la cámara' })
    await user.click(within(panel).getByRole('button', { name: 'Editar' }))
    expect(search()).toContain(`edit=${CAMERA_ID}`)

    const dialog = await screen.findByRole('dialog', { name: 'Editar cámara' })
    await user.type(within(dialog).getByLabelText('Nombre'), ' 2')
    await user.click(within(dialog).getByRole('button', { name: 'Guardar cambios' }))
    await waitFor(() => expect(search()).toBe(`?camera=${CAMERA_ID}`))
  })

  it('sin cameras.create ?new=1 no abre nada y no hay botón de agregar', async () => {
    permissionsState.permissions = ['cameras.read', 'cameras.update']
    renderView('/settings/cameras?new=1')
    await screen.findByText('Portón principal')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Agregar cámara' })).not.toBeInTheDocument()
    await waitFor(() => expect(search()).toBe(''))
  })

  it('eliminar desde el panel abre el diálogo y, al terminar, suelta la selección', async () => {
    cameraApi.deleteCamera.mockResolvedValue({})
    const { user } = renderView(`/settings/cameras?camera=${CAMERA_ID}`)
    const panel = await screen.findByRole('complementary', { name: 'Detalle de la cámara' })
    await user.click(within(panel).getByRole('button', { name: 'Eliminar' }))

    const dialog = await screen.findByRole('dialog', { name: '¿Eliminar "Portón principal"?' })
    await user.click(within(dialog).getByRole('button', { name: 'Eliminar' }))

    await waitFor(() => expect(cameraApi.deleteCamera).toHaveBeenCalledWith(CAMERA_ID))
    await waitFor(() => expect(search()).toBe(''))
  })
})

describe('CamerasSettingsView: datos de las cámaras', () => {
  it('cada fila usa el estado de su propia cámara', async () => {
    const cameras: Camera[] = [PORTON, CERCO]
    cameraApi.listCameras.mockResolvedValue(cameras)
    cameraApi.getCamerasStatus.mockResolvedValue({
      ...STATUS,
      cameras: [makeEntry({ state: 'idle' }), makeEntry({ id: OTHER_CAMERA_ID, state: 'degraded', plates: { enabled: true, worker: 'failed' } })],
    })
    renderView()
    const rows = within(await screen.findByRole('list', { name: 'Cámaras' })).getAllByRole('link')
    expect(within(rows[0]).getByText('En espera')).toBeInTheDocument()
    expect(within(rows[1]).getByText('Con fallas')).toBeInTheDocument()
  })
})
