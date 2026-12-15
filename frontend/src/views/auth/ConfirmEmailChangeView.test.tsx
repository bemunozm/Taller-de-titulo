import { StrictMode } from 'react'
import { Route, Routes, useLocation } from 'react-router-dom'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { createTestQueryClient, renderWithProviders } from '@/test/renderWithProviders'
import type { EmailChangeConfirmed } from '@/types/emailChange'
import type { User } from '@/types/index'
import ConfirmEmailChangeView from './ConfirmEmailChangeView'

const emailApi = vi.hoisted(() => ({
  confirmEmailChange: vi.fn<(token: string) => Promise<EmailChangeConfirmed>>(),
}))
vi.mock('@/api/EmailChangeAPI', () => emailApi)

const authApi = vi.hoisted(() => ({ getUser: vi.fn<() => Promise<User>>(), signOutUser: vi.fn<() => Promise<void>>() }))
vi.mock('@/api/AuthAPI', () => authApi)
vi.mock('@/services/WebSocketService', () => ({ webSocketService: { disconnect: vi.fn() } }))
vi.mock('@/services/pushDeviceSession', () => ({ releaseThisDevice: vi.fn().mockResolvedValue(undefined) }))

const INVALID_LINK = 'El enlace no es válido o ya venció. Pide el cambio de correo otra vez desde Mi perfil.'
const MASKED = 'n•••@e•••.com'
const TOKEN = 'token-de-prueba-0123456789'
const NETWORK_ERROR = 'No pudimos confirmar el cambio de correo. Revisa tu conexión e inténtalo de nuevo.'
const MISSING_LINK =
  'Este enlace ya se abrió o está incompleto. Si ya confirmaste el cambio, inicia sesión con la dirección nueva. Si no, pide otro desde Mi perfil.'

const ME: User = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Ana Residente',
  rut: '11.111.111-1',
  email: 'ana@example.com',
  phone: null,
  emailVerified: true,
  createdAt: new Date('2026-10-01T00:00:00Z'),
  updatedAt: new Date('2026-10-01T00:00:00Z'),
  deletedAt: null,
}

function confirmed(overrides: Partial<EmailChangeConfirmed> = {}): EmailChangeConfirmed {
  return { message: 'Tu correo se cambió.', email: MASKED, sessionKept: true, otherSessionsRevoked: true, ...overrides }
}

function LocationProbe() {
  const { pathname, search } = useLocation()
  return <output data-testid="location">{`${pathname}${search}`}</output>
}

function renderPage(search: string, { strict = false, queryClient }: { strict?: boolean; queryClient?: ReturnType<typeof createTestQueryClient> } = {}) {
  const page = (
    <Routes>
      <Route
        path="/auth/confirm-email-change"
        element={
          <>
            <ConfirmEmailChangeView />
            <LocationProbe />
          </>
        }
      />
      <Route path="/auth/login" element={<output data-testid="login-page">login</output>} />
    </Routes>
  )
  return renderWithProviders(strict ? <StrictMode>{page}</StrictMode> : page, { route: `/auth/confirm-email-change${search}`, queryClient })
}

/** Espera a que la consulta de sesión se resuelva: los botones que dependen de ella solo se ven después. */
async function waitForSession() {
  await waitFor(() => expect(authApi.getUser).toHaveBeenCalled())
}

async function clickConfirm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Confirmar este correo' }))
}

beforeEach(() => {
  vi.clearAllMocks()
  authApi.getUser.mockRejectedValue(new ApiError('Unauthorized', 401))
  authApi.signOutUser.mockResolvedValue(undefined)
})

describe('ConfirmEmailChangeView: antes del clic', () => {
  it('muestra la explicación y el botón, y NO llama al servidor al montar', async () => {
    renderPage(`?token=${TOKEN}`)

    expect(await screen.findByRole('heading', { name: 'Confirma tu correo nuevo' })).toBeInTheDocument()
    expect(
      screen.getByText(
        'Al confirmar, esta dirección pasará a ser el correo de tu cuenta de Vigilia. Si no pediste este cambio, cierra esta página: no pasará nada.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Confirmar este correo' })).toBeEnabled()
    expect(screen.getByRole('link', { name: 'No fui yo' })).toHaveAttribute('href', '/auth/login')
    await waitForSession()
    expect(emailApi.confirmEmailChange).not.toHaveBeenCalled()
  })

  it('tampoco llama al servidor con el árbol montado dos veces (StrictMode)', async () => {
    renderPage(`?token=${TOKEN}`, { strict: true })

    await screen.findByRole('button', { name: 'Confirmar este correo' })
    await waitForSession()
    expect(emailApi.confirmEmailChange).not.toHaveBeenCalled()
  })

  it('quita el token de la barra de direcciones y sigue ofreciendo confirmar', async () => {
    renderPage(`?token=${TOKEN}`)

    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/auth\/confirm-email-change$/))
    expect(screen.getByTestId('location').textContent).not.toContain(TOKEN)
    expect(screen.getByRole('button', { name: 'Confirmar este correo' })).toBeEnabled()
    expect(emailApi.confirmEmailChange).not.toHaveBeenCalled()
  })

  it('"No fui yo" lleva al login sin sesión y NO llama al servidor', async () => {
    const user = userEvent.setup()
    renderPage(`?token=${TOKEN}`)

    await user.click(await screen.findByRole('link', { name: 'No fui yo' }))

    expect(await screen.findByTestId('login-page')).toBeInTheDocument()
    expect(emailApi.confirmEmailChange).not.toHaveBeenCalled()
  })

  it('"No fui yo" con sesión abierta lleva a Mi perfil', async () => {
    authApi.getUser.mockResolvedValue(ME)
    renderPage(`?token=${TOKEN}`)

    await waitFor(() => expect(screen.getByRole('link', { name: 'No fui yo' })).toHaveAttribute('href', '/my-profile'))
    expect(emailApi.confirmEmailChange).not.toHaveBeenCalled()
  })
})

describe('ConfirmEmailChangeView: el clic', () => {
  it('confirma con el token UNA vez por clic y muestra el avance mientras envía', async () => {
    let resolve: (value: EmailChangeConfirmed) => void = () => undefined
    emailApi.confirmEmailChange.mockReturnValueOnce(new Promise((r) => (resolve = r)))
    const user = userEvent.setup()
    renderPage(`?token=${TOKEN}`)

    await clickConfirm(user)

    expect(emailApi.confirmEmailChange).toHaveBeenCalledTimes(1)
    expect(emailApi.confirmEmailChange).toHaveBeenCalledWith(TOKEN)
    const busy = screen.getByRole('button', { name: 'Confirmando…' })
    expect(busy).toBeDisabled()

    resolve(confirmed())
    expect(await screen.findByRole('heading', { name: 'Correo confirmado' })).toBeInTheDocument()
    expect(emailApi.confirmEmailChange).toHaveBeenCalledTimes(1)
  })

  it('un doble clic hace una sola petición', async () => {
    emailApi.confirmEmailChange.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(confirmed()), 30)))
    const user = userEvent.setup()
    renderPage(`?token=${TOKEN}`)

    await user.dblClick(await screen.findByRole('button', { name: 'Confirmar este correo' }))

    expect(await screen.findByRole('heading', { name: 'Correo confirmado' })).toBeInTheDocument()
    expect(emailApi.confirmEmailChange).toHaveBeenCalledTimes(1)
  })

  it('con la sesión conservada dice el correo nuevo, ofrece ir a Mi perfil y refresca al usuario', async () => {
    emailApi.confirmEmailChange.mockResolvedValueOnce(confirmed({ sessionKept: true }))
    authApi.getUser.mockResolvedValue(ME)
    const user = userEvent.setup()
    renderPage(`?token=${TOKEN}`)

    await clickConfirm(user)

    expect(await screen.findByRole('heading', { name: 'Correo confirmado' })).toBeInTheDocument()
    const status = screen.getByText(/Tu correo ahora es/).closest('[role="status"]')
    expect(status).toHaveTextContent(`Tu correo ahora es ${MASKED}.`)
    expect(status).not.toHaveTextContent('Inicia sesión con la dirección nueva')
    expect(screen.getByRole('link', { name: 'Ir a mi perfil' })).toHaveAttribute('href', '/my-profile')
    expect(screen.queryByRole('button', { name: /Cerrar sesión/ })).not.toBeInTheDocument()
    await waitFor(() => expect(authApi.getUser.mock.calls.length).toBeGreaterThanOrEqual(2))
  })

  it('sin la sesión conservada y sin otra cuenta pide iniciar sesión con la dirección nueva', async () => {
    emailApi.confirmEmailChange.mockResolvedValueOnce(confirmed({ sessionKept: false }))
    const user = userEvent.setup()
    renderPage(`?token=${TOKEN}`)
    await waitForSession()

    await clickConfirm(user)

    expect(await screen.findByRole('heading', { name: 'Correo confirmado' })).toBeInTheDocument()
    expect(screen.getByText(/Tu correo ahora es/).closest('[role="status"]')).toHaveTextContent(
      `Tu correo ahora es ${MASKED}. Inicia sesión con la dirección nueva.`,
    )
    expect(await screen.findByRole('link', { name: 'Iniciar sesión' })).toHaveAttribute('href', '/auth/login')
    expect(screen.queryByRole('link', { name: 'Ir a mi perfil' })).not.toBeInTheDocument()
    expect(screen.queryByText(/hay otra cuenta abierta/)).not.toBeInTheDocument()
    await waitFor(() => expect(authApi.getUser).toHaveBeenCalledTimes(1))
  })

  it('con OTRA cuenta abierta en el navegador ofrece cerrar esa sesión y luego va al login', async () => {
    emailApi.confirmEmailChange.mockResolvedValueOnce(confirmed({ sessionKept: false }))
    authApi.getUser.mockResolvedValue(ME)
    const user = userEvent.setup()
    renderPage(`?token=${TOKEN}`)
    await waitFor(() => expect(screen.getByRole('link', { name: 'No fui yo' })).toHaveAttribute('href', '/my-profile'))

    await clickConfirm(user)

    expect(await screen.findByText('En este navegador hay otra cuenta abierta. Cierra esa sesión para entrar con la dirección nueva.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Iniciar sesión' })).not.toBeInTheDocument()
    expect(authApi.signOutUser).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Cerrar sesión e iniciar con la dirección nueva' }))

    await waitFor(() => expect(authApi.signOutUser).toHaveBeenCalledTimes(1))
    expect(await screen.findByTestId('login-page')).toBeInTheDocument()
  })

  it('si no se pudieron cerrar las demás sesiones avisa que cambie la contraseña', async () => {
    emailApi.confirmEmailChange.mockResolvedValueOnce(confirmed({ otherSessionsRevoked: false }))
    const user = userEvent.setup()
    renderPage(`?token=${TOKEN}`)

    await clickConfirm(user)

    expect(await screen.findByText('No pudimos cerrar las demás sesiones abiertas. Cambia tu contraseña para cerrarlas.')).toBeInTheDocument()
  })

  it('con las sesiones cerradas no muestra ese aviso', async () => {
    emailApi.confirmEmailChange.mockResolvedValueOnce(confirmed({ otherSessionsRevoked: true }))
    const user = userEvent.setup()
    renderPage(`?token=${TOKEN}`)

    await clickConfirm(user)

    await screen.findByRole('heading', { name: 'Correo confirmado' })
    expect(screen.queryByText(/No pudimos cerrar las demás sesiones/)).not.toBeInTheDocument()
  })

  it('un enlace inválido muestra el mensaje del servidor como alerta y lleva a iniciar sesión sin sesión', async () => {
    emailApi.confirmEmailChange.mockRejectedValueOnce(new ApiError(INVALID_LINK, 400))
    const user = userEvent.setup()
    renderPage(`?token=${TOKEN}`)

    await clickConfirm(user)

    expect(await screen.findByRole('heading', { name: 'No pudimos confirmar el cambio' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(INVALID_LINK)
    expect(await screen.findByRole('link', { name: 'Iniciar sesión' })).toHaveAttribute('href', '/auth/login')
    expect(screen.queryByRole('button', { name: 'Intentar de nuevo' })).not.toBeInTheDocument()
    expect(screen.queryByText('Si ya confirmaste, inicia sesión con la dirección nueva.')).not.toBeInTheDocument()
  })

  it('un enlace inválido con sesión abierta lleva a Mi perfil', async () => {
    emailApi.confirmEmailChange.mockRejectedValueOnce(new ApiError(INVALID_LINK, 400))
    authApi.getUser.mockResolvedValue(ME)
    const user = userEvent.setup()
    renderPage(`?token=${TOKEN}`)
    await waitFor(() => expect(screen.getByRole('link', { name: 'No fui yo' })).toHaveAttribute('href', '/my-profile'))

    await clickConfirm(user)

    expect(await screen.findByRole('link', { name: 'Ir a Mi perfil' })).toHaveAttribute('href', '/my-profile')
  })

  it('un fallo de red permite reintentar con el mismo token, con otro clic', async () => {
    emailApi.confirmEmailChange.mockRejectedValueOnce(new ApiError(NETWORK_ERROR, null)).mockResolvedValueOnce(confirmed())
    const user = userEvent.setup()
    renderPage(`?token=${TOKEN}`)

    await clickConfirm(user)
    await user.click(await screen.findByRole('button', { name: 'Intentar de nuevo' }))

    expect(await screen.findByRole('heading', { name: 'Correo confirmado' })).toBeInTheDocument()
    expect(emailApi.confirmEmailChange).toHaveBeenCalledTimes(2)
    expect(emailApi.confirmEmailChange).toHaveBeenNthCalledWith(2, TOKEN)
  })

  it('un 400 tras un reintento por error de red avisa que quizá ya se confirmó', async () => {
    emailApi.confirmEmailChange.mockRejectedValueOnce(new ApiError(NETWORK_ERROR, null)).mockRejectedValueOnce(new ApiError(INVALID_LINK, 400))
    const user = userEvent.setup()
    renderPage(`?token=${TOKEN}`)

    await clickConfirm(user)
    await user.click(await screen.findByRole('button', { name: 'Intentar de nuevo' }))

    const alert = await screen.findByText(INVALID_LINK)
    expect(alert.closest('[role="alert"]')).toHaveTextContent('Si ya confirmaste, inicia sesión con la dirección nueva.')
  })

  it('un 400 directo, sin reintento previo, no agrega ese aviso', async () => {
    emailApi.confirmEmailChange.mockRejectedValueOnce(new ApiError(INVALID_LINK, 400))
    const user = userEvent.setup()
    renderPage(`?token=${TOKEN}`)

    await clickConfirm(user)

    await screen.findByText(INVALID_LINK)
    expect(screen.queryByText('Si ya confirmaste, inicia sesión con la dirección nueva.')).not.toBeInTheDocument()
  })

  it('al terminar el foco pasa al título, para que se anuncie el resultado', async () => {
    emailApi.confirmEmailChange.mockResolvedValueOnce(confirmed())
    const user = userEvent.setup()
    renderPage(`?token=${TOKEN}`)

    await clickConfirm(user)

    const heading = await screen.findByRole('heading', { name: 'Correo confirmado' })
    await waitFor(() => expect(heading).toHaveFocus())
  })

  it('el token no queda en la caché de mutaciones una vez resuelto, ni con éxito ni con rechazo', async () => {
    emailApi.confirmEmailChange.mockResolvedValueOnce(confirmed()).mockRejectedValueOnce(new ApiError(INVALID_LINK, 400))
    const user = userEvent.setup()
    const queryClient = createTestQueryClient()
    const first = renderPage(`?token=${TOKEN}`, { queryClient })
    await clickConfirm(user)
    await screen.findByRole('heading', { name: 'Correo confirmado' })
    first.unmount()
    renderPage(`?token=${TOKEN}`, { queryClient })
    await clickConfirm(user)
    await screen.findByText(INVALID_LINK)

    await waitFor(() => expect(JSON.stringify(queryClient.getMutationCache().getAll().map((mutation) => mutation.state.variables))).not.toContain(TOKEN))
  })

  it('una vez resuelto no queda el token a mano: recargar la página dice que el enlace ya se abrió', async () => {
    emailApi.confirmEmailChange.mockResolvedValueOnce(confirmed())
    const user = userEvent.setup()
    const first = renderPage(`?token=${TOKEN}`)
    await clickConfirm(user)
    await screen.findByRole('heading', { name: 'Correo confirmado' })
    first.unmount()

    renderPage('')

    expect(await screen.findByRole('heading', { name: 'Este enlace no se puede usar' })).toBeInTheDocument()
    expect(emailApi.confirmEmailChange).toHaveBeenCalledTimes(1)
  })
})

describe('ConfirmEmailChangeView: sin token', () => {
  it('explica que el enlace ya se abrió o está incompleto, sin el error genérico y sin llamar al servidor', async () => {
    renderPage('')

    expect(await screen.findByRole('heading', { name: 'Este enlace no se puede usar' })).toBeInTheDocument()
    expect(screen.getByText(MISSING_LINK)).toBeInTheDocument()
    expect(screen.queryByText(INVALID_LINK)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirmar este correo' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Intentar de nuevo' })).not.toBeInTheDocument()
    expect(await screen.findByRole('link', { name: 'Iniciar sesión' })).toHaveAttribute('href', '/auth/login')
    expect(emailApi.confirmEmailChange).not.toHaveBeenCalled()
  })

  it('con sesión abierta ofrece ir a Mi perfil', async () => {
    authApi.getUser.mockResolvedValue(ME)
    renderPage('')

    expect(await screen.findByRole('link', { name: 'Ir a Mi perfil' })).toHaveAttribute('href', '/my-profile')
    expect(emailApi.confirmEmailChange).not.toHaveBeenCalled()
  })

  it('un token vacío en la URL cuenta como sin token', async () => {
    renderPage('?token=')

    expect(await screen.findByRole('heading', { name: 'Este enlace no se puede usar' })).toBeInTheDocument()
    expect(emailApi.confirmEmailChange).not.toHaveBeenCalled()
  })
})
