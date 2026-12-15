import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { CameraBlock } from '@/components/onboarding/device/CameraBlock'
import { PrivacyStep } from '@/components/onboarding/steps/PrivacyStep'
import { makeSessionUser } from '@/test/onboardingFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn() } }))

/**
 * Los textos del asistente no pueden prometer más de lo que dice la política: el reconocimiento del rostro es
 * opcional y solo con autorización. Solo se admiten las frases exactas que lo dicen; cualquier otra mención de
 * reconocimiento, rostro o biometría rompe la prueba.
 */
const FACE_RECOGNITION = /reconocimiento|facial|rostro|biom[eé]tric/i
const PRIVACY_FACE_TITLE = 'Reconocimiento de tu rostro'
const PRIVACY_FACE_BODY =
  'Solo se registra si tú lo autorizas aparte; es opcional y para mayores de 18 años. Donde el condominio activa la comparación en el acceso, el sistema procesa el rostro de todas las personas que cruzan, pero a quien no se registró no se le guarda el código del rostro. No usamos tu voz para identificarte.'
/** Nota bajo la casilla de aceptación (06-avisos-y-carteles.md §F.1). */
const PRIVACY_FACE_NOTE = 'El registro de tu rostro es opcional y se autoriza aparte, más adelante. Aceptar esta política no lo autoriza.'
const CAMERA_DESCRIPTION =
  'La usamos para tu foto de perfil y, si lo autorizas, para registrar tu rostro. Solo se enciende cuando tú lo pides.'

describe('Textos del asistente frente a la política de privacidad', () => {
  it('el bloque de cámara dice la frase exacta y no menciona el reconocimiento en ningún otro lugar', () => {
    const { container } = render(<CameraBlock />)
    const text = container.textContent ?? ''

    expect(text).toContain(CAMERA_DESCRIPTION)
    expect(text.replace(CAMERA_DESCRIPTION, '')).not.toMatch(FACE_RECOGNITION)
  })

  it('el resumen de privacidad dice la frase exacta del rostro y no menciona el reconocimiento en ningún otro lugar', () => {
    const { container } = renderWithProviders(<PrivacyStep user={makeSessionUser()} onNext={() => undefined} onBack={() => undefined} onSkip={() => undefined} goToStep={() => undefined} />)
    const text = container.textContent ?? ''

    expect(text).toContain(PRIVACY_FACE_TITLE)
    expect(text).toContain(PRIVACY_FACE_BODY)
    expect(text).toContain(PRIVACY_FACE_NOTE)
    expect(text.replace(PRIVACY_FACE_TITLE, '').replace(PRIVACY_FACE_BODY, '').replace(PRIVACY_FACE_NOTE, '')).not.toMatch(FACE_RECOGNITION)
    expect(text).not.toContain('No usamos reconocimiento facial')
  })

  it('el resumen no afirma más de lo que la política matiza: nombra a los proveedores y remite a ella', () => {
    const { container } = renderWithProviders(<PrivacyStep user={makeSessionUser()} onNext={() => undefined} onBack={() => undefined} onSkip={() => undefined} goToStep={() => undefined} />)
    const text = container.textContent ?? ''

    expect(text).not.toContain('nada más')
    expect(text).not.toContain('no vendemos')
    expect(text).toContain('con proveedores como OpenAI')
    expect(text).toContain('OpenAI')
    expect(text).toContain('La política los detalla uno por uno.')
    expect(screen.getByRole('link', { name: /Leer la política completa/ })).toHaveAttribute('href', '/privacy-policy')
  })
})
