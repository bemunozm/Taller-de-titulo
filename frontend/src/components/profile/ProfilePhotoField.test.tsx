import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test/renderWithProviders'
import { ProfilePhotoField } from './ProfilePhotoField'

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn() }, authApi: { post: vi.fn() } }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => true }))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const authApi = vi.hoisted(() => ({ uploadProfilePicture: vi.fn(), deleteProfilePicture: vi.fn() }))
vi.mock('@/api/AuthAPI', () => authApi)

const USER = { id: '11111111-1111-4111-8111-111111111111', name: 'Ana Rojas', hasProfilePicture: false }

beforeEach(() => {
  vi.clearAllMocks()
  authApi.uploadProfilePicture.mockResolvedValue({ url: 'ignorada' })
})

afterEach(() => {
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined })
})

describe('ProfilePhotoField', () => {
  it('rechaza un archivo que no es imagen y uno demasiado grande, sin llamar al servidor', async () => {
    const { container } = renderWithProviders(<ProfilePhotoField user={USER} />)
    const input = container.querySelector<HTMLInputElement>('#profile-picture-input') as HTMLInputElement

    await userEvent.upload(input, new File(['x'], 'nota.pdf', { type: 'application/pdf' }), { applyAccept: false })
    expect(toastMock.error).toHaveBeenCalledWith('Solo se permiten imágenes JPG, PNG o WEBP')

    const big = new File(['x'], 'grande.png', { type: 'image/png' })
    Object.defineProperty(big, 'size', { value: 6 * 1024 * 1024 })
    await userEvent.upload(input, big)
    expect(toastMock.error).toHaveBeenCalledWith('La imagen no puede exceder los 5MB')
    expect(authApi.uploadProfilePicture).not.toHaveBeenCalled()
  })

  it('"Tomar foto" abre la cámara; si el permiso está denegado lo explica en el diálogo', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockRejectedValue(Object.assign(new Error('x'), { name: 'NotAllowedError' })) },
    })
    renderWithProviders(<ProfilePhotoField user={USER} inputId="onboarding-profile-picture-input" />)

    await userEvent.click(screen.getByRole('button', { name: /Tomar foto/ }))

    expect(await screen.findByRole('alert')).toHaveTextContent('No tenemos permiso para usar la cámara')
    await userEvent.click(screen.getByRole('button', { name: 'Entendido' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  })

  it('la distribución compacta usa el id de input que se le pasa (no choca con el del perfil)', () => {
    const { container } = renderWithProviders(<ProfilePhotoField user={USER} layout="compact" inputId="onboarding-profile-picture-input" />)

    expect(container.querySelector('#onboarding-profile-picture-input')).not.toBeNull()
    expect(container.querySelector('#profile-picture-input')).toBeNull()
  })
  it('quitar la foto se confirma en el mismo botón, sin diálogo del navegador', async () => {
    authApi.deleteProfilePicture.mockResolvedValue('ok')
    const confirmSpy = vi.spyOn(window, 'confirm')
    const user = userEvent.setup()
    renderWithProviders(<ProfilePhotoField user={{ ...USER, hasProfilePicture: true }} />)

    await user.click(screen.getByRole('button', { name: 'Quitar' }))
    expect(authApi.deleteProfilePicture).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Sí, quitar' }))
    await waitFor(() => expect(authApi.deleteProfilePicture).toHaveBeenCalledTimes(1))
    expect(confirmSpy).not.toHaveBeenCalled()
  })

  it('si nadie confirma, "Quitar" vuelve al reposo al perder el foco', async () => {
    const user = userEvent.setup()
    renderWithProviders(<ProfilePhotoField user={{ ...USER, hasProfilePicture: true }} />)

    await user.click(screen.getByRole('button', { name: 'Quitar' }))
    await user.tab()

    expect(screen.getByRole('button', { name: 'Quitar' })).toBeInTheDocument()
    expect(authApi.deleteProfilePicture).not.toHaveBeenCalled()
  })
})
