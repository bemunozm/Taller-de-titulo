import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getUserActions, type UserActions } from '@/helpers/userActions'
import { renderWithProviders } from '@/test/renderWithProviders'
import { ANON, CAMILA, IVAN, ROLES, SELF, SELF_ID, SOFIA } from '@/test/userFixtures'
import type { UserListItem } from '@/types/userAdmin'
import { UserPanel, type ResendState, type UserPanelProps } from './UserPanel'

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn() } }))

const media = vi.hoisted(() => ({ isDesktop: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => media.isDesktop }))

const NOW = new Date('2026-12-07T15:00:00.000Z')
const IDLE: ResendState = { pending: false, sent: false, error: null }
const ADMIN = { id: SELF_ID, isSuperAdmin: false, permissions: ['users.read', 'users.update', 'visits.read', 'condominium.view-all'], canUpdate: true, canErase: true }

function renderPanel(user: UserListItem, overrides: Partial<UserPanelProps> = {}, actions?: UserActions) {
  const handlers = {
    onClose: vi.fn(),
    onEdit: vi.fn(),
    onDisable: vi.fn(),
    onEnable: vi.fn(),
    onResend: vi.fn(),
    onErase: vi.fn(),
  }
  renderWithProviders(
    <UserPanel
      user={user}
      actions={actions ?? getUserActions(user, ADMIN, ROLES)}
      now={NOW}
      familyHref="/settings/families?family=fam"
      resend={IDLE}
      enabling={false}
      {...handlers}
      {...overrides}
    />,
  )
  return handlers
}

beforeEach(() => {
  media.isDesktop = true
})

describe('UserPanel: estados de la cuenta', () => {
  it('activa: frase de estado, datos, "Vive en" con enlace a la familia y las acciones', () => {
    renderPanel(CAMILA)

    const panel = within(screen.getByRole('complementary', { name: 'Detalle del usuario' }))
    expect(panel.getByRole('heading', { name: 'Camila Rojas' })).toBeInTheDocument()
    expect(panel.getByText('camila.rojas@correo.cl')).toBeInTheDocument()
    expect(panel.getByText('Cuenta activa')).toBeInTheDocument()
    expect(panel.getByText('Activó su cuenta el 14 de marzo de 2024.')).toBeInTheDocument()
    expect(panel.getByText('Roles').nextSibling).toHaveTextContent('Residente')
    expect(panel.getByText('RUT').nextSibling).toHaveTextContent('15.234.567-4')
    expect(panel.getByText('Teléfono').nextSibling).toHaveTextContent('+56981234567')
    expect(panel.getByText('Edad').nextSibling).toHaveTextContent('38 años')
    expect(panel.getByText('Registrada el').nextSibling).toHaveTextContent('10 de marzo de 2024')
    expect(panel.getByText('VIVE EN')).toBeInTheDocument()
    expect(panel.getByText('Familia Rojas Pérez')).toBeInTheDocument()
    expect(panel.getByText('Casa 14')).toBeInTheDocument()
    expect(panel.getByRole('link', { name: /Ver la familia/ })).toHaveAttribute('href', '/settings/families?family=fam')
    expect(panel.getByRole('button', { name: 'Deshabilitar' })).toBeInTheDocument()
    expect(panel.getByRole('button', { name: 'Editar' })).toBeInTheDocument()
    expect(panel.queryByRole('button', { name: 'Reenviar el correo' })).not.toBeInTheDocument()
    expect(panel.queryByRole('button', { name: 'Habilitar' })).not.toBeInTheDocument()
  })

  it('por activar: la frase con la fecha de envío y "Reenviar el correo" dentro del bloque', async () => {
    const handlers = renderPanel(SOFIA)

    expect(screen.getByText('Aún no activa su cuenta')).toBeInTheDocument()
    expect(screen.getByText(/Le enviamos un correo el 2 de diciembre/)).toBeInTheDocument()
    expect(screen.getByText('Teléfono').nextSibling).toHaveTextContent('Sin teléfono')
    await userEvent.click(screen.getByRole('button', { name: 'Reenviar el correo' }))
    expect(handlers.onResend).toHaveBeenCalledWith(SOFIA)
  })

  it('tras reenviar confirma "Correo reenviado" y quita el botón', () => {
    renderPanel(SOFIA, { resend: { pending: false, sent: true, error: null } })

    expect(screen.getByText('Correo reenviado')).toBeInTheDocument()
    expect(screen.getByText('Le llegará en unos minutos a sofia.rojas@correo.cl.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reenviar el correo' })).not.toBeInTheDocument()
  })

  it('el error del reenvío (429) se ve en el panel', () => {
    renderPanel(SOFIA, { resend: { pending: false, sent: false, error: 'Ya reenviamos el correo hace un momento.' } })

    expect(screen.getByRole('alert')).toHaveTextContent('Ya reenviamos el correo hace un momento.')
  })

  it('deshabilitada: cuándo se borran sus datos, quién la deshabilitó, habilitar y borrar ahora', async () => {
    const handlers = renderPanel(IVAN)

    expect(screen.getByText('Deshabilitada: no puede entrar')).toBeInTheDocument()
    expect(screen.getByText(/el 6 de enero de 2027 sus datos se borran para siempre/)).toBeInTheDocument()
    expect(screen.getByText('Deshabilitada').nextSibling).toHaveTextContent('7 de diciembre')
    expect(screen.getByText('Por').nextSibling).toHaveTextContent('Benjamín Muñoz')
    expect(screen.getByText('VIVÍA EN')).toBeInTheDocument()
    expect(screen.getByText('Sin unidad')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Editar' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Habilitar' }))
    expect(handlers.onEnable).toHaveBeenCalledWith(IVAN)
    await userEvent.click(screen.getByRole('button', { name: 'Borrar sus datos ahora' }))
    expect(handlers.onErase).toHaveBeenCalledWith(IVAN)
  })

  it('deshabilitada sin privacy.manage: puede habilitar, pero no ve "Borrar sus datos ahora"', () => {
    renderPanel(IVAN, {}, getUserActions(IVAN, { ...ADMIN, canErase: false }, ROLES))

    expect(screen.getByRole('button', { name: 'Habilitar' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Borrar sus datos ahora' })).not.toBeInTheDocument()
  })

  it('anonimizada: sin datos ni acciones, solo la frase', () => {
    renderPanel(ANON)

    expect(screen.getByText('Cuenta anonimizada')).toBeInTheDocument()
    expect(screen.getByText(/Sus datos se borraron el 6 de enero/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Deshabilitar|Editar|Habilitar|Borrar/ })).not.toBeInTheDocument()
    expect(screen.queryByText('VIVE EN')).not.toBeInTheDocument()
  })
})

describe('UserPanel: por qué no hay acciones, a la vista', () => {
  it('una cuenta con más permisos: el motivo está en el panel, no en un tooltip', () => {
    const limited = { ...ADMIN, permissions: ['users.read', 'users.update'] }
    const admin = { ...CAMILA, roles: [{ id: ROLES[0].id, name: 'Administrador' }] }
    renderPanel(admin, {}, getUserActions(admin, limited, ROLES))

    expect(screen.getByText('Tiene permisos que tu cuenta no tiene. Solo alguien con esos permisos puede modificarla.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Deshabilitar|Editar/ })).not.toBeInTheDocument()
  })

  it('la propia cuenta: "Tú", se edita pero no se deshabilita, y lo dice', () => {
    const own = { ...ADMIN, permissions: ['users.read', 'users.update', 'users.create', 'condominium.view-all', 'visits.read'] }
    renderPanel(SELF, {}, getUserActions(SELF, own, ROLES))

    expect(screen.getByText('Tú')).toBeInTheDocument()
    expect(screen.getByText(/no puedes deshabilitarla ni cambiar tus propios roles/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Editar' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Deshabilitar' })).not.toBeInTheDocument()
  })

  it('el correo largo se corta con puntos suspensivos y conserva el texto completo en title', () => {
    const long = { ...CAMILA, email: 'una.persona.con.un.correo.larguisimo@dominio-de-prueba-muy-largo.example.cl' }
    renderPanel(long)

    expect(screen.getByText(long.email)).toHaveClass('truncate')
    expect(screen.getByText(long.email)).toHaveAttribute('title', long.email)
  })
})

describe('UserPanel: celular', () => {
  beforeEach(() => {
    media.isDesktop = false
  })

  it('detalle a pantalla completa con el pie fijo: activa -> Deshabilitar y Editar', () => {
    renderPanel(CAMILA)

    const page = within(screen.getByRole('dialog', { name: 'Detalle del usuario' }))
    expect(page.getByRole('heading', { name: 'Camila Rojas' })).toBeInTheDocument()
    expect(page.getByRole('button', { name: 'Deshabilitar' })).toBeInTheDocument()
    expect(page.getByRole('button', { name: 'Editar' })).toBeInTheDocument()
  })

  it('por activar: "Reenviar el correo" va en el pie, una sola vez', async () => {
    const handlers = renderPanel(SOFIA)

    expect(screen.getAllByRole('button', { name: 'Reenviar el correo' })).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: 'Reenviar el correo' }))
    expect(handlers.onResend).toHaveBeenCalledWith(SOFIA)
  })

  it('deshabilitada: Habilitar y "Borrar sus datos ahora" en el pie', () => {
    renderPanel(IVAN)

    expect(screen.getByRole('button', { name: 'Habilitar' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Borrar sus datos ahora' })).toBeInTheDocument()
  })

  it('"Volver" cierra el detalle', async () => {
    const handlers = renderPanel(CAMILA)

    await userEvent.click(screen.getByRole('button', { name: 'Volver' }))
    expect(handlers.onClose).toHaveBeenCalled()
  })
})

describe('UserPanel: invitado por', () => {
  it('si la cuenta nació de la solicitud de un titular, dice quién la invitó', () => {
    renderPanel({ ...CAMILA, invitedBy: { id: 'tit-1', name: 'Roberto Rojas' } })

    const panel = within(screen.getByRole('complementary', { name: 'Detalle del usuario' }))
    expect(panel.getByText('Invitado por').nextSibling).toHaveTextContent('Roberto Rojas')
  })

  it('sin invitador (la creó la administración) o sin el dato no muestra la fila', () => {
    renderPanel({ ...CAMILA, invitedBy: null })
    expect(screen.queryByText('Invitado por')).not.toBeInTheDocument()
  })

  it('un backend que no manda invitedBy no rompe el panel', () => {
    renderPanel(CAMILA)
    expect(screen.queryByText('Invitado por')).not.toBeInTheDocument()
  })
})
