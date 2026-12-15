import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { SOURCE_MASK } from '@/helpers/cameraForm'
import {
  ALL_CAMERA_PERMISSIONS,
  CAMERA_ID,
  ROLE_ADMIN,
  ROLE_PORTERIA,
  makeCamera,
  type PermissionsState,
} from '@/test/cameraFixtures'
import { playerMock } from '@/test/playerMock'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { Camera, CondominiumOption } from '@/types/index'
import { CameraFormSheet, type CameraFormTarget } from './CameraFormSheet'

const cameraApi = vi.hoisted(() => ({
  createCamera: vi.fn(),
  updateCamera: vi.fn(),
  getCameraHasSource: vi.fn(),
  getCameraSourceUrl: vi.fn(),
}))
vi.mock('@/api/CameraAPI', () => cameraApi)

const roleApi = vi.hoisted(() => ({ listRoles: vi.fn() }))
vi.mock('@/api/RoleAPI', () => roleApi)

const onboardingApi = vi.hoisted(() => ({ listCondominiums: vi.fn(async () => [] as CondominiumOption[]) }))
vi.mock('@/api/OnboardingAPI', () => onboardingApi)

vi.mock('@/components/CameraPlayer', async () => await import('@/test/cameraPlayerMock'))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const permissionsState = vi.hoisted<PermissionsState>(() => ({ permissions: [], isSuperAdmin: false }))
vi.mock('@/hooks/usePermissions', async () => {
  const { permissionsStub } = await import('@/test/cameraFixtures')
  return { usePermissions: () => permissionsStub(permissionsState) }
})

const OLD_URL = 'rtsp://usuario:clave@10.0.0.5/estacionamiento-03'
const NEW_URL = 'rtsp://usuario:clave@10.0.0.5/estacionamiento-03-hd'
const CREATE: CameraFormTarget = { mode: 'create' }
const CREATED: Camera = makeCamera({ id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', name: 'Patio de juegos', mountPath: 'patio-de-juegos' })

const handlers = { onClose: vi.fn(), onSaved: vi.fn(), onFinishCreate: vi.fn(), onFixSource: vi.fn() }

function Sheet({ target }: { target: CameraFormTarget | null }) {
  return <CameraFormSheet target={target} {...handlers} />
}

function renderSheet(target: CameraFormTarget | null = CREATE) {
  const view = renderWithProviders(<Sheet target={target} />)
  return { ...view, user: userEvent.setup() }
}

type User = ReturnType<typeof userEvent.setup>

const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement
const urlInput = () => field('Dirección de video')

async function fillCreate(user: User, { source = NEW_URL, role = 'Administración' } = {}) {
  await user.type(field('Nombre'), 'Patio de juegos')
  await user.type(urlInput(), source)
  await user.click(await screen.findByRole('button', { name: role }))
}

beforeEach(() => {
  vi.clearAllMocks()
  permissionsState.isSuperAdmin = false
  permissionsState.permissions = ALL_CAMERA_PERMISSIONS
  playerMock.status = 'live'
  roleApi.listRoles.mockResolvedValue([
    { id: ROLE_ADMIN, name: 'Administración' },
    { id: ROLE_PORTERIA, name: 'Portería' },
  ])
  cameraApi.createCamera.mockResolvedValue(CREATED)
  cameraApi.updateCamera.mockResolvedValue(makeCamera())
  cameraApi.getCameraHasSource.mockResolvedValue({ hasSource: true })
  cameraApi.getCameraSourceUrl.mockResolvedValue({ sourceUrl: OLD_URL })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('CameraFormSheet: agregar', () => {
  it('tiene etiquetas reales para cada campo y los roles como chips', async () => {
    renderSheet()
    expect(screen.getByRole('dialog', { name: 'Agregar cámara' })).toBeInTheDocument()
    expect(field('Nombre')).toBeInTheDocument()
    expect(field('Lugar')).toBeInTheDocument()
    expect(urlInput()).toBeInTheDocument()
    const roles = within(screen.getByRole('group', { name: '¿Quién puede verla?' }))
    expect(await roles.findByRole('button', { name: 'Administración' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByText(/Se agrega como solo video/)).toBeInTheDocument()
  })

  it('no incluye interruptores de Patentes, Guardián ni "Activar cámara"', () => {
    renderSheet()
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
    expect(screen.queryByText(/Activar cámara|Habilitar/)).not.toBeInTheDocument()
  })

  it('enviar vacío muestra los errores en cada campo y no llama al servidor', async () => {
    const { user } = renderSheet()
    await user.click(screen.getByRole('button', { name: 'Agregar cámara' }))

    expect(await screen.findByText('Escribe un nombre.')).toBeInTheDocument()
    expect(screen.getByText('Escribe la dirección de video.')).toBeInTheDocument()
    expect(screen.getByText('Elige al menos un rol. Una cámara sin roles no la ve nadie.', { selector: 'p.text-danger' })).toBeInTheDocument()
    expect(field('Nombre')).toHaveAttribute('aria-invalid', 'true')
    expect(cameraApi.createCamera).not.toHaveBeenCalled()
  })

  it('valida rtsp:// o rtsps:// en el cliente con un mensaje claro', async () => {
    const { user } = renderSheet()
    await fillCreate(user, { source: 'http://10.0.0.5/canal' })
    await user.click(screen.getByRole('button', { name: 'Agregar cámara' }))

    expect(await screen.findByText(/debe empezar con rtsp:\/\/ o rtsps:\/\//)).toBeInTheDocument()
    expect(cameraApi.createCamera).not.toHaveBeenCalled()
  })

  it('el payload no incluye enableLpr, enableGuardian ni active', async () => {
    const { user } = renderSheet()
    await fillCreate(user)
    await user.click(screen.getByRole('button', { name: 'Agregar cámara' }))

    await waitFor(() => expect(cameraApi.createCamera).toHaveBeenCalledTimes(1))
    const payload = cameraApi.createCamera.mock.calls[0][0] as Record<string, unknown>
    expect(payload).toEqual({ name: 'Patio de juegos', sourceUrl: NEW_URL, roleIds: [ROLE_ADMIN] })
    expect(payload).not.toHaveProperty('enableLpr')
    expect(payload).not.toHaveProperty('enableGuardian')
    expect(payload).not.toHaveProperty('active')
  })

  it('un error de roles del servidor aparece en el campo de roles', async () => {
    cameraApi.createCamera.mockRejectedValue(new ApiError('La cámara debe tener al menos un rol asignado para que alguien pueda verla.', 400))
    const { user } = renderSheet()
    await fillCreate(user)
    await user.click(screen.getByRole('button', { name: 'Agregar cámara' }))

    const message = await screen.findByText('La cámara debe tener al menos un rol asignado para que alguien pueda verla.')
    expect(message).toHaveClass('text-danger')
    expect(screen.getByRole('group', { name: '¿Quién puede verla?' })).toContainElement(message)
  })

  it('un error de dirección del servidor aparece en el campo de la dirección', async () => {
    cameraApi.createCamera.mockRejectedValue(new ApiError('La URL de la fuente debe ser rtsp:// o rtsps:// con un host', 400))
    const { user } = renderSheet()
    await fillCreate(user)
    await user.click(screen.getByRole('button', { name: 'Agregar cámara' }))

    expect(await screen.findByText('La URL de la fuente debe ser rtsp:// o rtsps:// con un host')).toBeInTheDocument()
    expect(urlInput()).toHaveAttribute('aria-invalid', 'true')
  })

  it('un 409 de dirección también queda en su campo', async () => {
    cameraApi.createCamera.mockRejectedValue(new ApiError('Esa dirección ya está registrada', 409))
    const { user } = renderSheet()
    await fillCreate(user)
    await user.click(screen.getByRole('button', { name: 'Agregar cámara' }))
    expect(await screen.findByText('Esa dirección ya está registrada')).toBeInTheDocument()
    expect(urlInput()).toHaveAttribute('aria-invalid', 'true')
  })

  it('un error sin campo (403) se muestra como aviso del formulario y la hoja sigue abierta', async () => {
    cameraApi.createCamera.mockRejectedValue(new ApiError('No tienes permiso para registrar cámaras', 403))
    const { user } = renderSheet()
    await fillCreate(user)
    await user.click(screen.getByRole('button', { name: 'Agregar cámara' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('No tienes permiso para registrar cámaras')
    expect(screen.getByRole('dialog', { name: 'Agregar cámara' })).toBeInTheDocument()
  })

  it('mientras guarda no se puede cancelar ni enviar dos veces', async () => {
    cameraApi.createCamera.mockReturnValue(new Promise(() => undefined))
    const { user } = renderSheet()
    await fillCreate(user)
    await user.click(screen.getByRole('button', { name: 'Agregar cámara' }))

    expect(await screen.findByRole('button', { name: 'Agregando…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled()
  })
})

describe('CameraFormSheet: super administrador', () => {
  beforeEach(() => {
    permissionsState.isSuperAdmin = true
    onboardingApi.listCondominiums.mockResolvedValue([{ id: 'org-1', name: 'San Lorenzo' }] as CondominiumOption[])
  })

  it('al crear debe elegir condominio y lo envía', async () => {
    const { user } = renderSheet()
    await fillCreate(user)
    await user.click(screen.getByRole('button', { name: 'Agregar cámara' }))
    expect(await screen.findByText('Selecciona el condominio')).toBeInTheDocument()
    expect(cameraApi.createCamera).not.toHaveBeenCalled()

    await user.selectOptions(screen.getByRole('combobox', { name: /Condominio/ }), 'org-1')
    await user.click(screen.getByRole('button', { name: 'Agregar cámara' }))

    await waitFor(() => expect(cameraApi.createCamera).toHaveBeenCalledTimes(1))
    expect(cameraApi.createCamera.mock.calls[0][0]).toMatchObject({ organizationId: 'org-1' })
  })

  it('otro actor no ve el selector de condominio', () => {
    permissionsState.isSuperAdmin = false
    renderSheet()
    expect(screen.queryByRole('combobox', { name: /Condominio/ })).not.toBeInTheDocument()
  })

  it('al editar no hay selector ni se envía organizationId', async () => {
    const { user } = renderSheet({ mode: 'edit', camera: makeCamera({ id: CAMERA_ID }) })
    await user.type(field('Nombre'), ' 2')
    expect(screen.queryByRole('combobox', { name: /Condominio/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }))
    await waitFor(() => expect(cameraApi.updateCamera).toHaveBeenCalledTimes(1))
    expect(cameraApi.updateCamera.mock.calls[0][1]).not.toHaveProperty('organizationId')
  })
})

describe('CameraFormSheet: guardia de salida', () => {
  it('sin cambios "Cancelar" cierra sin preguntar', async () => {
    const { user } = renderSheet()
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(handlers.onClose).toHaveBeenCalledTimes(1)
  })

  it('con cambios pregunta; "Seguir editando" conserva lo escrito y "Salir sin guardar" cierra', async () => {
    const { user } = renderSheet()
    await user.type(field('Nombre'), 'Patio')

    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    const dialog = screen.getByRole('alertdialog', { name: '¿Salir sin guardar?' })
    expect(handlers.onClose).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Seguir editando' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(field('Nombre')).toHaveValue('Patio')

    await user.click(screen.getByRole('button', { name: 'Cerrar' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Salir sin guardar' }))
    expect(handlers.onClose).toHaveBeenCalledTimes(1)
  })
})

describe('CameraFormSheet: comprobando el video', () => {
  async function createAndVerify(user: User) {
    await fillCreate(user)
    await user.click(screen.getByRole('button', { name: 'Agregar cámara' }))
    return screen.findByRole('dialog', { name: 'Comprobando el video' })
  }

  it('tras agregar pasa a mostrar la imagen real y, si llega video, "Listo" termina', async () => {
    playerMock.status = 'live'
    const { user } = renderSheet()
    await createAndVerify(user)

    expect(await screen.findByText('Llega video')).toBeInTheDocument()
    expect(screen.getByText('La cámara ya quedó agregada.')).toBeInTheDocument()
    expect(screen.getByTestId('video')).toBeInTheDocument()
    expect(screen.getByTestId('video')).toHaveAttribute('data-quality', 'main')

    await user.click(screen.getByRole('button', { name: 'Listo' }))
    expect(handlers.onFinishCreate).toHaveBeenCalledWith(CREATED)
  })

  it('si el reproductor falla dice que no llegó video y ofrece corregir la dirección', async () => {
    playerMock.status = 'failed'
    const { user } = renderSheet()
    await createAndVerify(user)

    expect(await screen.findByText('No llegó video. Revisa la dirección, el usuario y la clave.')).toBeInTheDocument()
    expect(screen.getByText(/La cámara ya quedó agregada\. Puedes corregir la dirección/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Corregir la dirección' }))
    expect(handlers.onFixSource).toHaveBeenCalledWith(CREATED)
  })

  it('"Dejarla así" conserva la cámara agregada', async () => {
    playerMock.status = 'failed'
    const { user } = renderSheet()
    await createAndVerify(user)
    await user.click(await screen.findByRole('button', { name: 'Dejarla así' }))
    expect(handlers.onFinishCreate).toHaveBeenCalledWith(CREATED)
    expect(handlers.onFixSource).not.toHaveBeenCalled()
  })

  it('espera hasta 15 s: sin imagen antes del plazo sigue buscando; pasado el plazo dice que no llegó', async () => {
    playerMock.status = 'connecting'
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderWithProviders(<Sheet target={CREATE} />)
    await fillCreate(user)
    await user.click(screen.getByRole('button', { name: 'Agregar cámara' }))
    await screen.findByRole('dialog', { name: 'Comprobando el video' })

    expect(screen.getByText(/Buscando la imagen/)).toBeInTheDocument()
    act(() => {
      vi.advanceTimersByTime(14_000)
    })
    expect(screen.getByText(/Buscando la imagen/)).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(1_500)
    })
    expect(await screen.findByText('No llegó video. Revisa la dirección, el usuario y la clave.')).toBeInTheDocument()
  })

  it('la cámara se invalida en la lista apenas se agrega', async () => {
    const { user, queryClient } = renderSheet()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await createAndVerify(user)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['cameras'] })
  })
})

// --- Editar: la dirección oculta (cubría CamerasPanelSourceUrl.test.tsx) ---

const EDIT_CAMERA = makeCamera({
  id: CAMERA_ID,
  name: 'Estacionamiento 03',
  location: 'Subterráneo',
  mountPath: 'estacionamiento-03',
  roles: [{ id: ROLE_ADMIN, name: 'Administración' }],
})
const EDIT: CameraFormTarget = { mode: 'edit', camera: EDIT_CAMERA }

async function openEdit(target: CameraFormTarget = EDIT) {
  const view = renderSheet(target)
  await waitFor(() => expect(urlInput()).toHaveValue(SOURCE_MASK))
  return view
}

async function save(user: User) {
  await user.click(screen.getByRole('button', { name: 'Guardar cambios' }))
  await waitFor(() => expect(cameraApi.updateCamera).toHaveBeenCalledTimes(1))
  const [id, payload] = cameraApi.updateCamera.mock.calls[0] as [string, Record<string, unknown>]
  expect(id).toBe(CAMERA_ID)
  return payload
}

describe('CameraFormSheet: editar', () => {
  it('parte con los datos de la cámara y sus roles marcados', async () => {
    renderSheet(EDIT)
    expect(screen.getByRole('dialog', { name: 'Editar cámara' })).toBeInTheDocument()
    expect(field('Nombre')).toHaveValue('Estacionamiento 03')
    expect(field('Lugar')).toHaveValue('Subterráneo')
    expect(await screen.findByRole('button', { name: 'Administración' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Portería' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('el payload de editar no incluye enableLpr ni enableGuardian y guarda con aviso', async () => {
    const { user } = await openEdit()
    await user.type(field('Nombre'), ' B')
    const payload = await save(user)

    expect(payload).toEqual({ name: 'Estacionamiento 03 B', location: 'Subterráneo', roleIds: [ROLE_ADMIN] })
    expect(payload).not.toHaveProperty('enableLpr')
    expect(payload).not.toHaveProperty('enableGuardian')
    await waitFor(() => expect(handlers.onSaved).toHaveBeenCalled())
    expect(toastMock.success).toHaveBeenCalledWith('Cambios guardados.')
  })

  it('no deja quitar todos los roles', async () => {
    const { user } = await openEdit()
    await user.click(await screen.findByRole('button', { name: 'Administración' }))
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }))
    expect(await screen.findByText('Elige al menos un rol. Una cámara sin roles no la ve nadie.', { selector: 'p.text-danger' })).toBeInTheDocument()
    expect(cameraApi.updateCamera).not.toHaveBeenCalled()
  })

  it('si no se pueden cargar los roles, los de la cámara igual se ven y se pueden quitar', async () => {
    roleApi.listRoles.mockRejectedValue(new Error('403'))
    renderSheet(EDIT)
    expect(await screen.findByRole('button', { name: 'Administración' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('revelar, modificar y guardar envía la dirección nueva (no la vieja)', async () => {
    const { user } = await openEdit()
    await user.click(screen.getByRole('button', { name: 'Mostrar la dirección' }))
    await waitFor(() => expect(urlInput()).toHaveValue(OLD_URL))
    await user.clear(urlInput())
    await user.paste(NEW_URL)
    expect(urlInput()).toHaveValue(NEW_URL)

    expect((await save(user)).sourceUrl).toBe(NEW_URL)
  })

  it('revelar y editar solo un tramo envía el resultado', async () => {
    const { user } = await openEdit()
    await user.click(screen.getByRole('button', { name: 'Mostrar la dirección' }))
    await waitFor(() => expect(urlInput()).toHaveValue(OLD_URL))
    await user.type(urlInput(), '-hd')

    expect((await save(user)).sourceUrl).toBe(`${OLD_URL}-hd`)
  })

  it('escribir sin revelar reemplaza la máscara por lo escrito y lo envía', async () => {
    const { user } = await openEdit()
    await user.type(urlInput(), 'rtsp://nueva')

    expect(urlInput()).toHaveValue('rtsp://nueva')
    expect(urlInput().value).not.toContain('•')
    expect((await save(user)).sourceUrl).toBe('rtsp://nueva')
    expect(cameraApi.getCameraSourceUrl).not.toHaveBeenCalled()
  })

  it('pegar sobre la máscara también la reemplaza', async () => {
    const { user } = await openEdit()
    await user.click(urlInput())
    await user.paste(NEW_URL)

    expect(urlInput()).toHaveValue(NEW_URL)
    expect((await save(user)).sourceUrl).toBe(NEW_URL)
  })

  it('no tocar la dirección guarda sin la clave sourceUrl (no se reenvía la máscara)', async () => {
    const { user } = await openEdit()
    await user.type(field('Nombre'), ' B')
    expect(await save(user)).not.toHaveProperty('sourceUrl')
  })

  it('revelar sin modificar tampoco reenvía la dirección', async () => {
    const { user } = await openEdit()
    await user.click(screen.getByRole('button', { name: 'Mostrar la dirección' }))
    await waitFor(() => expect(urlInput()).toHaveValue(OLD_URL))
    await user.type(field('Nombre'), ' B')

    expect(await save(user)).not.toHaveProperty('sourceUrl')
  })

  it('vaciar el campo enmascarado lo deja vacío, avisa y no envía dirección', async () => {
    const { user } = await openEdit()
    await user.click(urlInput())
    await user.keyboard('{Backspace}')

    expect(urlInput()).toHaveValue('')
    expect(screen.getByRole('status')).toHaveTextContent(/se conservará la dirección actual/)
    expect(await save(user)).not.toHaveProperty('sourceUrl')
    expect(toastMock.warning).toHaveBeenCalledWith(expect.stringMatching(/se conserva la actual/))
  })

  it('con la máscara intacta explica cómo reemplazarla y no avisa al guardar', async () => {
    const { user } = await openEdit()
    expect(screen.getByRole('status')).toHaveTextContent(/Guardada y oculta/)
    await user.type(field('Nombre'), ' B')
    await save(user)
    expect(toastMock.warning).not.toHaveBeenCalled()
  })

  it('ocultar sin haber editado vuelve la máscara y no la pide de nuevo', async () => {
    const { user } = await openEdit()
    await user.click(screen.getByRole('button', { name: 'Mostrar la dirección' }))
    await waitFor(() => expect(urlInput()).toHaveValue(OLD_URL))
    await user.click(screen.getByRole('button', { name: 'Ocultar la dirección' }))

    expect(urlInput()).toHaveValue(SOURCE_MASK)
    await user.click(screen.getByRole('button', { name: 'Mostrar la dirección' }))
    expect(urlInput()).toHaveValue(OLD_URL)
    expect(cameraApi.getCameraSourceUrl).toHaveBeenCalledTimes(1)
  })

  it('ocultar después de editar enmascara también lo editado, lo conserva y vuelve a mostrarlo sin pisarlo', async () => {
    const { user } = await openEdit()
    await user.click(screen.getByRole('button', { name: 'Mostrar la dirección' }))
    await waitFor(() => expect(urlInput()).toHaveValue(OLD_URL))
    await user.clear(urlInput())
    await user.paste(NEW_URL)
    await user.click(screen.getByRole('button', { name: 'Ocultar la dirección' }))

    // Nada de la dirección editada queda a la vista...
    expect(urlInput()).toHaveValue(SOURCE_MASK)
    expect(urlInput().value).not.toContain('rtsp')
    // ...pero el valor editado sigue siendo el que se envía.
    await user.click(screen.getByRole('button', { name: 'Mostrar la dirección' }))
    expect(urlInput()).toHaveValue(NEW_URL)
    expect(cameraApi.getCameraSourceUrl).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: 'Ocultar la dirección' }))
    expect(urlInput()).toHaveValue(SOURCE_MASK)
    expect((await save(user)).sourceUrl).toBe(NEW_URL)
  })

  it('una dirección escrita sin revelar y luego ocultada también queda enmascarada', async () => {
    const { user } = await openEdit()
    await user.type(urlInput(), 'rtsp://nueva')
    await user.click(screen.getByRole('button', { name: 'Mostrar la dirección' }))
    await waitFor(() => expect(cameraApi.getCameraSourceUrl).toHaveBeenCalled())
    await user.click(await screen.findByRole('button', { name: 'Ocultar la dirección' }))

    expect(urlInput()).toHaveValue(SOURCE_MASK)
    expect((await save(user)).sourceUrl).toBe('rtsp://nueva')
  })

  it('una dirección nueva inválida se rechaza en el campo antes de enviar', async () => {
    const { user } = await openEdit()
    await user.type(urlInput(), 'no-es-una-url')
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }))
    expect(await screen.findByText(/debe empezar con rtsp:\/\//)).toBeInTheDocument()
    expect(cameraApi.updateCamera).not.toHaveBeenCalled()
  })

  it('sin cameras.update no hay botón de revelar, pero sí se puede reemplazar escribiendo', async () => {
    permissionsState.permissions = ['cameras.read']
    const { user } = await openEdit()

    expect(screen.queryByRole('button', { name: 'Mostrar la dirección' })).not.toBeInTheDocument()
    await user.type(urlInput(), 'rtsp://nueva')
    expect((await save(user)).sourceUrl).toBe('rtsp://nueva')
    expect(cameraApi.getCameraSourceUrl).not.toHaveBeenCalled()
  })

  it('una cámara nueva abierta después de editar otra no hereda la máscara', async () => {
    const view = await openEdit()
    view.rerender(<Sheet target={CREATE} />)

    await screen.findByRole('dialog', { name: 'Agregar cámara' })
    expect(urlInput()).toHaveValue('')
    expect(field('Nombre')).toHaveValue('')
  })

  it('un error al revelar se avisa y la máscara se queda', async () => {
    cameraApi.getCameraSourceUrl.mockRejectedValue(new ApiError('Sin permiso', 403))
    const { user } = await openEdit()
    await user.click(screen.getByRole('button', { name: 'Mostrar la dirección' }))
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Sin permiso'))
    expect(urlInput()).toHaveValue(SOURCE_MASK)
  })
})
