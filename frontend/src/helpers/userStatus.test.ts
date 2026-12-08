import { describe, expect, it } from 'vitest'
import { ANON, CAMILA, IVAN, SOFIA } from '@/test/userFixtures'
import { describeAccountState, describeDisableWarning, formatDayMonth, getUserAnonymizationDate, resolveUserStatus } from './userStatus'

const NOW = new Date('2026-12-07T15:00:00.000Z')

describe('resolveUserStatus', () => {
  it('manda el status del servidor', () => {
    expect(resolveUserStatus({ status: 'pending', emailVerified: true })).toBe('pending')
  })

  it('sin status, lo deduce en el mismo orden que el servidor', () => {
    expect(resolveUserStatus({ anonymizedAt: '2026-01-01', deletedAt: '2025-12-01', emailVerified: false })).toBe('anonymized')
    expect(resolveUserStatus({ deletedAt: '2025-12-01', emailVerified: false })).toBe('disabled')
    expect(resolveUserStatus({ emailVerified: false })).toBe('pending')
    expect(resolveUserStatus({ emailVerified: true })).toBe('active')
  })
})

describe('formatDayMonth', () => {
  it('omite el año si es el actual y lo agrega si no', () => {
    expect(formatDayMonth(new Date('2026-12-02T12:00:00.000Z'), NOW)).toBe('2 de diciembre')
    expect(formatDayMonth(new Date('2027-01-06T12:00:00.000Z'), NOW)).toBe('6 de enero de 2027')
  })
})

describe('describeAccountState', () => {
  it('activa: cuándo activó la cuenta', () => {
    expect(describeAccountState(CAMILA, NOW)).toMatchObject({
      tone: 'success',
      title: 'Cuenta activa',
      description: 'Activó su cuenta el 14 de marzo de 2024.',
    })
  })

  it('activa sin fecha de activación (cuenta antigua): no inventa una', () => {
    expect(describeAccountState({ ...CAMILA, activatedAt: null }, NOW).description).toBe('Ya puede entrar con su contraseña.')
  })

  it('por activar: cuándo salió el correo', () => {
    expect(describeAccountState(SOFIA, NOW)).toMatchObject({
      tone: 'warning',
      title: 'Aún no activa su cuenta',
      description: 'Le enviamos un correo el 2 de diciembre para que cree su contraseña. Hasta entonces no puede entrar.',
    })
  })

  it('por activar sin envío registrado: invita a reenviar', () => {
    expect(describeAccountState({ ...SOFIA, activationEmailSentAt: null }, NOW).description).toContain('Reenvíalo')
  })

  it('deshabilitada: la fecha en que sus datos se borran (baja + 30 días)', () => {
    expect(describeAccountState(IVAN, NOW)).toMatchObject({
      tone: 'danger',
      title: 'Deshabilitada: no puede entrar',
      description: 'Si no la habilitas, el 6 de enero de 2027 sus datos se borran para siempre y sus vehículos se eliminan.',
    })
  })

  it('anonimizada: cuándo se borraron sus datos', () => {
    expect(describeAccountState(ANON, NOW)).toMatchObject({
      tone: 'muted',
      title: 'Cuenta anonimizada',
      description: 'Sus datos se borraron el 6 de enero. Sus visitas quedan a nombre de "Usuario eliminado".',
    })
  })
})

describe('fecha de anonimización', () => {
  it('es la baja más los días de retención', () => {
    expect(getUserAnonymizationDate(IVAN)?.toISOString().slice(0, 10)).toBe('2027-01-06')
    expect(getUserAnonymizationDate(CAMILA)).toBeNull()
  })

  it('el aviso de deshabilitar dice la fecha exacta y qué se borra', () => {
    const text = describeDisableWarning(NOW)
    expect(text).toContain('en 30 días (el 6 de enero de 2027)')
    expect(text).toContain('se anonimiza de forma irreversible')
    expect(text).toContain('nombre, correo, RUT, teléfono y foto')
    expect(text).toContain('Sus vehículos se borran')
  })
})
