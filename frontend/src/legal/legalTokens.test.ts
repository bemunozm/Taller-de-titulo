import { describe, expect, it } from 'vitest'
import { AI_PROVIDER_ABUSE_LOG_DAYS, R2_IMAGE_LIFECYCLE_DAYS, RETENTION_DAYS, RIGHTS_RESPONSE_DAYS } from '@/helpers/privacyPolicy'
import { LEGAL_TOKENS, UnknownLegalTokenError, applyLegalTokens, findLegalTokens } from './legalTokens'

describe('LEGAL_TOKENS', () => {
  it('derivan de las constantes del backend, sin repetir números', () => {
    expect(LEGAL_TOKENS['retention.images']).toBe(RETENTION_DAYS.images)
    expect(LEGAL_TOKENS['retention.visits']).toBe(RETENTION_DAYS.visits)
    expect(LEGAL_TOKENS['retention.audit']).toBe(RETENTION_DAYS.audit)
    expect(LEGAL_TOKENS['retention.invitationsClosed']).toBe(RETENTION_DAYS.invitationsClosed)
    expect(LEGAL_TOKENS.aiAbuseLogDays).toBe(AI_PROVIDER_ABUSE_LOG_DAYS)
    expect(LEGAL_TOKENS.rightsResponseDays).toBe(RIGHTS_RESPONSE_DAYS)
    expect(LEGAL_TOKENS.r2LifecycleDays).toBe(R2_IMAGE_LIFECYCLE_DAYS)
    // Una clave de RETENTION_DAYS que se agregue queda disponible sin tocar este módulo.
    for (const key of Object.keys(RETENTION_DAYS)) {
      expect(LEGAL_TOKENS).toHaveProperty([`retention.${key}`])
    }
  })
})

describe('applyLegalTokens', () => {
  it('reemplaza cada token por su número', () => {
    expect(applyLegalTokens('| Imágenes | {{retention.images}} días | y {{ rightsResponseDays }} corridos')).toBe(
      `| Imágenes | ${RETENTION_DAYS.images} días | y ${RIGHTS_RESPONSE_DAYS} corridos`,
    )
  })

  it('un token desconocido falla de forma explícita en desarrollo y en tests', () => {
    expect(() => applyLegalTokens('plazo {{retention.noExiste}}')).toThrowError(UnknownLegalTokenError)
    expect(() => applyLegalTokens('plazo {{retention.noExiste}}', { strict: true })).toThrowError('{{retention.noExiste}}')
  })

  it('las propiedades heredadas de Object no son tokens ({{constructor}}, {{toString}})', () => {
    expect(() => applyLegalTokens('{{constructor}}', { strict: true })).toThrowError(UnknownLegalTokenError)
    expect(() => applyLegalTokens('{{toString}}', { strict: true })).toThrowError(UnknownLegalTokenError)
    expect(() => applyLegalTokens('{{hasOwnProperty}}', { strict: true })).toThrowError(UnknownLegalTokenError)
    expect(applyLegalTokens('{{constructor}}', { strict: false })).toBe('—')
  })

  it('en producción no tumba la página: pinta un guion', () => {
    expect(applyLegalTokens('plazo {{retention.noExiste}} días', { strict: false })).toBe('plazo — días')
  })

  it('findLegalTokens lista los tokens sin repetir', () => {
    expect(findLegalTokens('{{a.b}} x {{a.b}} y {{c}}')).toEqual(['a.b', 'c'])
    expect(findLegalTokens('sin tokens [[CLAVE]]')).toEqual([])
  })
})
