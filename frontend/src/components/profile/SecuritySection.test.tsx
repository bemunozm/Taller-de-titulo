import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ApiError } from '@/helpers/httpErrors'
import { renderWithProviders } from '@/test/renderWithProviders'
import { SecuritySection } from './SecuritySection'

const authApi = vi.hoisted(() => ({
  updateCurrentUserPassword: vi.fn<(form: { current_password: string; password: string }) => Promise<string>>(),
}))
vi.mock('@/api/AuthAPI', () => authApi)

beforeEach(() => {
  vi.clearAllMocks()
})

async function fill(user: ReturnType<typeof userEvent.setup>, current: string, next: string, confirm: string) {
  await user.type(screen.getByLabelText('Contraseña actual'), current)
  await user.type(screen.getByLabelText('Contraseña nueva'), next)
  await user.type(screen.getByLabelText('Confirma la contraseña nueva'), confirm)
}

describe('SecuritySection', () => {
  it('los requisitos se marcan en vivo mientras se escribe', async () => {
    const user = userEvent.setup()
    renderWithProviders(<SecuritySection />)
    const list = screen.getByRole('list', { name: 'La contraseña nueva debe tener' })
    const status = (label: string) => within(list).getByText(label).closest('li') as HTMLElement

    expect(status('Al menos 8 caracteres')).toHaveTextContent('(pendiente)')

    await user.type(screen.getByLabelText('Contraseña nueva'), 'abc')
    expect(status('Al menos 8 caracteres')).toHaveTextContent('(pendiente)')

    await user.type(screen.getByLabelText('Contraseña nueva'), 'defgH1')
    expect(status('Al menos 8 caracteres')).toHaveTextContent('(cumplido)')
    expect(status('Una mayúscula y una minúscula')).toHaveTextContent('(cumplido)')
    expect(status('Un número')).toHaveTextContent('(cumplido)')
    expect(status('Las dos contraseñas coinciden')).toHaveTextContent('(pendiente)')

    await user.type(screen.getByLabelText('Confirma la contraseña nueva'), 'abcdefgH1')
    expect(status('Las dos contraseñas coinciden')).toHaveTextContent('(cumplido)')
  })

  it('cada campo tiene su botón de mostrar u ocultar con nombre accesible y avisa que cierra otras sesiones', async () => {
    const user = userEvent.setup()
    renderWithProviders(<SecuritySection />)

    const toggles = screen.getAllByRole('button', { name: 'Mostrar contraseña' })
    expect(toggles).toHaveLength(3)
    await user.click(toggles[1] as HTMLElement)
    expect(screen.getByLabelText('Contraseña nueva')).toHaveAttribute('type', 'text')
    expect(screen.getByText('Al cambiarla se cierran tus sesiones en otros equipos.')).toBeInTheDocument()
  })

  it('el botón espera a que todo se cumpla y envía la contraseña actual y la nueva', async () => {
    authApi.updateCurrentUserPassword.mockResolvedValueOnce('ok')
    const user = userEvent.setup()
    renderWithProviders(<SecuritySection />)
    const submit = screen.getByRole('button', { name: 'Cambiar contraseña' })

    expect(submit).toBeDisabled()
    await fill(user, 'ClaveVieja1', 'ClaveNueva1', 'ClaveNueva1')
    expect(submit).toBeEnabled()
    await user.click(submit)

    await waitFor(() => expect(authApi.updateCurrentUserPassword).toHaveBeenCalled())
    expect(authApi.updateCurrentUserPassword.mock.calls[0]?.[0]).toEqual({ current_password: 'ClaveVieja1', password: 'ClaveNueva1' })
    expect(await screen.findByRole('status')).toHaveTextContent('cambiaste tu contraseña')
    expect(screen.getByLabelText('Contraseña nueva')).toHaveValue('')
  })

  it('un error del servidor se muestra en el formulario', async () => {
    authApi.updateCurrentUserPassword.mockRejectedValueOnce(new ApiError('La contraseña actual es incorrecta', 400))
    const user = userEvent.setup()
    renderWithProviders(<SecuritySection />)

    await fill(user, 'mala', 'ClaveNueva1', 'ClaveNueva1')
    await user.click(screen.getByRole('button', { name: 'Cambiar contraseña' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('La contraseña actual es incorrecta')
  })

  it('un 429 muestra el mensaje del servidor y deshabilita el envío el tiempo indicado', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    authApi.updateCurrentUserPassword.mockRejectedValueOnce(new ApiError('Demasiados intentos con la contraseña. Espera 60 segundos.', 429, null, 60))
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    renderWithProviders(<SecuritySection />)

    await fill(user, 'mala', 'ClaveNueva1', 'ClaveNueva1')
    await user.click(screen.getByRole('button', { name: 'Cambiar contraseña' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Espera 60 segundos')
    expect(screen.getByRole('button', { name: 'Cambiar contraseña' })).toBeDisabled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(screen.getByRole('button', { name: 'Cambiar contraseña' })).toBeEnabled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    vi.useRealTimers()
  })
})
