import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { accessUser, CONCIERGE_PERMISSIONS } from '@/test/accessUsers'
import { makeSessionUser } from '@/test/onboardingFixtures'
import type { User } from '@/types/index'
import { PolicyNoticeBar } from './PolicyNoticeBar'

const auth = vi.hoisted(() => ({ user: null as unknown }))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: auth.user }) }))

function staff(overrides: Partial<User> = {}): User {
  return {
    ...makeSessionUser({
      onboardingCompletedAt: '2026-12-01T10:00:00.000Z',
      privacyPolicyAcceptedVersion: '4.0',
      currentPrivacyPolicyVersion: '5.0',
    }),
    roles: accessUser('Conserje', CONCIERGE_PERMISSIONS).roles as unknown as User['roles'],
    ...overrides,
  }
}

function Where() {
  const location = useLocation()
  const from = (location.state as { from?: string } | null)?.from ?? ''
  return <p data-testid="where">{`${location.pathname}|${from}`}</p>
}

function renderBar() {
  return render(
    <MemoryRouter initialEntries={['/cameras?grid=4']}>
      <Routes>
        <Route path="/cameras" element={<PolicyNoticeBar />} />
        <Route path="/policy-update" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  auth.user = staff()
})

describe('PolicyNoticeBar', () => {
  it('al personal con la política cambiada le muestra una línea con "Revisar", que lleva a /policy-update y recuerda dónde estaba', async () => {
    const user = userEvent.setup()
    renderBar()

    expect(screen.getByText('Actualizamos la política de privacidad.')).toBeInTheDocument()
    const link = screen.getByRole('link', { name: 'Revisar' })
    expect(link).toHaveAttribute('href', '/policy-update')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()

    await user.click(link)
    expect(screen.getByTestId('where')).toHaveTextContent('/policy-update|/cameras?grid=4')
  })

  it('a quien nunca la aceptó le dice "Revisa la política de privacidad."', () => {
    auth.user = staff({ privacyPolicyAcceptedVersion: null })
    renderBar()

    expect(screen.getByText('Revisa la política de privacidad.')).toBeInTheDocument()
  })

  it('si solo faltan las condiciones de uso lo dice', () => {
    auth.user = staff({ privacyPolicyAcceptedVersion: '5.0', termsAcceptedVersion: null })
    renderBar()

    expect(screen.getByText('Actualizamos las condiciones de uso.')).toBeInTheDocument()
  })

  it('no aparece si no hay nada pendiente, ni para el residente (a él lo bloquea la compuerta)', () => {
    auth.user = staff({ privacyPolicyAcceptedVersion: '5.0', termsAcceptedVersion: '1.0' })
    const { rerender } = renderBar()
    expect(screen.queryByRole('link', { name: 'Revisar' })).not.toBeInTheDocument()

    auth.user = staff({ roles: accessUser('Residente', ['visits.read']).roles as unknown as User['roles'] })
    rerender(
      <MemoryRouter initialEntries={['/cameras']}>
        <Routes>
          <Route path="/cameras" element={<PolicyNoticeBar />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.queryByRole('link', { name: 'Revisar' })).not.toBeInTheDocument()
  })
})
