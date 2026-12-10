import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { InviteMemberPayload, InviteMemberResult } from '@/types/household'
import { InviteMemberSheet } from './InviteMemberSheet'

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn() } }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => true }))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const familyApi = vi.hoisted(() => ({
  inviteFamilyMember: vi.fn<(payload: InviteMemberPayload) => Promise<InviteMemberResult>>(),
}))
vi.mock('@/api/FamilyAPI', () => familyApi)

function renderSheet() {
  const onClose = vi.fn()
  const view = renderWithProviders(<InviteMemberSheet open onClose={onClose} />)
  return { onClose, ...view }
}

async function fillForm(overrides: { name?: string; rut?: string; email?: string } = {}) {
  await userEvent.type(screen.getByLabelText('Nombre completo'), overrides.name ?? 'Pedro Rojas')
  await userEvent.type(screen.getByLabelText('RUT'), overrides.rut ?? '123456785')
  await userEvent.type(screen.getByLabelText('Correo'), overrides.email ?? 'pedro@correo.cl')
}

const send = () => userEvent.click(screen.getByRole('button', { name: 'Enviar solicitud' }))

beforeEach(() => {
  vi.clearAllMocks()
  familyApi.inviteFamilyMember.mockResolvedValue({ id: 'inv-1', email: 'pedro@correo.cl' })
})

describe('InviteMemberSheet', () => {
  it('abre con el formulario y explica que es una solicitud que la administración aprueba', () => {
    renderSheet()

    expect(screen.getByRole('heading', { name: 'Invitar a un familiar' })).toBeInTheDocument()
    expect(screen.getByText(/Envía una solicitud: la administración la revisa y, si la aprueba, a esa persona le llega un correo/)).toBeInTheDocument()
  })

  it('enviar vacío muestra los errores en español, ligados a su campo, y no llama al servidor', async () => {
    renderSheet()

    await send()

    expect(await screen.findByText('Escribe el nombre completo.')).toBeInTheDocument()
    expect(screen.getByText('Escribe el RUT.')).toBeInTheDocument()
    expect(screen.getByText('Escribe el correo.')).toBeInTheDocument()
    const name = screen.getByLabelText('Nombre completo')
    expect(name).toHaveAttribute('aria-invalid', 'true')
    expect(name.getAttribute('aria-describedby')).toBe(screen.getByText('Escribe el nombre completo.').id)
    expect(familyApi.inviteFamilyMember).not.toHaveBeenCalled()
  })

  it('valida el RUT, el teléfono y la edad con los mismos mensajes que el alta de usuarios', async () => {
    renderSheet()
    await fillForm({ rut: '123456789' })
    await userEvent.type(screen.getByLabelText('Teléfono'), '123')
    await userEvent.type(screen.getByLabelText('Edad'), '15')

    await send()

    expect(await screen.findByText('Ese RUT no es válido. Ejemplo: 12.345.678-5.')).toBeInTheDocument()
    expect(screen.getByText(/Escribe un teléfono válido/)).toBeInTheDocument()
    expect(screen.getByText('La edad mínima es 16 años.')).toBeInTheDocument()
    expect(familyApi.inviteFamilyMember).not.toHaveBeenCalled()
  })

  it('éxito: envía el cuerpo del contrato, explica que falta la aprobación y deja enviar otra solicitud', async () => {
    const { onClose } = renderSheet()
    await fillForm()
    await userEvent.type(screen.getByLabelText('Teléfono'), '9 1234 5678')
    await userEvent.type(screen.getByLabelText('Edad'), '34')

    await send()

    await waitFor(() => expect(familyApi.inviteFamilyMember).toHaveBeenCalledTimes(1))
    // Solo los datos de la persona: el servidor fija el rol, la familia y quién es el titular.
    expect(familyApi.inviteFamilyMember.mock.calls[0]?.[0]).toEqual({
      rut: '12.345.678-5',
      name: 'Pedro Rojas',
      email: 'pedro@correo.cl',
      phone: '+56912345678',
      age: 34,
    })
    const sentHeading = await screen.findByRole('heading', { name: 'Solicitud enviada' })
    expect(sentHeading).toBeInTheDocument()
    // Al llegar, el foco va al título para que el lector de pantalla lo anuncie.
    expect(sentHeading).toHaveFocus()
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('Todavía no se crea ninguna cuenta')
    expect(status).toHaveTextContent('la administración debe aprobar tu solicitud antes de que llegue el correo de activación a pedro@correo.cl')

    await userEvent.click(screen.getByRole('button', { name: 'Enviar otra solicitud' }))
    expect(await screen.findByLabelText('Nombre completo')).toHaveValue('')

    await userEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('refresca el hogar tras enviar (la solicitud, el tope y el contador cambian)', async () => {
    const { queryClient } = renderSheet()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await fillForm()

    await send()

    await screen.findByRole('heading', { name: 'Solicitud enviada' })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['family'] })
  })

  it('403 (no es el titular): muestra el motivo y conserva lo escrito', async () => {
    familyApi.inviteFamilyMember.mockRejectedValue(new ApiError('Solo el titular del hogar puede invitar a otras personas.', 403))
    renderSheet()
    await fillForm()

    await send()

    expect(await screen.findByRole('alert')).toHaveTextContent('Solo el titular del hogar puede invitar a otras personas.')
    expect(screen.getByLabelText('Nombre completo')).toHaveValue('Pedro Rojas')
  })

  it('409 con el campo repetido: el error queda en el correo, no en un aviso general', async () => {
    familyApi.inviteFamilyMember.mockRejectedValue(new ApiError('Ya hay una solicitud con ese correo', 409, 'email'))
    renderSheet()
    await fillForm()

    await send()

    expect(await screen.findByText('Ya hay una solicitud o una persona de tu hogar con ese correo.')).toBeInTheDocument()
    expect(screen.getByLabelText('Correo')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('409 por RUT repetido y 400 por tope del hogar: el mensaje del servidor llega a la persona', async () => {
    familyApi.inviteFamilyMember.mockRejectedValueOnce(new ApiError('Ya hay una solicitud con ese RUT', 409, 'rut'))
    renderSheet()
    await fillForm()
    await send()
    expect(await screen.findByText('Ya hay una solicitud o una persona de tu hogar con ese RUT.')).toBeInTheDocument()

    familyApi.inviteFamilyMember.mockRejectedValueOnce(new ApiError('Tu hogar ya alcanzó el máximo de 4 personas.', 400))
    await send()
    expect(await screen.findByRole('alert')).toHaveTextContent('Tu hogar ya alcanzó el máximo de 4 personas.')
  })

  it('429: el límite por hora llega como un aviso en el formulario', async () => {
    familyApi.inviteFamilyMember.mockRejectedValue(new ApiError('Demasiados intentos. Espera un momento e intenta de nuevo.', 429))
    renderSheet()
    await fillForm()

    await send()

    expect(await screen.findByRole('alert')).toHaveTextContent('Demasiados intentos')
    expect(screen.getByLabelText('Nombre completo')).toHaveValue('Pedro Rojas')
  })

  it('mientras envía no se puede enviar dos veces', async () => {
    let resolve: (result: InviteMemberResult) => void = () => undefined
    familyApi.inviteFamilyMember.mockReturnValue(new Promise((done) => (resolve = done)))
    renderSheet()
    await fillForm()

    await send()
    const pending = await screen.findByRole('button', { name: 'Enviando…' })
    expect(pending).toBeDisabled()
    await userEvent.click(pending)
    expect(familyApi.inviteFamilyMember).toHaveBeenCalledTimes(1)

    resolve({ id: 'inv-1', email: 'pedro@correo.cl' })
    expect(await screen.findByRole('heading', { name: 'Solicitud enviada' })).toBeInTheDocument()
  })
})

describe('InviteMemberSheet: "Solicitud enviada"', () => {
  async function openSent() {
    renderSheet()
    await fillForm()
    await send()
    await screen.findByRole('heading', { name: 'Solicitud enviada' })
  }

  it('cuenta lo que sigue en tres pasos, con el nombre y el correo de la persona', async () => {
    await openSent()

    expect(screen.getByText(/Pediste sumar a/)).toHaveTextContent('Pediste sumar a Pedro Rojas a tu hogar.')
    expect(screen.getByText('Enviaste la solicitud')).toBeInTheDocument()
    expect(screen.getByText('La administración la revisa')).toBeInTheDocument()
    expect(screen.getByText('Pedro activa su cuenta')).toBeInTheDocument()
  })

  it('la animación es solo CSS con transform/opacity y está protegida con motion-safe (movimiento reducido la omite)', async () => {
    await openSent()

    const animated = Array.from(document.querySelectorAll<HTMLElement>('[class*="animate-confirm"], [class*="animate-confirm"] *'))
    expect(animated.length).toBeGreaterThan(0)
    for (const element of animated) {
      const classes = (element.getAttribute('class') ?? '').split(/\s+/).filter((name) => name.includes('animate-confirm'))
      for (const name of classes) expect(name.startsWith('motion-safe:')).toBe(true)
    }
    // El visto se dibuja con el trazo, no con otra propiedad.
    const check = document.querySelector('path[stroke-dasharray]')
    expect(check?.getAttribute('class')).toContain('motion-safe:animate-confirm-check')
  })

  it('"Listo" y "Enviar otra solicitud" están disponibles desde el primer instante (fuera de lo animado)', async () => {
    await openSent()

    const done = screen.getByRole('button', { name: 'Listo' })
    expect(done).toBeEnabled()
    expect(done.closest('[class*="animate-confirm"]')).toBeNull()
    expect(screen.getByRole('button', { name: 'Enviar otra solicitud' })).toBeEnabled()
  })
})
