import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CameraStatusEntry } from '@/api/CameraAPI'
import { ApiError } from '@/helpers/httpErrors'
import { useCameraPermissions } from '@/hooks/useCameraPermissions'
import {
  ALL_CAMERA_PERMISSIONS,
  CAMERA_ID,
  PASSAGE_LINE,
  makeCamera,
  makeEntry,
  zoneOf,
  type PermissionsState,
} from '@/test/cameraFixtures'
import { QueryClient } from '@tanstack/react-query'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { Camera } from '@/types/index'
import { CameraPanel } from './CameraPanel'

const cameraApi = vi.hoisted(() => ({
  enableCameraLpr: vi.fn(),
  enableCameraGuardian: vi.fn(),
  registerCamera: vi.fn(),
  updateCamera: vi.fn(),
}))
vi.mock('@/api/CameraAPI', () => cameraApi)

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const permissionsState = vi.hoisted<PermissionsState>(() => ({ permissions: [], isSuperAdmin: false }))
vi.mock('@/hooks/usePermissions', async () => {
  const { permissionsStub: stub } = await import('@/test/cameraFixtures')
  return { usePermissions: () => stub(permissionsState) }
})

const mediaState = vi.hoisted(() => ({ isDesktop: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => mediaState.isDesktop }))

const handlers = { onClose: vi.fn(), onEdit: vi.fn(), onDelete: vi.fn(), onConfigure: vi.fn() }

function Harness({ camera, entry }: { camera: Camera; entry?: CameraStatusEntry }) {
  const permissions = useCameraPermissions()
  return <CameraPanel camera={camera} entry={entry} permissions={permissions} {...handlers} />
}

/** Cliente que conserva la caché sin observadores, para mirar el interruptor optimista. */
function cachingClient(cameras: Camera[]): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } })
  client.setQueryData(['cameras'], cameras)
  return client
}

function renderPanel(camera: Camera = makeCamera(), entry: CameraStatusEntry | undefined = makeEntry(), queryClient?: QueryClient) {
  const view = renderWithProviders(<Harness camera={camera} entry={entry} />, { queryClient })
  return { ...view, user: userEvent.setup() }
}

const panel = () => screen.getByRole('complementary', { name: 'Detalle de la cámara' })

beforeEach(() => {
  vi.clearAllMocks()
  mediaState.isDesktop = true
  permissionsState.isSuperAdmin = false
  permissionsState.permissions = ALL_CAMERA_PERMISSIONS
  cameraApi.enableCameraLpr.mockResolvedValue({ id: CAMERA_ID, name: 'Portón principal', enableLpr: true })
  cameraApi.enableCameraGuardian.mockResolvedValue({ id: CAMERA_ID, name: 'Portón principal', enableGuardian: true })
  cameraApi.registerCamera.mockResolvedValue({ registered: true })
  cameraApi.updateCamera.mockResolvedValue(makeCamera())
})

describe('CameraPanel: contenido', () => {
  it('una sola superficie: nombre, lugar, estado, "Ver en vivo" y las tres funciones', () => {
    renderPanel(makeCamera(), makeEntry({ state: 'working', plates: { enabled: true, worker: 'running' } }))
    const root = within(panel())
    expect(root.getByRole('heading', { level: 2, name: 'Portón principal' })).toBeInTheDocument()
    expect(root.getByText('Acceso vehicular')).toBeInTheDocument()
    expect(root.getByText('Funcionando')).toBeInTheDocument()
    expect(root.getByRole('link', { name: /Ver en vivo/ })).toHaveAttribute('href', '/cameras')
    expect(root.getByRole('heading', { name: 'Patentes' })).toBeInTheDocument()
    expect(root.getByRole('heading', { name: 'Guardián' })).toBeInTheDocument()
    expect(root.getByRole('heading', { name: 'Conteo de personas' })).toBeInTheDocument()
  })

  it('las frases salen de la configuración real de la cámara', () => {
    renderPanel(
      makeCamera({
        enableLpr: true,
        lprSettings: { action: 'access', direction: 'entry' },
        enableGuardian: true,
        guardianZones: [zoneOf('intrusion'), zoneOf('intrusion'), zoneOf('gate-safety')],
        guardianPassageLine: PASSAGE_LINE,
      }),
    )
    const root = within(panel())
    expect(root.getByText('Abre el portón a los vehículos autorizados que entran.')).toBeInTheDocument()
    expect(root.getByText('2 zonas de alerta y 1 que protege el portón.')).toBeInTheDocument()
    expect(root.getByText('Cuenta quién entra y quién sale por la línea.')).toBeInTheDocument()
    expect(root.queryByRole('button', { name: /Dibujar la línea/ })).not.toBeInTheDocument()
  })

  it('los avisos del Guardián: sin zonas y zona de portón con el Guardián apagado', () => {
    const view = renderPanel(makeCamera({ enableGuardian: true }))
    expect(within(panel()).getByText('Falta dibujar al menos una zona.')).toBeInTheDocument()
    view.unmount()
    renderPanel(makeCamera({ enableGuardian: false, guardianZones: [zoneOf('gate-safety')] }))
    expect(within(panel()).getByText('Enciéndelo para que el portón espere a las personas.')).toBeInTheDocument()
  })

  it('línea de paso con el Guardián apagado avisa que no contará', () => {
    renderPanel(makeCamera({ enableGuardian: false, guardianPassageLine: PASSAGE_LINE }))
    expect(within(panel()).getByText('Enciende el Guardián para que cuente.')).toBeInTheDocument()
  })

  it('"Configurar" abre cada hoja: Patentes, Guardián y la línea de paso', async () => {
    const { user } = renderPanel()
    const root = within(panel())
    const links = root.getAllByRole('button', { name: /Configurar|Dibujar la línea/ })
    // El enlace va en la misma línea que el título de cada función.
    expect(links[0].parentElement).toContainElement(root.getByRole('heading', { name: 'Patentes' }))
    expect(links.map((link) => link.textContent)).toEqual(['Configurar', 'Configurar', 'Dibujar la línea'])
    await user.click(links[0])
    await user.click(links[1])
    await user.click(links[2])
    expect(handlers.onConfigure.mock.calls.map(([kind]) => kind)).toEqual(['plates', 'guardian', 'passage'])
  })

  it('con línea guardada el enlace de conteo dice "Configurar"', () => {
    renderPanel(makeCamera({ guardianPassageLine: PASSAGE_LINE }))
    expect(within(panel()).getAllByRole('button', { name: 'Configurar' })).toHaveLength(3)
  })

  it('el botón de cerrar llama a onClose', async () => {
    const { user } = renderPanel()
    await user.click(screen.getByRole('button', { name: 'Cerrar detalle' }))
    expect(handlers.onClose).toHaveBeenCalledTimes(1)
  })

  it('el super administrador ve el condominio', () => {
    permissionsState.isSuperAdmin = true
    renderPanel(makeCamera({ organizationName: 'Condominio San Lorenzo' }))
    expect(within(panel()).getByText('Acceso vehicular · Condominio San Lorenzo')).toBeInTheDocument()
  })
})

describe('CameraPanel: permisos', () => {
  it('con todos los permisos hay interruptores y el pie completo', () => {
    renderPanel()
    const root = within(panel())
    expect(root.getByRole('switch', { name: 'Patentes' })).toBeInTheDocument()
    expect(root.getByRole('switch', { name: 'Guardián' })).toBeInTheDocument()
    expect(root.getByRole('button', { name: 'Eliminar' })).toBeInTheDocument()
    expect(root.getByRole('button', { name: 'Desactivar' })).toBeInTheDocument()
    expect(root.getByRole('button', { name: 'Editar' })).toBeInTheDocument()
  })

  it('sin cameras.enable-ia no hay interruptores: estado en texto y "Ver configuración"', () => {
    permissionsState.permissions = ['cameras.read', 'cameras.update', 'cameras.delete']
    renderPanel(makeCamera({ enableLpr: true }))
    const root = within(panel())
    expect(root.queryByRole('switch')).not.toBeInTheDocument()
    expect(root.getByText('Encendido')).toBeInTheDocument()
    expect(root.getByText('Apagado')).toBeInTheDocument()
    expect(root.getByRole('button', { name: 'Ver configuración' })).toBeInTheDocument()
  })

  it('sin cameras.delete no hay "Eliminar"', () => {
    permissionsState.permissions = ['cameras.read', 'cameras.update']
    renderPanel()
    expect(within(panel()).queryByRole('button', { name: 'Eliminar' })).not.toBeInTheDocument()
    expect(within(panel()).getByRole('button', { name: 'Editar' })).toBeInTheDocument()
  })

  it('sin cameras.update no hay Editar, Desactivar ni Reconectar', () => {
    permissionsState.permissions = ['cameras.read', 'cameras.delete']
    renderPanel(makeCamera(), makeEntry({ state: 'unregistered' }))
    const root = within(panel())
    expect(root.queryByRole('button', { name: 'Editar' })).not.toBeInTheDocument()
    expect(root.queryByRole('button', { name: 'Desactivar' })).not.toBeInTheDocument()
    expect(root.queryByRole('button', { name: 'Reconectar' })).not.toBeInTheDocument()
    expect(root.getByRole('button', { name: 'Eliminar' })).toBeInTheDocument()
  })

  it('sin permisos de edición ni de borrado no hay pie', () => {
    permissionsState.permissions = ['cameras.read']
    renderPanel()
    const root = within(panel())
    expect(root.queryByRole('button', { name: /Eliminar|Editar|Desactivar|Activar/ })).not.toBeInTheDocument()
  })
})

describe('CameraPanel: interruptores', () => {
  it('encender Patentes llama al servidor y la lista cambia antes de que responda', async () => {
    cameraApi.enableCameraLpr.mockReturnValue(new Promise(() => undefined))
    const camera = makeCamera({ enableLpr: false })
    const client = cachingClient([camera])
    const { user } = renderPanel(camera, makeEntry(), client)

    await user.click(within(panel()).getByRole('switch', { name: 'Patentes' }))

    await waitFor(() => expect(cameraApi.enableCameraLpr).toHaveBeenCalledWith(CAMERA_ID, true))
    expect(client.getQueryData<Camera[]>(['cameras'])?.[0].enableLpr).toBe(true)
  })

  it('el interruptor vuelve atrás si el servidor lo rechaza, diciendo por qué (403 incluido)', async () => {
    cameraApi.enableCameraGuardian.mockRejectedValue(new ApiError('No tienes permiso para encender, apagar ni cambiar el análisis de la cámara.', 403))
    const camera = makeCamera({ enableGuardian: false })
    const client = cachingClient([camera])
    const { user } = renderPanel(camera, makeEntry(), client)

    await user.click(within(panel()).getByRole('switch', { name: 'Guardián' }))

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith('No tienes permiso para encender, apagar ni cambiar el análisis de la cámara.'),
    )
    expect(client.getQueryData<Camera[]>(['cameras'])?.[0].enableGuardian).toBe(false)
  })

  it('durante la respuesta el interruptor queda deshabilitado y ocupado', async () => {
    let finish: (value: unknown) => void = () => undefined
    cameraApi.enableCameraGuardian.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const { user } = renderPanel(makeCamera())

    await user.click(within(panel()).getByRole('switch', { name: 'Guardián' }))

    const toggle = within(panel()).getByRole('switch', { name: 'Guardián' })
    await waitFor(() => expect(toggle).toBeDisabled())
    expect(toggle).toHaveAttribute('aria-busy', 'true')
    finish({ id: CAMERA_ID, name: 'x', enableGuardian: true })
    await waitFor(() => expect(within(panel()).getByRole('switch', { name: 'Guardián' })).not.toBeDisabled())
  })

  it('apagar Patentes cuando abre el portón pide confirmación en línea', async () => {
    const camera = makeCamera({ enableLpr: true, lprSettings: { action: 'access' } })
    const { user } = renderPanel(camera)

    await user.click(within(panel()).getByRole('switch', { name: 'Patentes' }))
    expect(cameraApi.enableCameraLpr).not.toHaveBeenCalled()
    expect(within(panel()).getByText('Si la apagas, esta cámara deja de abrir el portón.')).toBeInTheDocument()

    await user.click(within(panel()).getByRole('button', { name: 'Cancelar' }))
    expect(cameraApi.enableCameraLpr).not.toHaveBeenCalled()
    expect(within(panel()).queryByText('Si la apagas, esta cámara deja de abrir el portón.')).not.toBeInTheDocument()

    await user.click(within(panel()).getByRole('switch', { name: 'Patentes' }))
    await user.click(within(panel()).getByRole('button', { name: 'Apagar Patentes' }))
    await waitFor(() => expect(cameraApi.enableCameraLpr).toHaveBeenCalledWith(CAMERA_ID, false))
  })

  it('apagar el Guardián con una zona que protege el portón pide confirmación en línea', async () => {
    const camera = makeCamera({ enableGuardian: true, guardianZones: [zoneOf('intrusion'), zoneOf('gate-safety')] })
    const { user } = renderPanel(camera)

    await user.click(within(panel()).getByRole('switch', { name: 'Guardián' }))
    expect(cameraApi.enableCameraGuardian).not.toHaveBeenCalled()
    expect(within(panel()).getByText('El portón dejará de esperar a las personas.')).toBeInTheDocument()

    await user.click(within(panel()).getByRole('button', { name: 'Cancelar' }))
    expect(cameraApi.enableCameraGuardian).not.toHaveBeenCalled()
    expect(within(panel()).queryByText('El portón dejará de esperar a las personas.')).not.toBeInTheDocument()

    await user.click(within(panel()).getByRole('switch', { name: 'Guardián' }))
    await user.click(within(panel()).getByRole('button', { name: 'Apagar Guardián' }))
    await waitFor(() => expect(cameraApi.enableCameraGuardian).toHaveBeenCalledWith(CAMERA_ID, false))
  })

  it('apagar el Guardián sin zona que proteja el portón no pregunta, y encenderlo tampoco', async () => {
    const { user, unmount } = renderPanel(makeCamera({ enableGuardian: true, guardianZones: [zoneOf('intrusion')] }))
    await user.click(within(panel()).getByRole('switch', { name: 'Guardián' }))
    await waitFor(() => expect(cameraApi.enableCameraGuardian).toHaveBeenCalledWith(CAMERA_ID, false))
    unmount()

    cameraApi.enableCameraGuardian.mockClear()
    const second = renderPanel(makeCamera({ enableGuardian: false, guardianZones: [zoneOf('gate-safety')] }))
    await second.user.click(within(panel()).getByRole('switch', { name: 'Guardián' }))
    await waitFor(() => expect(cameraApi.enableCameraGuardian).toHaveBeenCalledWith(CAMERA_ID, true))
  })

  it('apagar Patentes en solo registrar no pregunta', async () => {
    const { user } = renderPanel(makeCamera({ enableLpr: true, lprSettings: { action: 'register' } }))
    await user.click(within(panel()).getByRole('switch', { name: 'Patentes' }))
    await waitFor(() => expect(cameraApi.enableCameraLpr).toHaveBeenCalledWith(CAMERA_ID, false))
  })

  it('con la cámara desactivada los interruptores no se pueden usar', () => {
    renderPanel(makeCamera({ active: false }), makeEntry({ state: 'disabled' }))
    expect(within(panel()).getByRole('switch', { name: 'Patentes' })).toBeDisabled()
    expect(within(panel()).getByRole('switch', { name: 'Guardián' })).toBeDisabled()
    expect(within(panel()).getByText(/Está desactivada: no transmite ni analiza/)).toBeInTheDocument()
    expect(within(panel()).queryByRole('link', { name: /Ver en vivo/ })).not.toBeInTheDocument()
  })

  it('el interruptor refleja aria-checked según la cámara', () => {
    renderPanel(makeCamera({ enableLpr: true, enableGuardian: false }))
    expect(within(panel()).getByRole('switch', { name: 'Patentes' })).toBeChecked()
    expect(within(panel()).getByRole('switch', { name: 'Guardián' })).not.toBeChecked()
  })
})

describe('CameraPanel: estados y Reconectar', () => {
  it('con fallas dice qué función está detenida y no ofrece reconectar', () => {
    renderPanel(
      makeCamera({ enableLpr: true }),
      makeEntry({ state: 'degraded', plates: { enabled: true, worker: 'failed' } }),
    )
    const root = within(panel())
    expect(root.getAllByText('Con fallas').length).toBeGreaterThan(0)
    expect(root.getByText('La lectura de patentes está detenida. Si sigue así, avisa a soporte.')).toBeInTheDocument()
    expect(root.queryByRole('button', { name: 'Reconectar' })).not.toBeInTheDocument()
  })

  it('sin registrar: explica y reconecta; si funciona lo celebra y refresca', async () => {
    const { user, queryClient } = renderPanel(makeCamera(), makeEntry({ state: 'unregistered' }))
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    await user.click(within(panel()).getByRole('button', { name: 'Reconectar' }))

    await waitFor(() => expect(cameraApi.registerCamera).toHaveBeenCalledWith(CAMERA_ID))
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Cámara reconectada.'))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['cameras'] })
    expect(within(panel()).queryByRole('alert')).not.toBeInTheDocument()
  })

  it('reconectar dice la verdad cuando el servidor responde registered: false', async () => {
    cameraApi.registerCamera.mockResolvedValue({ registered: false, reason: 'La cámara no responde' })
    const { user } = renderPanel(makeCamera(), makeEntry({ state: 'unregistered' }))

    await user.click(within(panel()).getByRole('button', { name: 'Reconectar' }))

    const alert = await within(panel()).findByRole('alert')
    expect(alert).toHaveTextContent('No pudimos reconectarla. Revisa la dirección de video y vuelve a intentarlo.')
    expect(alert).toHaveTextContent('La cámara no responde')
    expect(toastMock.success).not.toHaveBeenCalled()
  })

  it('reconectar también informa un error de red', async () => {
    cameraApi.registerCamera.mockRejectedValue(new ApiError('La cámara no tiene dirección de video', 500))
    const { user } = renderPanel(makeCamera(), makeEntry({ state: 'unregistered' }))
    await user.click(within(panel()).getByRole('button', { name: 'Reconectar' }))
    expect(await within(panel()).findByRole('alert')).toHaveTextContent('La cámara no tiene dirección de video')
  })

  it('reconectar una cámara que el servidor ya considera desactivada muestra su motivo', async () => {
    cameraApi.registerCamera.mockResolvedValue({ registered: false, reason: 'La cámara está desactivada. Actívala para reconectarla.' })
    const { user } = renderPanel(makeCamera(), makeEntry({ state: 'unregistered' }))

    await user.click(within(panel()).getByRole('button', { name: 'Reconectar' }))

    expect(await within(panel()).findByRole('alert')).toHaveTextContent('La cámara está desactivada. Actívala para reconectarla.')
  })

  it('una cámara desactivada no ofrece Reconectar aunque el estado venga como sin registrar', () => {
    renderPanel(makeCamera({ active: false }), makeEntry({ state: 'unregistered' }))
    expect(within(panel()).queryByRole('button', { name: 'Reconectar' })).not.toBeInTheDocument()
    expect(within(panel()).getByRole('button', { name: 'Activar' })).toBeInTheDocument()
  })

  it('mientras reconecta el botón se bloquea', async () => {
    cameraApi.registerCamera.mockReturnValue(new Promise(() => undefined))
    const { user } = renderPanel(makeCamera(), makeEntry({ state: 'unregistered' }))
    await user.click(within(panel()).getByRole('button', { name: 'Reconectar' }))
    expect(await within(panel()).findByRole('button', { name: 'Reconectando…' })).toBeDisabled()
  })
})

describe('CameraPanel: pie', () => {
  it('Editar y Eliminar llaman a sus manejadores con la cámara', async () => {
    const camera = makeCamera()
    const { user } = renderPanel(camera)
    await user.click(within(panel()).getByRole('button', { name: 'Editar' }))
    await user.click(within(panel()).getByRole('button', { name: 'Eliminar' }))
    expect(handlers.onEdit).toHaveBeenCalledWith(camera)
    expect(handlers.onDelete).toHaveBeenCalledWith(camera)
  })

  it('Desactivar pide un segundo toque y luego envía active: false', async () => {
    const { user } = renderPanel()
    await user.click(within(panel()).getByRole('button', { name: 'Desactivar' }))
    expect(cameraApi.updateCamera).not.toHaveBeenCalled()
    await user.click(within(panel()).getByRole('button', { name: 'Toca de nuevo para desactivar' }))
    await waitFor(() => expect(cameraApi.updateCamera).toHaveBeenCalledWith(CAMERA_ID, { active: false }))
    expect(toastMock.success).toHaveBeenCalledWith('Cámara desactivada.')
  })

  it('desactivada: "Activar" es la acción principal y envía active: true', async () => {
    const { user } = renderPanel(makeCamera({ active: false }), makeEntry({ state: 'disabled' }))
    expect(within(panel()).queryByRole('button', { name: 'Desactivar' })).not.toBeInTheDocument()
    await user.click(within(panel()).getByRole('button', { name: 'Activar' }))
    await waitFor(() => expect(cameraApi.updateCamera).toHaveBeenCalledWith(CAMERA_ID, { active: true }))
    expect(toastMock.success).toHaveBeenCalledWith('Cámara activada.')
  })

  it('reactivar con un 403 deja la cámara como estaba y muestra el mensaje del servidor junto a Activar', async () => {
    const message = 'No tienes permiso para reactivar una cámara con análisis encendido.'
    cameraApi.updateCamera.mockRejectedValue(new ApiError(message, 403))
    const { user } = renderPanel(makeCamera({ active: false, enableLpr: true }), makeEntry({ state: 'disabled' }))

    await user.click(within(panel()).getByRole('button', { name: 'Activar' }))

    const alert = await within(panel()).findByRole('alert')
    expect(alert).toHaveTextContent(message)
    // Sigue desactivada y se puede reintentar.
    expect(within(panel()).getByRole('button', { name: 'Activar' })).toBeEnabled()
    expect(within(panel()).getByText(/Está desactivada/)).toBeInTheDocument()
    expect(toastMock.success).not.toHaveBeenCalled()
  })

  it('el mensaje de activar se ve también en la barra del celular', async () => {
    mediaState.isDesktop = false
    cameraApi.updateCamera.mockRejectedValue(new ApiError('Sin permiso de análisis', 403))
    const { user } = renderPanel(makeCamera({ active: false }), makeEntry({ state: 'disabled' }))
    await user.click(screen.getByRole('button', { name: 'Activar' }))
    expect(await screen.findByText('Sin permiso de análisis')).toBeInTheDocument()
  })

  it('un fallo al desactivar sí va en un aviso', async () => {
    cameraApi.updateCamera.mockRejectedValue(new ApiError('No se pudo', 500))
    const { user } = renderPanel()
    await user.click(within(panel()).getByRole('button', { name: 'Desactivar' }))
    await user.click(within(panel()).getByRole('button', { name: 'Toca de nuevo para desactivar' }))
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('No se pudo'))
  })

  it('un fallo al activar queda escrito junto al botón', async () => {
    cameraApi.updateCamera.mockRejectedValue(new ApiError('No se pudo', 500))
    const { user } = renderPanel(makeCamera({ active: false }), makeEntry({ state: 'disabled' }))
    await user.click(within(panel()).getByRole('button', { name: 'Activar' }))
    expect(await within(panel()).findByRole('alert')).toHaveTextContent('No se pudo')
  })
})

describe('CameraPanel: celular', () => {
  it('es una página completa con "Volver" y las acciones fijas abajo', async () => {
    mediaState.isDesktop = false
    const { user } = renderPanel()
    const page = screen.getByRole('dialog', { name: 'Detalle de la cámara' })
    expect(within(page).getByRole('button', { name: 'Volver' })).toBeInTheDocument()
    expect(within(page).getByRole('button', { name: 'Eliminar la cámara' })).toBeInTheDocument()
    expect(within(page).getByRole('button', { name: 'Editar' })).toBeInTheDocument()
    await user.click(within(page).getByRole('button', { name: 'Volver' }))
    expect(handlers.onClose).toHaveBeenCalled()
  })
})
