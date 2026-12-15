import { useQuery } from '@tanstack/react-query'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { createTestQueryClient, renderWithProviders } from '@/test/renderWithProviders'
import type { User } from '@/types/index'
import type { EmailChangeCancelled, EmailChangeRequestForm, EmailChangeRequested } from '@/types/emailChange'
import { EmailChangeField } from './EmailChangeField'

const api = vi.hoisted(() => ({
  requestEmailChange: vi.fn<(form: EmailChangeRequestForm) => Promise<EmailChangeRequested>>(),
  cancelEmailChange: vi.fn<() => Promise<EmailChangeCancelled>>(),
  confirmEmailChange: vi.fn(),
}))
vi.mock('@/api/EmailChangeAPI', () => api)

const ME: User = {
  id: '11111111-1111-4111-8111-111111111111',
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

const MASKED = 'n•••@e•••.com'
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString()

/** El "servidor": lo que devolvería `GET /auth/user` después de cada acción. */
let serverUser: User

/** Igual que ProfileView: el usuario sale de la caché `['currentUser']` y la pantalla lo recibe por props. */
function Harness() {
  const { data } = useQuery<User>({ queryKey: ['currentUser'], queryFn: () => Promise.resolve(serverUser), staleTime: Infinity })
  return data ? <EmailChangeField user={data} /> : null
}

function renderField(user: User = ME) {
  serverUser = user
  const queryClient = createTestQueryClient()
  queryClient.setQueryData(['currentUser'], user)
  return { ...renderWithProviders(<Harness />, { queryClient }), queryClient }
}

async function openForm(user: ReturnType<typeof userEvent.setup>, name = 'Cambiar correo') {
  await user.click(screen.getByRole('button', { name }))
  return screen.getByRole('form', { name: 'Cambiar correo' })
}

async function fillAndSend(user: ReturnType<typeof userEvent.setup>, email: string, password: string) {
  await user.type(screen.getByLabelText('Correo nuevo'), email)
  await user.type(screen.getByLabelText('Tu contraseña actual'), password)
  await user.click(screen.getByRole('button', { name: 'Enviar enlace' }))
}

beforeEach(() => {
  vi.clearAllMocks()
  api.requestEmailChange.mockImplementation(async () => {
    const expires = inMinutes(60)
    serverUser = { ...serverUser, pendingEmail: MASKED, pendingEmailExpiresAt: expires }
    return { message: 'Te enviamos un enlace de confirmación a la dirección nueva.', pendingEmail: MASKED, pendingEmailExpiresAt: expires }
  })
  api.cancelEmailChange.mockImplementation(async () => {
    serverUser = { ...serverUser, pendingEmail: undefined, pendingEmailExpiresAt: undefined }
    return { message: 'Cancelamos el cambio de correo pendiente.', cancelled: true }
  })
})

describe('EmailChangeField: pedir el cambio', () => {
  it('muestra el correo actual como dato y abre el bloque en el lugar, con foco en el correo nuevo', async () => {
    const user = userEvent.setup()
    renderField()

    expect(screen.getByText('ana@example.com')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    const form = await openForm(user)

    expect(within(form).getByText('Si la dirección nueva puede usarse, le llegará un enlace. Tu correo cambia cuando lo confirmes.')).toBeInTheDocument()
    expect(screen.getByLabelText('Correo nuevo')).toHaveFocus()
    expect(screen.getByLabelText('Tu contraseña actual')).toHaveAttribute('type', 'password')
    expect(screen.queryByRole('button', { name: 'Cambiar correo' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Mostrar contraseña' }))
    expect(screen.getByLabelText('Tu contraseña actual')).toHaveAttribute('type', 'text')
  })

  it('con éxito cierra el bloque y deja el aviso de pendiente con el foco', async () => {
    const user = userEvent.setup()
    renderField()
    await openForm(user)

    await fillAndSend(user, '  nuevo@example.com ', 'Secreta#123')

    await waitFor(() => expect(api.requestEmailChange).toHaveBeenCalled())
    expect(api.requestEmailChange.mock.calls[0]?.[0]).toEqual({ newEmail: 'nuevo@example.com', currentPassword: 'Secreta#123' })
    expect(screen.queryByRole('form', { name: 'Cambiar correo' })).not.toBeInTheDocument()
    const notice = await screen.findByText(/Cambio pendiente/)
    const status = notice.closest('[role="status"]')
    expect(status).not.toBeNull()
    expect(status?.textContent).toMatch(
      /si la dirección n•••@e•••\.com puede usarse, le llegará un enlace\. Vence (a las \d{2}:\d{2}|el .+ a las \d{2}:\d{2})\. Si no llega en unos minutos, revisa el correo no deseado o prueba con otra dirección\./,
    )
    expect(status?.textContent).not.toContain('enviamos')
    await waitFor(() => expect(status).toHaveFocus())
    expect(screen.queryByRole('button', { name: 'Cambiar correo' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancelar cambio' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cambiar a otra dirección' })).toBeInTheDocument()
  })

  it('una contraseña incorrecta se marca bajo la contraseña y deja el bloque abierto con foco ahí', async () => {
    api.requestEmailChange.mockRejectedValueOnce(new ApiError('La contraseña no es correcta.', 400))
    const user = userEvent.setup()
    renderField()
    await openForm(user)

    await fillAndSend(user, 'nuevo@example.com', 'mala')

    const error = await screen.findByText('La contraseña no es correcta.')
    const password = screen.getByLabelText('Tu contraseña actual')
    expect(password).toHaveAttribute('aria-invalid', 'true')
    expect(password.getAttribute('aria-describedby')).toBe(error.id)
    await waitFor(() => expect(password).toHaveFocus())
    expect(screen.getByRole('form', { name: 'Cambiar correo' })).toBeInTheDocument()
    expect(screen.getByLabelText('Correo nuevo')).toHaveValue('nuevo@example.com')
  })

  it('escribir otra vez en el campo limpia su error', async () => {
    api.requestEmailChange.mockRejectedValueOnce(new ApiError('La contraseña no es correcta.', 400))
    const user = userEvent.setup()
    renderField()
    await openForm(user)
    await fillAndSend(user, 'nuevo@example.com', 'mala')
    await screen.findByText('La contraseña no es correcta.')

    await user.type(screen.getByLabelText('Tu contraseña actual'), 'x')

    expect(screen.queryByText('La contraseña no es correcta.')).not.toBeInTheDocument()
  })

  it('la misma dirección se rechaza sin llamar al servidor, sin importar mayúsculas', async () => {
    const user = userEvent.setup()
    renderField()
    await openForm(user)

    await fillAndSend(user, 'ANA@example.com', 'Secreta#123')

    expect(await screen.findByText('La dirección nueva es la misma que tu correo actual.')).toBeInTheDocument()
    expect(screen.getByLabelText('Correo nuevo')).toHaveAttribute('aria-invalid', 'true')
    expect(api.requestEmailChange).not.toHaveBeenCalled()
  })

  it('si el servidor responde que es la misma dirección, el error queda bajo el correo nuevo', async () => {
    api.requestEmailChange.mockRejectedValueOnce(new ApiError('La dirección nueva es la misma que tu correo actual.', 400))
    const user = userEvent.setup()
    renderField()
    await openForm(user)

    await fillAndSend(user, 'otra@example.com', 'Secreta#123')

    const error = await screen.findByText('La dirección nueva es la misma que tu correo actual.')
    expect(screen.getByLabelText('Correo nuevo').getAttribute('aria-describedby')).toBe(error.id)
  })

  it('valida el formato del correo y que la contraseña no esté vacía antes de enviar', async () => {
    const user = userEvent.setup()
    renderField()
    await openForm(user)

    await user.type(screen.getByLabelText('Correo nuevo'), 'no-es-un-correo')
    await user.click(screen.getByRole('button', { name: 'Enviar enlace' }))

    expect(await screen.findByText('Ese correo no es válido.')).toBeInTheDocument()
    expect(screen.getByText('Escribe tu contraseña actual.')).toBeInTheDocument()
    expect(api.requestEmailChange).not.toHaveBeenCalled()
  })

  it('el límite de intentos se avisa en general, con el mensaje del servidor', async () => {
    api.requestEmailChange.mockRejectedValueOnce(new ApiError('Pediste demasiados cambios de correo. Inténtalo de nuevo más tarde.', 429))
    const user = userEvent.setup()
    renderField()
    await openForm(user)

    await fillAndSend(user, 'nuevo@example.com', 'Secreta#123')

    const notice = await screen.findByText('Pediste demasiados cambios de correo. Inténtalo de nuevo más tarde.')
    expect(notice.closest('[role="alert"]')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Enviar enlace' })).toBeEnabled()
    expect(screen.getByLabelText('Tu contraseña actual')).not.toHaveAttribute('aria-invalid')
    expect(screen.getByRole('form', { name: 'Cambiar correo' })).toBeInTheDocument()
  })

  it('una cuenta sin contraseña recibe el aviso general del servidor', async () => {
    api.requestEmailChange.mockRejectedValueOnce(new ApiError('Tu cuenta aún no tiene contraseña. Actívala antes de cambiar el correo.', 400))
    const user = userEvent.setup()
    renderField()
    await openForm(user)

    await fillAndSend(user, 'nuevo@example.com', 'Secreta#123')

    expect(await screen.findByText('Tu cuenta aún no tiene contraseña. Actívala antes de cambiar el correo.')).toBeInTheDocument()
  })

  it('un 400 de validación en inglés no se muestra crudo', async () => {
    api.requestEmailChange.mockRejectedValueOnce(new ApiError('newEmail must be an email', 400))
    const user = userEvent.setup()
    renderField()
    await openForm(user)

    await fillAndSend(user, 'nuevo@example.com', 'Secreta#123')

    expect(await screen.findByText('No pudimos enviar el enlace. Inténtalo de nuevo.')).toBeInTheDocument()
    expect(screen.queryByText('newEmail must be an email')).not.toBeInTheDocument()
  })

  it('un 400 de validación del correo se muestra bajo "Correo nuevo", asociado al campo', async () => {
    api.requestEmailChange.mockRejectedValueOnce(new ApiError('El correo electrónico debe tener un formato válido', 400))
    const user = userEvent.setup()
    renderField()
    await openForm(user)

    await fillAndSend(user, 'nuevo@example.com', 'Secreta#123')

    const error = await screen.findByText('El correo electrónico debe tener un formato válido')
    const input = screen.getByLabelText('Correo nuevo')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input.getAttribute('aria-describedby')).toBe(error.id)
    await waitFor(() => expect(input).toHaveFocus())
    expect(screen.queryByText('No pudimos enviar el enlace. Inténtalo de nuevo.')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('un error general del servidor se anuncia como alerta, no como estado', async () => {
    api.requestEmailChange.mockRejectedValueOnce(new ApiError('Tu cuenta aún no tiene contraseña. Actívala antes de cambiar el correo.', 400))
    const user = userEvent.setup()
    renderField()
    await openForm(user)

    await fillAndSend(user, 'nuevo@example.com', 'Secreta#123')

    expect(await screen.findByRole('alert')).toHaveTextContent('Tu cuenta aún no tiene contraseña.')
  })

  it('un 429 con tiempo de espera deshabilita el envío mientras dure y muestra el mensaje del servidor', async () => {
    api.requestEmailChange.mockRejectedValueOnce(
      new ApiError('Demasiados intentos con la contraseña. Inténtalo más tarde.', 429, null, 1),
    )
    const user = userEvent.setup()
    renderField()
    await openForm(user)

    await fillAndSend(user, 'nuevo@example.com', 'mala')

    expect(await screen.findByRole('alert')).toHaveTextContent('Demasiados intentos con la contraseña. Inténtalo más tarde.')
    expect(screen.getByRole('button', { name: 'Enviar enlace' })).toBeDisabled()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Enviar enlace' })).toBeEnabled(), { timeout: 2500 })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('tras el éxito la contraseña no queda en el formulario ni en las variables de la mutación', async () => {
    const user = userEvent.setup()
    const { queryClient } = renderField()
    await openForm(user)

    await fillAndSend(user, 'nuevo@example.com', 'Secreta#123')

    await screen.findByText(/Cambio pendiente/)
    await waitFor(() => expect(JSON.stringify(queryClient.getMutationCache().getAll().map((m) => m.state.variables))).not.toContain('Secreta#123'))
    await openForm(user, 'Cambiar a otra dirección')
    expect(screen.getByLabelText('Tu contraseña actual')).toHaveValue('')
    expect(screen.getByLabelText('Correo nuevo')).toHaveValue('')
  })

  it('Cancelar cierra el bloque, borra lo escrito y devuelve el foco al botón', async () => {
    const user = userEvent.setup()
    renderField()
    await openForm(user)
    await user.type(screen.getByLabelText('Correo nuevo'), 'nuevo@example.com')

    await user.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('form', { name: 'Cambiar correo' })).not.toBeInTheDocument()
    const opener = screen.getByRole('button', { name: 'Cambiar correo' })
    await waitFor(() => expect(opener).toHaveFocus())
    await openForm(user)
    expect(screen.getByLabelText('Correo nuevo')).toHaveValue('')
    expect(api.requestEmailChange).not.toHaveBeenCalled()
  })
})

describe('EmailChangeField: cambio pendiente', () => {
  const PENDING: User = { ...ME, pendingEmail: MASKED, pendingEmailExpiresAt: inMinutes(40) }

  describe('con el reloj fijo (la hora de Chile del vencimiento no depende de cuándo corre el test)', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    const SUMMARY_TAIL = 'Si no llega en unos minutos, revisa el correo no deseado o prueba con otra dirección.'

    function pendingAt(now: string, minutes: number): User {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date(now))
      return { ...ME, pendingEmail: MASKED, pendingEmailExpiresAt: new Date(Date.now() + minutes * 60_000).toISOString() }
    }

    it('reemplaza el botón por el aviso sobrio con la dirección enmascarada y la hora de vencimiento', () => {
      // 12:00 en Chile (UTC-3 en diciembre); vence a las 12:40, el mismo día.
      renderField(pendingAt('2026-12-13T15:00:00Z', 40))

      const status = screen.getByText(/Cambio pendiente/).closest('[role="status"]')
      expect(status?.textContent).toMatch(
        new RegExp(
          `^Cambio pendiente: si la dirección n•••@e•••\\.com puede usarse, le llegará un enlace\\. Vence a las 12:40\\. ${SUMMARY_TAIL.replace(/\./g, '\\.')}`,
        ),
      )
      expect(screen.queryByRole('button', { name: 'Cambiar correo' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Reenviar/ })).not.toBeInTheDocument()
    })

    it('si vence después de medianoche (hora de Chile) incluye el día: "Vence el 14 dic a las 00:10"', () => {
      // 23:30 en Chile del 13 dic; vence 40 minutos después, ya el 14.
      renderField(pendingAt('2026-12-14T02:30:00Z', 40))

      const status = screen.getByText(/Cambio pendiente/).closest('[role="status"]')
      expect(status?.textContent).toContain('Vence el 14 dic a las 00:10.')
    })
  })

  it('un pendiente vencido no se muestra', () => {
    renderField({ ...ME, pendingEmail: MASKED, pendingEmailExpiresAt: inMinutes(-5) })

    expect(screen.queryByText(/Cambio pendiente/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cambiar correo' })).toBeInTheDocument()
  })

  it('cancelar pide confirmación en el lugar y luego avisa que se canceló', async () => {
    const user = userEvent.setup()
    renderField(PENDING)

    await user.click(screen.getByRole('button', { name: 'Cancelar cambio' }))
    expect(api.cancelEmailChange).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Confirmar cancelación' }))

    await waitFor(() => expect(api.cancelEmailChange).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByText(/Cambio pendiente/)).not.toBeInTheDocument())
    expect(await screen.findByText('Cancelamos el cambio de correo pendiente.')).toBeInTheDocument()
    const opener = screen.getByRole('button', { name: 'Cambiar correo' })
    await waitFor(() => expect(opener).toHaveFocus())
  })

  it('si no se puede cancelar lo dice y deja el aviso', async () => {
    api.cancelEmailChange.mockRejectedValueOnce(new ApiError('Internal server error', 500))
    const user = userEvent.setup()
    renderField(PENDING)

    await user.click(screen.getByRole('button', { name: 'Cancelar cambio' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar cancelación' }))

    expect(await screen.findByText('No pudimos cancelar el cambio de correo. Inténtalo de nuevo.')).toBeInTheDocument()
    expect(screen.getByText(/Cambio pendiente/)).toBeInTheDocument()
  })

  it('"Cambiar a otra dirección" abre el bloque y un pedido nuevo reemplaza al anterior', async () => {
    const user = userEvent.setup()
    renderField(PENDING)

    const form = await openForm(user, 'Cambiar a otra dirección')
    expect(within(form).getByText(/Un pedido nuevo reemplaza al anterior\./)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cancelar cambio' })).not.toBeInTheDocument()

    await fillAndSend(user, 'otra@example.com', 'Secreta#123')

    await waitFor(() => expect(api.requestEmailChange).toHaveBeenCalled())
    expect(api.requestEmailChange.mock.calls[0]?.[0]).toEqual({ newEmail: 'otra@example.com', currentPassword: 'Secreta#123' })
    expect(screen.queryByRole('form', { name: 'Cambiar correo' })).not.toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Cancelar cambio' })).toBeInTheDocument()
    expect(screen.getAllByText(/Cambio pendiente/)).toHaveLength(1)
  })

  it('si el servidor dice que ya no había nada pendiente lo cuenta tal cual y refresca las dos cachés del usuario', async () => {
    api.cancelEmailChange.mockImplementationOnce(async () => {
      serverUser = { ...serverUser, pendingEmail: undefined, pendingEmailExpiresAt: undefined }
      return { message: 'No había un cambio de correo pendiente.', cancelled: false }
    })
    const user = userEvent.setup()
    const { queryClient } = renderField(PENDING)
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    await user.click(screen.getByRole('button', { name: 'Cancelar cambio' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar cancelación' }))

    expect(await screen.findByText('Ese cambio ya no estaba pendiente. Revisa tu correo actual.')).toBeInTheDocument()
    expect(screen.queryByText('Cancelamos el cambio de correo pendiente.')).not.toBeInTheDocument()
    const keys = invalidate.mock.calls.map((call) => JSON.stringify(call[0]?.queryKey))
    expect(keys).toContain(JSON.stringify(['user']))
    expect(keys).toContain(JSON.stringify(['currentUser']))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cambiar correo' })).toHaveFocus())
  })

  it('cuando el pendiente vence con la pantalla abierta desaparece y avisa que el enlace venció', async () => {
    const user = userEvent.setup()
    // Vence en unos instantes: el reloj de la pantalla (cada 30 s) no alcanzaría a verlo, el aviso sí.
    renderField({ ...ME, pendingEmail: MASKED, pendingEmailExpiresAt: new Date(Date.now() + 600).toISOString() })
    expect(screen.getByText(/Cambio pendiente/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancelar cambio' }))
    expect(screen.getByRole('button', { name: 'Confirmar cancelación' })).toHaveFocus()

    expect(await screen.findByText('El enlace venció. Puedes pedir el cambio de nuevo.')).toBeInTheDocument()
    expect(screen.queryByText(/Cambio pendiente/)).not.toBeInTheDocument()
    const opener = screen.getByRole('button', { name: 'Cambiar correo' })
    await waitFor(() => expect(opener).toHaveFocus())
  })

  it('un pendiente ya vencido al cargar no avisa de nada', () => {
    renderField({ ...ME, pendingEmail: MASKED, pendingEmailExpiresAt: inMinutes(-5) })

    expect(screen.queryByText('El enlace venció. Puedes pedir el cambio de nuevo.')).not.toBeInTheDocument()
  })
})
