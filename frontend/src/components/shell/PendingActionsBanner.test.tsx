import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { accessUser, CONCIERGE_PERMISSIONS } from '@/test/accessUsers'
import { CURRENT_CONSENT, makeBiometricStateWire, makeEnrollment } from '@/test/biometricsFixtures'
import { acceptedPrivacy } from '@/test/onboardingFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { User } from '@/types/index'
import { INVITE_SNOOZE_MS, inviteSnoozeKey } from '@/helpers/pendingActions'
import { PendingActionsBanner } from './PendingActionsBanner'

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), delete: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

const auth = vi.hoisted(() => ({ user: null as unknown }))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: auth.user }) }))

function resident(overrides: Partial<User> = {}): User {
  return {
    ...acceptedPrivacy({ onboardingCompletedAt: '2026-12-01T10:00:00.000Z' }),
    roles: accessUser('Residente', ['visits.read', 'biometrics.manage-own']).roles as unknown as User['roles'],
    ...overrides,
  }
}

function staff(overrides: Partial<User> = {}): User {
  return {
    ...acceptedPrivacy({ onboardingCompletedAt: '2026-12-01T10:00:00.000Z' }),
    roles: accessUser('Conserje', [...CONCIERGE_PERMISSIONS, 'biometrics.manage-own']).roles as unknown as User['roles'],
    ...overrides,
  }
}

const OUTDATED = { consent: { ...CURRENT_CONSENT, textVersion: '1.0', current: false }, enrollments: [makeEnrollment('front')] }
const INCOMPLETE = { consent: { ...CURRENT_CONSENT }, enrollments: [makeEnrollment('front')] }

function serve(overrides: Record<string, unknown> = {}) {
  apiMock.get.mockResolvedValue({ data: makeBiometricStateWire(overrides) })
}

function Where() {
  const location = useLocation()
  const from = (location.state as { from?: string } | null)?.from ?? ''
  return <p data-testid="where">{`${location.pathname}${location.hash}|${from}`}</p>
}

function renderBanner(route = '/visits') {
  return renderWithProviders(
    <Routes>
      <Route path="/visits" element={<PendingActionsBanner />} />
      <Route path="/resident" element={<PendingActionsBanner />} />
      <Route path="/my-profile" element={<><PendingActionsBanner /><Where /></>} />
      <Route path="/policy-update" element={<Where />} />
    </Routes>,
    { route },
  )
}

const banner = () => screen.queryByRole('complementary', { name: 'Pendientes de tu cuenta' })

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  auth.user = resident()
  serve()
})

describe('PendingActionsBanner: autorización del rostro', () => {
  it('autorización desactualizada: aviso persistente que lleva directo a la sección Rostro', async () => {
    serve(OUTDATED)
    const user = userEvent.setup()
    renderBanner()

    expect(await screen.findByText('Tu autorización del reconocimiento en el acceso cambió. Revísala para que la puerta te reconozca.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ahora no' })).not.toBeInTheDocument()
    const link = screen.getByRole('link', { name: 'Revisar' })
    expect(link).toHaveAttribute('href', '/my-profile#reconocimiento')

    await user.click(link)
    expect(screen.getByTestId('where')).toHaveTextContent('/my-profile#reconocimiento|')
    // Ya dentro de la sección, el aviso no se repite.
    expect(banner()).not.toBeInTheDocument()
  })

  it('registro incompleto: dice cuántas fotos faltan y no se puede descartar', async () => {
    serve(INCOMPLETE)
    renderBanner()

    expect(await screen.findByText('Te faltan 2 fotos de tu rostro para que la puerta te reconozca.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Completar' })).toHaveAttribute('href', '/my-profile#reconocimiento')
    expect(screen.queryByRole('button', { name: 'Ahora no' })).not.toBeInTheDocument()
  })

  it('nunca autorizó: invitación (no obligación) con "Ahora no", que se recuerda 30 días', async () => {
    const user = userEvent.setup()
    const { unmount } = renderBanner()

    expect(await screen.findByText('Si quieres, la puerta peatonal puede reconocerte por tu rostro. Es opcional.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Conocer' })).toHaveAttribute('href', '/my-profile#reconocimiento')

    await user.click(screen.getByRole('button', { name: 'Ahora no' }))
    expect(banner()).not.toBeInTheDocument()
    expect(window.localStorage.getItem(inviteSnoozeKey(resident().id))).not.toBeNull()
    unmount()

    // Otra visita dentro de los 30 días: sigue sin aparecer.
    renderBanner()
    await waitFor(() => expect(apiMock.get).toHaveBeenCalledTimes(2))
    expect(banner()).not.toBeInTheDocument()
  })

  it('pasados 30 días la invitación vuelve', async () => {
    window.localStorage.setItem(inviteSnoozeKey(resident().id), String(Date.now() - INVITE_SNOOZE_MS - 1000))
    renderBanner()

    expect(await screen.findByText('Si quieres, la puerta peatonal puede reconocerte por tu rostro. Es opcional.')).toBeInTheDocument()
  })

  it('un valor ilegible en el almacenamiento no la oculta', async () => {
    window.localStorage.setItem(inviteSnoozeKey(resident().id), 'basura')
    renderBanner()

    expect(await screen.findByText(/Es opcional/)).toBeInTheDocument()
  })

  it('en Inicio la tarjeta ya invita: el banner no repite la invitación, pero sí lo pendiente de verdad', async () => {
    renderBanner('/resident')
    await waitFor(() => expect(apiMock.get).toHaveBeenCalled())
    expect(banner()).not.toBeInTheDocument()
  })

  it('en Inicio el aviso de autorización desactualizada sí aparece', async () => {
    serve(OUTDATED)
    renderBanner('/resident')

    expect(await screen.findByText(/Tu autorización del reconocimiento/)).toBeInTheDocument()
  })

  it('con la invitación descartada en la tarjeta de Inicio tampoco aparece aquí', async () => {
    window.localStorage.setItem(`vigilia:onboarding-reminder-dismissed:v1:${resident().id}:face`, '1')
    renderBanner()

    await waitFor(() => expect(apiMock.get).toHaveBeenCalled())
    expect(banner()).not.toBeInTheDocument()
  })

  it('descartes guardados (tarjeta de Inicio o "Ahora no") no ocultan la autorización desactualizada ni las fotos incompletas', async () => {
    const id = resident().id
    window.localStorage.setItem(`vigilia:onboarding-reminder-dismissed:v1:${id}:face`, '1')
    window.localStorage.setItem(`vigilia:onboarding-reminder-dismissed:v1:${id}:face-review`, '1')
    window.localStorage.setItem(`vigilia:onboarding-reminder-dismissed:v1:${id}:face-finish`, '1')
    window.localStorage.setItem(inviteSnoozeKey(id), String(Date.now()))
    serve(OUTDATED)
    const first = renderBanner()
    expect(await screen.findByText(/Tu autorización del reconocimiento/)).toBeInTheDocument()
    first.unmount()

    serve(INCOMPLETE)
    renderBanner()
    expect(await screen.findByText(/Te faltan 2 fotos/)).toBeInTheDocument()
  })

  it('sin familia no se invita, pero quien ya empezó sigue viendo su aviso', async () => {
    auth.user = resident({ familyId: null })
    renderBanner()
    await waitFor(() => expect(apiMock.get).toHaveBeenCalled())
    expect(banner()).not.toBeInTheDocument()

    serve(OUTDATED)
    const second = renderBanner()
    expect(await second.findByText(/Tu autorización del reconocimiento/)).toBeInTheDocument()
  })

  it.each([
    ['función apagada', { enabled: false }],
    ['cuenta de menor de edad', { eligible: false, ineligibleReason: 'underage' }],
    ['cuenta no elegible', { eligible: false, ineligibleReason: 'unknown' }],
    ['rostro ya registrado', { consent: { ...CURRENT_CONSENT }, enrolled: true, enrollments: [makeEnrollment('front'), makeEnrollment('left'), makeEnrollment('right')] }],
  ])('sin banner: %s', async (_name, overrides) => {
    serve(overrides)
    renderBanner()

    await waitFor(() => expect(apiMock.get).toHaveBeenCalled())
    expect(banner()).not.toBeInTheDocument()
  })

  it('sin permiso para registrar el rostro no consulta nada ni muestra nada', () => {
    auth.user = resident({ roles: accessUser('Residente', ['visits.read']).roles as unknown as User['roles'] })
    renderBanner()

    expect(apiMock.get).not.toHaveBeenCalled()
    expect(banner()).not.toBeInTheDocument()
  })

  it('si el estado falla, no afirma nada', async () => {
    apiMock.get.mockRejectedValue(Object.assign(new Error('x'), { isAxiosError: true, response: { status: 500, data: {} } }))
    renderBanner()

    await waitFor(() => expect(apiMock.get).toHaveBeenCalled())
    expect(banner()).not.toBeInTheDocument()
  })
})

describe('PendingActionsBanner: política del personal', () => {
  beforeEach(() => {
    auth.user = staff({ privacyPolicyAcceptedVersion: '4.0', currentPrivacyPolicyVersion: '5.0' })
    serve({ enabled: false })
  })

  it('el personal con la política cambiada ve "Revisar", que lleva a /policy-update y recuerda dónde estaba', async () => {
    const user = userEvent.setup()
    renderBanner('/visits?grid=4')

    expect(screen.getByText('Actualizamos la política de privacidad.')).toBeInTheDocument()
    const link = screen.getByRole('link', { name: 'Revisar' })
    expect(link).toHaveAttribute('href', '/policy-update')
    expect(screen.queryByRole('button', { name: 'Ahora no' })).not.toBeInTheDocument()

    await user.click(link)
    expect(screen.getByTestId('where')).toHaveTextContent('/policy-update|/visits?grid=4')
  })

  it('a quien nunca la aceptó le dice "Revisa la política de privacidad."', () => {
    auth.user = staff({ privacyPolicyAcceptedVersion: null, currentPrivacyPolicyVersion: '5.0' })
    renderBanner()

    expect(screen.getByText('Revisa la política de privacidad.')).toBeInTheDocument()
  })

  it('si solo faltan las condiciones de uso lo dice', () => {
    auth.user = staff({ privacyPolicyAcceptedVersion: '5.0', currentPrivacyPolicyVersion: '5.0', termsAcceptedVersion: null })
    renderBanner()

    expect(screen.getByText('Actualizamos las condiciones de uso.')).toBeInTheDocument()
  })

  it('no aparece si no hay nada pendiente, ni para el residente (a él lo bloquea la compuerta)', async () => {
    auth.user = staff()
    const first = renderBanner()
    expect(banner()).not.toBeInTheDocument()
    first.unmount()

    auth.user = resident({ privacyPolicyAcceptedVersion: '4.0', currentPrivacyPolicyVersion: '5.0' })
    renderBanner()
    await waitFor(() => expect(apiMock.get).toHaveBeenCalled())
    expect(banner()).not.toBeInTheDocument()
  })

  it('con varios pendientes muestra el más prioritario y "y 1 más" despliega el resto', async () => {
    serve(OUTDATED)
    const user = userEvent.setup()
    renderBanner()

    const more = await screen.findByRole('button', { name: 'y 1 más' })
    expect(screen.getByText('Actualizamos la política de privacidad.')).toBeInTheDocument()
    expect(screen.queryByText(/Tu autorización del reconocimiento/)).not.toBeInTheDocument()
    expect(more).toHaveAttribute('aria-expanded', 'false')

    await user.click(more)
    expect(screen.getByText(/Tu autorización del reconocimiento/)).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: 'Revisar' })).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Ver menos' })).toHaveAttribute('aria-expanded', 'true')
  })
})

describe('PendingActionsBanner: plegar', () => {
  it('se pliega a una línea mientras dura la sesión y se vuelve a desplegar', async () => {
    serve(OUTDATED)
    const user = userEvent.setup()
    renderBanner()

    await screen.findByText(/Tu autorización del reconocimiento/)
    await user.click(screen.getByRole('button', { name: 'Ocultar pendientes' }))
    expect(screen.queryByText(/Tu autorización del reconocimiento/)).not.toBeInTheDocument()
    expect(screen.getByText('Tienes 1 pendiente.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Ver' }))
    expect(screen.getByText(/Tu autorización del reconocimiento/)).toBeInTheDocument()
  })
})
