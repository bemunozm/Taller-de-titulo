import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { CameraBlock } from '@/components/onboarding/device/CameraBlock'
import { PrivacyStep } from '@/components/onboarding/steps/PrivacyStep'
import { makeSessionUser } from '@/test/onboardingFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn() } }))

/**
 * Los textos del asistente no pueden prometer lo que la política dice que no se hace: Vigilia no identifica
 * a nadie por su rostro ni su voz. Solo se admite la frase que lo niega.
 */
const FACE_RECOGNITION = /reconocimiento|facial|rostro|biom[eé]tric/i
const NEGATION = 'No usamos reconocimiento facial ni de voz para identificarte.'

describe('Textos del asistente frente a la política de privacidad', () => {
  it('el bloque de cámara solo habla de la foto de perfil y no menciona reconocimiento', () => {
    const { container } = render(<CameraBlock />)

    expect(container.textContent).toContain('La usamos para tu foto de perfil. Solo se enciende cuando tú lo pides.')
    expect(container.textContent).not.toMatch(FACE_RECOGNITION)
  })

  it('el resumen de privacidad solo menciona el reconocimiento para negarlo', () => {
    const { container } = renderWithProviders(<PrivacyStep user={makeSessionUser()} onNext={() => undefined} onBack={() => undefined} onSkip={() => undefined} goToStep={() => undefined} />)
    const text = container.textContent ?? ''

    expect(text).toContain(NEGATION)
    expect(text.replace(NEGATION, '')).not.toMatch(FACE_RECOGNITION)
  })

  it('el resumen no afirma más de lo que la política matiza: nombra a los proveedores y remite a ella', () => {
    const { container } = renderWithProviders(<PrivacyStep user={makeSessionUser()} onNext={() => undefined} onBack={() => undefined} onSkip={() => undefined} goToStep={() => undefined} />)
    const text = container.textContent ?? ''

    expect(text).not.toContain('nada más')
    expect(text).not.toContain('no vendemos')
    expect(text).toContain('proveedores que nos prestan servicio')
    expect(text).toContain('OpenAI')
    expect(text).toContain('La política los detalla uno por uno.')
    expect(screen.getByRole('link', { name: /Leer la política completa/ })).toHaveAttribute('href', '/privacy-policy')
  })
})
