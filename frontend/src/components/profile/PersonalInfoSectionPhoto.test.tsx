import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { User } from '@/types/index'
import { imageBlob } from '@/test/imageBlob'
import { renderWithProviders } from '@/test/renderWithProviders'
import { PersonalInfoSection } from './PersonalInfoSection'
import { ProfileAvatar } from './ProfileAvatar'

const authApi = vi.hoisted(() => ({
  updateProfile: vi.fn(),
  uploadProfilePicture: vi.fn(),
  deleteProfilePicture: vi.fn(),
}))
vi.mock('@/api/AuthAPI', () => authApi)

const mediaApi = vi.hoisted(() => ({ fetchImageBlob: vi.fn<(path: string) => Promise<Blob>>() }))
vi.mock('@/api/MediaAPI', () => mediaApi)
vi.mock('@/api/EmailChangeAPI', () => ({ requestEmailChange: vi.fn(), cancelEmailChange: vi.fn(), confirmEmailChange: vi.fn() }))

vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const USER_ID = '11111111-1111-4111-8111-111111111111'
const PHOTO_PATH = `/users/${USER_ID}/profile-picture`

const ME: User = {
  id: USER_ID,
  name: 'Ana Residente',
  rut: '11.111.111-1',
  email: 'ana@example.com',
  phone: '+56911111111',
  age: 30,
  emailVerified: true,
  createdAt: new Date('2026-10-01T00:00:00Z'),
  updatedAt: new Date('2026-10-01T00:00:00Z'),
  deletedAt: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  mediaApi.fetchImageBlob.mockImplementation(async () => imageBlob())
})

describe('ProfileAvatar', () => {
  it('con hasProfilePicture pide /users/:id/profile-picture y muestra la foto', async () => {
    renderWithProviders(<ProfileAvatar user={{ id: USER_ID, name: 'Ana', hasProfilePicture: true }} />)

    const image = await screen.findByRole('img', { name: 'Ana' })
    expect(image).toHaveAttribute('src', expect.stringMatching(/^blob:/))
    expect(mediaApi.fetchImageBlob.mock.calls[0]?.[0]).toBe(PHOTO_PATH)
  })

  it.each([false, undefined, null])('con hasProfilePicture=%s muestra las iniciales y no pide nada', (flag) => {
    const { container } = renderWithProviders(<ProfileAvatar user={{ id: USER_ID, name: 'Ana', hasProfilePicture: flag }} />)

    expect(container.querySelector('img')).toBeNull()
    expect(container).toHaveTextContent('A')
    expect(mediaApi.fetchImageBlob).not.toHaveBeenCalled()
  })

  it('si la foto no carga se quedan las iniciales', async () => {
    mediaApi.fetchImageBlob.mockRejectedValue(new Error('403'))
    const { container } = renderWithProviders(<ProfileAvatar user={{ id: USER_ID, name: 'Ana', hasProfilePicture: true }} />)

    await waitFor(() => expect(mediaApi.fetchImageBlob).toHaveBeenCalledTimes(1))
    expect(container.querySelector('img')).toBeNull()
    expect(container).toHaveTextContent('A')
  })
})

describe('PersonalInfoSection: foto de perfil', () => {
  it('sin foto no ofrece "Quitar Foto" ni pide imagen', () => {
    renderWithProviders(<PersonalInfoSection user={{ ...ME, hasProfilePicture: false }} />)

    expect(screen.queryByRole('button', { name: /Quitar Foto/ })).not.toBeInTheDocument()
    expect(mediaApi.fetchImageBlob).not.toHaveBeenCalled()
  })

  it('con foto la pide a su endpoint y ofrece quitarla', async () => {
    renderWithProviders(<PersonalInfoSection user={{ ...ME, hasProfilePicture: true }} />)

    expect(await screen.findByRole('img', { name: 'Foto de perfil' })).toBeInTheDocument()
    expect(mediaApi.fetchImageBlob.mock.calls[0]?.[0]).toBe(PHOTO_PATH)
    expect(screen.getByRole('button', { name: /Quitar Foto/ })).toBeInTheDocument()
  })

  it('tras subir una foto nueva invalida la imagen en caché (misma URL, otro contenido) y recarga la sesión', async () => {
    authApi.uploadProfilePicture.mockResolvedValue({ url: 'ignorada' })
    const first = imageBlob('image/jpeg')
    const second = imageBlob('image/png')
    mediaApi.fetchImageBlob.mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    const user = userEvent.setup()
    const { queryClient, container } = renderWithProviders(<PersonalInfoSection user={{ ...ME, hasProfilePicture: true }} />)
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await screen.findByRole('img', { name: 'Foto de perfil' })
    const srcBefore = container.querySelector('img')?.getAttribute('src')

    const input = container.querySelector<HTMLInputElement>('#profile-picture-input') as HTMLInputElement
    await user.upload(input, new File(['x'], 'nueva.png', { type: 'image/png' }))

    await waitFor(() => expect(authApi.uploadProfilePicture).toHaveBeenCalledTimes(1))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['media', PHOTO_PATH] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['currentUser'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['user'] })
    // La imagen se vuelve a pedir y el avatar pasa a un object URL nuevo.
    await waitFor(() => expect(mediaApi.fetchImageBlob).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).not.toBe(srcBefore))
  })

  it('tras borrar la foto recarga la sesión (el flag pasa a false y el avatar deja de pedirla)', async () => {
    authApi.deleteProfilePicture.mockResolvedValue('ok')
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    const { queryClient } = renderWithProviders(<PersonalInfoSection user={{ ...ME, hasProfilePicture: true }} />)
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    await user.click(await screen.findByRole('button', { name: /Quitar Foto/ }))

    await waitFor(() => expect(authApi.deleteProfilePicture).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['currentUser'] }))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['user'] })
  })
})
