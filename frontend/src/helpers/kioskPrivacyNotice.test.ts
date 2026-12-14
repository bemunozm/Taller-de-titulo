import { describe, expect, it } from 'vitest'
import { getKioskPrivacyNotice, getKioskPrivacyNoticeParts } from './kioskPrivacyNotice'
import { RETENTION_DAYS } from './privacyPolicy'

describe('aviso del kiosko (06-avisos-y-carteles.md §C.1)', () => {
  it('son cuatro oraciones: asistente de IA, voz, datos y plazo, responsable', () => {
    const parts = getKioskPrivacyNoticeParts({})
    expect(parts).toHaveLength(4)
    expect(parts[0]).toBe('Sofía es una asistente de inteligencia artificial, no una persona. Si lo prefieres, puedes pedir hablar con la conserjería.')
    expect(parts[1]).toBe(
      'Para gestionar tu visita, tu voz se procesa en tiempo real con un proveedor de IA en Estados Unidos (OpenAI). El audio no se guarda.',
    )
    expect(parts[2]).toBe(
      `Registramos tu nombre, RUT, teléfono, patente y motivo, y se los avisamos al residente que visitas. Se conservan ${RETENTION_DAYS.visits} días.`,
    )
  })

  it('sin configurar, el responsable y el correo tienen un respaldo honesto, sin "por completar"', () => {
    expect(getKioskPrivacyNoticeParts({})[3]).toBe(
      'Responsable: la comunidad de copropietarios del condominio. Pide tus derechos a la administración.',
    )
  })

  it('con la comunidad y el correo configurados los nombra', () => {
    const env = { VITE_LEGAL_PARTIES: '{"COMUNIDAD_NOMBRE":"Los Aromos"}', VITE_PRIVACY_CONTACT_EMAIL: 'privacidad@aromos.cl' }
    expect(getKioskPrivacyNoticeParts(env)[3]).toBe('Responsable: Comunidad Los Aromos. Tus derechos: privacidad@aromos.cl.')
    expect(getKioskPrivacyNotice(env)).toContain('Comunidad Los Aromos')
  })
})
