import { StrictMode } from 'react'
import { useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { RATE_LIMIT_MESSAGE } from '@/helpers/httpErrors'
import { renderWithProviders } from '@/test/renderWithProviders'
import NewPasswordView from './NewPasswordView'

const axiosMock = vi.hoisted(() => ({
  api: { get: vi.fn(), post: vi.fn() },
  authApi: { get: vi.fn(), post: vi.fn() },
}))
vi.mock('@/lib/axios', () => ({ default: axiosMock.api, authApi: axiosMock.authApi }))

function httpError(status: number, data: unknown = {}): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() }
  const response: AxiosResponse = { status, statusText: '', headers: {}, config, data }
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response)
}

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const VALID_PASSWORD = 'Clave#2026x'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('NewPasswordView', () => {
  it('un 429 al validar el enlace muestra "Demasiados intentos…", no el error crudo', async () => {
    axiosMock.api.post.mockRejectedValueOnce(
      httpError(429, { statusCode: 429, message: 'ThrottlerException: Too Many Requests' }),
    )

    renderWithProviders(<NewPasswordView />, { route: '/auth/new-password?token=abc' })

    expect(await screen.findByText(RATE_LIMIT_MESSAGE)).toBeInTheDocument()
    expect(screen.queryByText(/ThrottlerException|status code 429/)).not.toBeInTheDocument()
    expect(axiosMock.api.post).toHaveBeenCalledWith('/auth/validate-token', { token: 'abc' })
  })
})

describe('NewPasswordView: crear o restablecer', () => {
  it('sin intent: "Restablecer contraseña", como siempre', async () => {
    axiosMock.api.post.mockResolvedValueOnce({ data: 'ok' })
    renderWithProviders(<NewPasswordView />, { route: '/auth/new-password?token=abc' })

    expect(screen.getByRole('heading', { level: 1, name: 'Restablecer contraseña' })).toBeInTheDocument()
    expect(await screen.findByText('Ingresa tu nueva contraseña.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Actualizar contraseña' })).toBeInTheDocument()
    expect(screen.queryByText('Crea tu contraseña')).not.toBeInTheDocument()
  })

  it('con intent=activate: "Crea tu contraseña", bienvenida y "Crear contraseña y continuar"', async () => {
    axiosMock.api.post.mockResolvedValueOnce({ data: 'ok' })
    renderWithProviders(<NewPasswordView />, { route: '/auth/new-password?token=abc&intent=activate' })

    expect(screen.getByRole('heading', { level: 1, name: 'Crea tu contraseña' })).toBeInTheDocument()
    expect(await screen.findByText(/Es el último paso para activar tu cuenta/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Crear contraseña y continuar' })).toBeInTheDocument()
    expect(screen.getByLabelText('Repite la contraseña')).toBeInTheDocument()
  })

  it('los requisitos se marcan a medida que se cumplen', async () => {
    axiosMock.api.post.mockResolvedValueOnce({ data: 'ok' })
    const user = userEvent.setup()
    renderWithProviders(<NewPasswordView />, { route: '/auth/new-password?token=abc&intent=activate' })

    const requirements = await screen.findByRole('list', { name: 'Requisitos de la contraseña' })
    expect(requirements).toHaveTextContent('Un número (pendiente)')
    await user.type(screen.getByLabelText('Contraseña'), VALID_PASSWORD)
    expect(requirements).toHaveTextContent('Un número (cumplido)')
    expect(requirements).toHaveTextContent('Un símbolo, por ejemplo ! o # (cumplido)')
  })

  it('las contraseñas distintas no se guardan', async () => {
    axiosMock.api.post.mockResolvedValueOnce({ data: 'ok' })
    const user = userEvent.setup()
    renderWithProviders(<NewPasswordView />, { route: '/auth/new-password?token=abc&intent=activate' })

    await user.type(await screen.findByLabelText('Contraseña'), VALID_PASSWORD)
    await user.type(screen.getByLabelText('Repite la contraseña'), 'Otra#2026x')
    await user.click(screen.getByRole('button', { name: 'Crear contraseña y continuar' }))

    expect(await screen.findByText('Las contraseñas no coinciden')).toBeInTheDocument()
    expect(axiosMock.api.post).toHaveBeenCalledTimes(1)
  })

  it('al activar: guarda con el mismo endpoint y manda a iniciar sesión con un mensaje claro (sin sesión automática)', async () => {
    axiosMock.api.post.mockResolvedValueOnce({ data: 'ok' }).mockResolvedValueOnce({ data: 'Contraseña actualizada' })
    const user = userEvent.setup()
    renderWithProviders(<NewPasswordView />, { route: '/auth/new-password?token=abc&intent=activate' })

    await user.type(await screen.findByLabelText('Contraseña'), VALID_PASSWORD)
    await user.type(screen.getByLabelText('Repite la contraseña'), VALID_PASSWORD)
    await user.click(screen.getByRole('button', { name: 'Crear contraseña y continuar' }))

    await waitFor(() => expect(axiosMock.api.post).toHaveBeenCalledWith('/auth/reset-password', { token: 'abc', password: VALID_PASSWORD }))
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Tu cuenta quedó activa. Inicia sesión para continuar.'))
  })

  it('al restablecer: muestra el mensaje del servidor', async () => {
    axiosMock.api.post.mockResolvedValueOnce({ data: 'ok' }).mockResolvedValueOnce({ data: 'Contraseña actualizada' })
    const user = userEvent.setup()
    renderWithProviders(<NewPasswordView />, { route: '/auth/new-password?token=abc' })

    await user.type(await screen.findByLabelText('Nueva contraseña'), VALID_PASSWORD)
    await user.type(screen.getByLabelText('Confirmar contraseña'), VALID_PASSWORD)
    await user.click(screen.getByRole('button', { name: 'Actualizar contraseña' }))

    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Contraseña actualizada'))
  })

  it('un enlace sin token o vencido ofrece pedir otro', async () => {
    renderWithProviders(<NewPasswordView />, { route: '/auth/new-password?intent=activate' })

    expect(screen.getByText('Este enlace no incluye un token de recuperación válido.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Solicitar un nuevo enlace de recuperación' })).toHaveAttribute('href', '/auth/forgot-password')
  })
})

function LocationProbe() {
  const location = useLocation()
  return <p data-testid="location">{`${location.pathname}${location.search}`}</p>
}

describe('NewPasswordView: el token no queda en la barra de direcciones', () => {
  it('lo quita de la URL apenas se lee y valida igual (queda solo intent=activate)', async () => {
    axiosMock.api.post.mockResolvedValueOnce({ data: 'ok' })
    renderWithProviders(
      <>
        <NewPasswordView />
        <LocationProbe />
      </>,
      { route: '/auth/new-password?token=secreto&intent=activate' },
    )

    expect(await screen.findByText(/Es el último paso para activar tu cuenta/)).toBeInTheDocument()
    expect(screen.getByTestId('location')).toHaveTextContent('/auth/new-password?intent=activate')
    expect(screen.getByTestId('location').textContent).not.toContain('secreto')
    expect(axiosMock.api.post).toHaveBeenCalledWith('/auth/validate-token', { token: 'secreto' })
  })

  it('al restablecer no deja ningún parámetro', async () => {
    axiosMock.api.post.mockResolvedValueOnce({ data: 'ok' })
    renderWithProviders(
      <>
        <NewPasswordView />
        <LocationProbe />
      </>,
      { route: '/auth/new-password?token=secreto' },
    )

    expect(await screen.findByText('Ingresa tu nueva contraseña.')).toBeInTheDocument()
    expect(screen.getByTestId('location').textContent).toBe('/auth/new-password')
  })

  it('guarda con el token en memoria aunque la URL ya no lo tenga', async () => {
    axiosMock.api.post.mockResolvedValueOnce({ data: 'ok' }).mockResolvedValueOnce({ data: 'Contraseña actualizada' })
    const user = userEvent.setup()
    renderWithProviders(<NewPasswordView />, { route: '/auth/new-password?token=secreto' })

    await user.type(await screen.findByLabelText('Nueva contraseña'), VALID_PASSWORD)
    await user.type(screen.getByLabelText('Confirmar contraseña'), VALID_PASSWORD)
    await user.click(screen.getByRole('button', { name: 'Actualizar contraseña' }))

    await waitFor(() => expect(axiosMock.api.post).toHaveBeenCalledWith('/auth/reset-password', { token: 'secreto', password: VALID_PASSWORD }))
  })

  it('un refresco (URL sin token) muestra el estado "sin token" sin romperse ni validar', () => {
    renderWithProviders(<NewPasswordView />, { route: '/auth/new-password?intent=activate' })

    expect(screen.getByText('Este enlace no incluye un token de recuperación válido.')).toBeInTheDocument()
    expect(axiosMock.api.post).not.toHaveBeenCalled()
  })
})

describe('NewPasswordView: validación del enlace', () => {
  it('con StrictMode (doble montaje) valida una sola vez y muestra el formulario', async () => {
    axiosMock.api.post.mockResolvedValueOnce({ data: 'ok' })
    renderWithProviders(
      <StrictMode>
        <NewPasswordView />
      </StrictMode>,
      { route: '/auth/new-password?token=abc' },
    )

    expect(await screen.findByText('Ingresa tu nueva contraseña.')).toBeInTheDocument()
    expect(axiosMock.api.post).toHaveBeenCalledTimes(1)
  })

  it('activación con enlace vencido: texto propio, ayuda y sin enlace a recuperación', async () => {
    axiosMock.api.post.mockRejectedValueOnce(httpError(404, { message: 'Token no válido' }))
    renderWithProviders(<NewPasswordView />, { route: '/auth/new-password?token=abc&intent=activate' })

    expect(await screen.findByText('Tu enlace de activación no es válido o ya venció.')).toBeInTheDocument()
    expect(screen.getByText('Pídele a la administración que te lo reenvíe.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Solicitar un nuevo enlace de recuperación' })).not.toBeInTheDocument()
  })

  it('restablecer con enlace vencido: el texto de siempre y el enlace para pedir otro', async () => {
    axiosMock.api.post.mockRejectedValueOnce(httpError(404, { message: 'Token no válido' }))
    renderWithProviders(<NewPasswordView />, { route: '/auth/new-password?token=abc' })

    expect(await screen.findByText('Token no válido')).toBeInTheDocument()
    expect(screen.queryByText('Pídele a la administración que te lo reenvíe.')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Solicitar un nuevo enlace de recuperación' })).toBeInTheDocument()
  })
})
