import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { User } from '@/types/index'
import { ApiError } from '@/helpers/httpErrors'
import { renderWithProviders } from '@/test/renderWithProviders'
import { PersonalInfoSection } from './PersonalInfoSection'

const authApi = vi.hoisted(() => ({
  updateProfile: vi.fn<(formData: { name: string; phone?: string; age?: number }) => Promise<string>>(),
  uploadProfilePicture: vi.fn(),
  deleteProfilePicture: vi.fn(),
}))
vi.mock('@/api/AuthAPI', () => authApi)
vi.mock('@/api/MediaAPI', () => ({ fetchImageBlob: vi.fn() }))
vi.mock('@/api/EmailChangeAPI', () => ({ requestEmailChange: vi.fn(), cancelEmailChange: vi.fn(), confirmEmailChange: vi.fn() }))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const ME: User = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Ana Residente',
  rut: '11.111.111-1',
  email: 'ana@example.com',
  phone: '+56911111111',
  age: 30,
  emailVerified: true,
  status: 'active',
  isHouseholdHead: true,
  createdAt: new Date('2026-11-02T12:00:00Z'),
  updatedAt: new Date('2026-11-02T12:00:00Z'),
  deletedAt: null,
  roles: [{ id: 'r1', name: 'Residente', permissions: [{ id: 'p1', name: 'biometrics.manage-own' }] }] as unknown as User['roles'],
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('PersonalInfoSection: lectura', () => {
  it('muestra nombre, teléfono, edad, RUT y correo como datos, y el RUT no se puede cambiar', () => {
    renderWithProviders(<PersonalInfoSection user={ME} />)

    expect(screen.getByRole('heading', { name: 'Tus datos' })).toBeInTheDocument()
    expect(screen.getByText('Ana Residente')).toBeInTheDocument()
    expect(screen.getByText('+56 9 1111 1111')).toBeInTheDocument()
    expect(screen.getByText('30 años')).toBeInTheDocument()
    expect(screen.getByText('11.111.111-1')).toBeInTheDocument()
    expect(screen.getByText('No se puede cambiar')).toBeInTheDocument()
    expect(screen.getByText('ana@example.com')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cambiar correo' })).toBeInTheDocument()
  })

  it('"Tu cuenta" muestra estado, fecha y rol en palabras, sin la lista técnica de permisos', () => {
    renderWithProviders(<PersonalInfoSection user={ME} />)

    const account = screen.getByRole('region', { name: 'Tu cuenta' })
    expect(within(account).getByText('Activa')).toBeInTheDocument()
    expect(within(account).getByText('2 de noviembre de 2026')).toBeInTheDocument()
    expect(within(account).getByText('Residente, titular del hogar')).toBeInTheDocument()
    expect(screen.queryByText('biometrics.manage-own')).not.toBeInTheDocument()
    expect(screen.queryByText(/permisos/i)).not.toBeInTheDocument()
  })

  it('una cuenta pendiente lo dice con palabras', () => {
    renderWithProviders(<PersonalInfoSection user={{ ...ME, status: 'pending' }} />)

    expect(screen.getByText('Pendiente de confirmación')).toBeInTheDocument()
  })
})

describe('PersonalInfoSection: edición en el lugar', () => {
  it('"Editar" abre el formulario con los datos actuales y "Cancelar" vuelve a la lectura sin guardar', async () => {
    const user = userEvent.setup()
    renderWithProviders(<PersonalInfoSection user={ME} />)

    await user.click(screen.getByRole('button', { name: 'Editar' }))

    const form = screen.getByRole('form', { name: 'Editar información personal' })
    expect(within(form).getByLabelText('Nombre completo')).toHaveValue('Ana Residente')
    expect(within(form).getByLabelText('Teléfono')).toHaveValue('+56 9 1111 1111')
    expect(within(form).getByLabelText('Edad')).toHaveValue('30')
    expect(within(form).getByLabelText('Nombre completo')).toHaveFocus()

    await user.clear(within(form).getByLabelText('Nombre completo'))
    await user.type(within(form).getByLabelText('Nombre completo'), 'Otro nombre')
    await user.click(within(form).getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('form', { name: 'Editar información personal' })).not.toBeInTheDocument()
    expect(authApi.updateProfile).not.toHaveBeenCalled()
    expect(screen.getByText('Ana Residente')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Editar' })).toHaveFocus())
  })

  it('guardar envía nombre, teléfono normalizado y edad, y nunca el correo', async () => {
    authApi.updateProfile.mockResolvedValueOnce('Perfil actualizado')
    const user = userEvent.setup()
    renderWithProviders(<PersonalInfoSection user={ME} />)

    await user.click(screen.getByRole('button', { name: 'Editar' }))
    await user.clear(screen.getByLabelText('Nombre completo'))
    await user.type(screen.getByLabelText('Nombre completo'), 'Ana María Residente')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(authApi.updateProfile).toHaveBeenCalled())
    const sent = authApi.updateProfile.mock.calls[0]?.[0]
    expect(sent).toEqual({ name: 'Ana María Residente', phone: '+56911111111', age: 30 })
    expect(sent).not.toHaveProperty('email')
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Editar información personal' })).not.toBeInTheDocument())
  })

  it('un teléfono que ya usa otra cuenta se marca en su campo con el mensaje del servidor', async () => {
    authApi.updateProfile.mockRejectedValueOnce(new ApiError('El teléfono ya está en uso', 409, 'phone'))
    const user = userEvent.setup()
    renderWithProviders(<PersonalInfoSection user={ME} />)

    await user.click(screen.getByRole('button', { name: 'Editar' }))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    const phone = await screen.findByLabelText('Teléfono')
    expect(await screen.findByText('El teléfono ya está en uso')).toBeInTheDocument()
    await waitFor(() => expect(phone).toHaveAttribute('aria-invalid', 'true'))
    expect(screen.getByRole('form', { name: 'Editar información personal' })).toBeInTheDocument()
  })

  it('otro error se dice en el formulario, sin marcar el teléfono', async () => {
    authApi.updateProfile.mockRejectedValueOnce(new ApiError('Error al actualizar el perfil', 500))
    const user = userEvent.setup()
    renderWithProviders(<PersonalInfoSection user={ME} />)

    await user.click(screen.getByRole('button', { name: 'Editar' }))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos guardar tus datos. Inténtalo de nuevo.')
    expect(screen.getByLabelText('Teléfono')).not.toHaveAttribute('aria-invalid')
  })

  it('no deja quitar un teléfono ya guardado ni enviar uno inválido', async () => {
    const user = userEvent.setup()
    renderWithProviders(<PersonalInfoSection user={ME} />)

    await user.click(screen.getByRole('button', { name: 'Editar' }))
    await user.clear(screen.getByLabelText('Teléfono'))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(await screen.findByText(/No se puede quitar tu teléfono/)).toBeInTheDocument()

    await user.type(screen.getByLabelText('Teléfono'), '123')
    await user.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(await screen.findByText(/Escribe un teléfono válido/)).toBeInTheDocument()
    expect(authApi.updateProfile).not.toHaveBeenCalled()
  })

  it('sin teléfono ni edad guardados se pueden dejar vacíos', async () => {
    authApi.updateProfile.mockResolvedValueOnce('ok')
    const user = userEvent.setup()
    renderWithProviders(<PersonalInfoSection user={{ ...ME, phone: null, age: null }} />)

    expect(screen.getByText('Sin teléfono')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Editar' }))
    await user.click(screen.getByRole('button', { name: 'Guardar' }))

    await waitFor(() => expect(authApi.updateProfile).toHaveBeenCalled())
    expect(authApi.updateProfile.mock.calls[0]?.[0]).toEqual({ name: 'Ana Residente' })
  })
})

describe('PersonalInfoSection: el correo no se edita en el formulario general', () => {
  it('el bloque de cambio de correo queda fuera del formulario de datos personales', async () => {
    const user = userEvent.setup()
    renderWithProviders(<PersonalInfoSection user={ME} />)

    await user.click(screen.getByRole('button', { name: 'Cambiar correo' }))

    const emailForm = screen.getByRole('form', { name: 'Cambiar correo' })
    expect(emailForm.parentElement?.closest('form')).toBeNull()
  })

  it('editar los datos no ofrece ningún campo de correo', async () => {
    const user = userEvent.setup()
    renderWithProviders(<PersonalInfoSection user={ME} />)

    await user.click(screen.getByRole('button', { name: 'Editar' }))

    expect(screen.queryByDisplayValue('ana@example.com')).not.toBeInTheDocument()
  })
})
