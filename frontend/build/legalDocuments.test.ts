import { describe, expect, it } from 'vitest'
import { missingLegalParties } from './legalDocuments'

describe('missingLegalParties (aviso de release)', () => {
  it('sin configuración faltan las cinco claves', () => {
    expect(missingLegalParties({})).toEqual(['COMUNIDAD_NOMBRE', 'COMUNIDAD_RUT', 'CORREO_PRIVACIDAD', 'OPERADOR_RAZON_SOCIAL', 'OPERADOR_RUT'])
  })

  it('las variables de privacidad respaldan el nombre y el correo', () => {
    expect(
      missingLegalParties({ VITE_PRIVACY_CONTROLLER_NAME: 'Los Aromos', VITE_PRIVACY_CONTACT_EMAIL: 'p@a.cl' }),
    ).toEqual(['COMUNIDAD_RUT', 'OPERADOR_RAZON_SOCIAL', 'OPERADOR_RUT'])
  })

  it('un JSON completo no deja nada; uno inválido o vacío cuenta como faltante', () => {
    const all = JSON.stringify({ COMUNIDAD_NOMBRE: 'a', COMUNIDAD_RUT: 'b', CORREO_PRIVACIDAD: 'c', OPERADOR_RAZON_SOCIAL: 'd', OPERADOR_RUT: 'e' })
    expect(missingLegalParties({ VITE_LEGAL_PARTIES: all })).toEqual([])
    expect(missingLegalParties({ VITE_LEGAL_PARTIES: '{roto' })).toHaveLength(5)
    expect(missingLegalParties({ VITE_LEGAL_PARTIES: JSON.stringify({ COMUNIDAD_RUT: '  ' }) })).toContain('COMUNIDAD_RUT')
  })
})
