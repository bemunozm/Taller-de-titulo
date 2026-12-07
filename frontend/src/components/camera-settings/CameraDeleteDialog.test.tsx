import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { CAMERA_ID, makeCamera } from '@/test/cameraFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { Camera } from '@/types/index'
import { CameraDeleteDialog } from './CameraDeleteDialog'

const cameraApi = vi.hoisted(() => ({ deleteCamera: vi.fn(), updateCamera: vi.fn() }))
vi.mock('@/api/CameraAPI', () => cameraApi)

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const CAMERA = makeCamera({ name: 'Acceso peatonal' })
const handlers = { onClose: vi.fn(), onDeleted: vi.fn() }

function Dialog({ camera, canUpdate = true }: { camera: Camera | null; canUpdate?: boolean }) {
  return <CameraDeleteDialog camera={camera} canUpdate={canUpdate} {...handlers} />
}

function renderDialog(camera: Camera | null = CAMERA, canUpdate = true) {
  const view = renderWithProviders(<Dialog camera={camera} canUpdate={canUpdate} />)
  return { ...view, user: userEvent.setup() }
}

beforeEach(() => {
  vi.clearAllMocks()
  cameraApi.deleteCamera.mockResolvedValue({ message: 'Cámara eliminada' })
  cameraApi.updateCamera.mockResolvedValue(makeCamera({ active: false }))
})

describe('CameraDeleteDialog', () => {
  it('dice lo que se pierde y lo que se conserva', () => {
    renderDialog()
    const dialog = screen.getByRole('dialog', { name: '¿Eliminar "Acceso peatonal"?' })
    expect(dialog).toHaveTextContent(
      'Se borran también el registro de personas de esta cámara y sus fotos. Los pasos de vehículos se conservan. No se puede deshacer.',
    )
  })

  it('no se muestra mientras no hay cámara', () => {
    renderDialog(null)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('elimina, avisa, suelta la selección y cierra', async () => {
    const { user, queryClient } = renderDialog()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    await user.click(screen.getByRole('button', { name: 'Eliminar' }))

    await waitFor(() => expect(cameraApi.deleteCamera).toHaveBeenCalledWith(CAMERA_ID))
    await waitFor(() => expect(handlers.onDeleted).toHaveBeenCalledWith(CAMERA))
    expect(handlers.onClose).toHaveBeenCalled()
    expect(toastMock.success).toHaveBeenCalledWith('Cámara eliminada.')
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['cameras'] })
  })

  it('mientras elimina dice "Eliminando…" y bloquea los botones', async () => {
    cameraApi.deleteCamera.mockReturnValue(new Promise(() => undefined))
    const { user } = renderDialog()
    await user.click(screen.getByRole('button', { name: 'Eliminar' }))

    expect(await screen.findByRole('button', { name: 'Eliminando…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled()
  })

  it('ofrece "Mejor desactivarla" y la desactiva sin eliminar', async () => {
    const { user } = renderDialog()
    await user.click(screen.getByRole('button', { name: 'Mejor desactivarla' }))

    await waitFor(() => expect(cameraApi.updateCamera).toHaveBeenCalledWith(CAMERA_ID, { active: false }))
    expect(cameraApi.deleteCamera).not.toHaveBeenCalled()
    await waitFor(() => expect(handlers.onClose).toHaveBeenCalled())
    expect(toastMock.success).toHaveBeenCalledWith('Cámara desactivada.')
  })

  it('sin cameras.update o con la cámara ya desactivada no ofrece desactivarla', () => {
    const view = renderDialog(CAMERA, false)
    expect(screen.queryByRole('button', { name: 'Mejor desactivarla' })).not.toBeInTheDocument()
    view.unmount()
    renderDialog(makeCamera({ active: false }), true)
    expect(screen.queryByRole('button', { name: 'Mejor desactivarla' })).not.toBeInTheDocument()
  })

  it('el 503 del almacenamiento de fotos se muestra dentro del diálogo y la cámara sigue ahí', async () => {
    cameraApi.deleteCamera.mockRejectedValue(
      new ApiError('No fue posible eliminar las fotos de la bitácora peatonal de la cámara; la cámara no se eliminó. Vuelve a intentarlo.', 503),
    )
    const { user } = renderDialog()
    await user.click(screen.getByRole('button', { name: 'Eliminar' }))

    const alert = await within(screen.getByRole('dialog')).findByRole('alert')
    expect(alert).toHaveTextContent('la cámara no se eliminó')
    expect(handlers.onDeleted).not.toHaveBeenCalled()
    expect(handlers.onClose).not.toHaveBeenCalled()
    // Se puede reintentar.
    expect(screen.getByRole('button', { name: 'Eliminar' })).toBeEnabled()
  })

  it('"Cancelar" cierra sin tocar nada', async () => {
    const { user } = renderDialog()
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(handlers.onClose).toHaveBeenCalled()
    expect(cameraApi.deleteCamera).not.toHaveBeenCalled()
  })
})
