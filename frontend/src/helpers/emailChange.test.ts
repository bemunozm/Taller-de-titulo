import { describe, expect, it } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { activePendingEmailChange, describeEmailChangeError, formatPendingExpiry, msUntilExpiry } from './emailChange'

describe('describeEmailChangeError', () => {
  it('la contraseña incorrecta va bajo la contraseña', () => {
    expect(describeEmailChangeError(new ApiError('La contraseña no es correcta.', 400))).toEqual({
      target: 'password',
      message: 'La contraseña no es correcta.',
      waitSeconds: null,
    })
  })

  it('la misma dirección va bajo el correo nuevo', () => {
    expect(describeEmailChangeError(new ApiError('La dirección nueva es la misma que tu correo actual.', 400)).target).toBe('email')
  })

  it('una cuenta sin contraseña, el límite y el resto son avisos generales', () => {
    expect(describeEmailChangeError(new ApiError('Tu cuenta aún no tiene contraseña. Actívala antes de cambiar el correo.', 400)).target).toBe('general')
    expect(describeEmailChangeError(new ApiError('Pediste demasiados cambios de correo. Inténtalo de nuevo más tarde.', 429))).toEqual({
      target: 'general',
      message: 'Pediste demasiados cambios de correo. Inténtalo de nuevo más tarde.',
      waitSeconds: null,
    })
    expect(describeEmailChangeError(new Error('boom'))).toEqual({
      target: 'general',
      message: 'No pudimos enviar el enlace. Inténtalo de nuevo.',
      waitSeconds: null,
    })
  })

  it('un 400 con texto técnico no se muestra crudo', () => {
    expect(describeEmailChangeError(new ApiError('newEmail must be an email', 400))).toEqual({
      target: 'general',
      message: 'No pudimos enviar el enlace. Inténtalo de nuevo.',
      waitSeconds: null,
    })
  })

  it('una validación del cuerpo en español va al campo que nombra', () => {
    expect(describeEmailChangeError(new ApiError('El correo electrónico debe tener un formato válido', 400))).toMatchObject({
      target: 'email',
      message: 'El correo electrónico debe tener un formato válido',
    })
    expect(describeEmailChangeError(new ApiError('La contraseña es requerida', 400)).target).toBe('password')
  })

  it('un 400 con el campo del cuerpo va a ese campo aunque el texto no lo nombre', () => {
    expect(describeEmailChangeError(new ApiError('Dirección demasiado larga', 400, 'newEmail')).target).toBe('email')
    expect(describeEmailChangeError(new ApiError('Valor demasiado largo', 400, 'currentPassword')).target).toBe('password')
  })

  it('una validación que nombra los dos campos o ninguno es un aviso general sin texto crudo', () => {
    expect(describeEmailChangeError(new ApiError('El correo no es válido. La contraseña es requerida', 400))).toMatchObject({ target: 'general', message: 'No pudimos enviar el enlace. Inténtalo de nuevo.' })
    expect(describeEmailChangeError(new ApiError('Algo salió mal', 400)).target).toBe('general')
  })

  it('un 429 lleva la espera que indicó el servidor', () => {
    expect(describeEmailChangeError(new ApiError('Pediste demasiados cambios de correo. Inténtalo de nuevo más tarde.', 429, null, 90)).waitSeconds).toBe(90)
    expect(describeEmailChangeError(new ApiError('x', 500, null, 90)).waitSeconds).toBeNull()
  })
})

describe('activePendingEmailChange', () => {
  const now = new Date('2026-12-13T14:00:00.000Z')

  it('devuelve el pendiente vigente', () => {
    expect(activePendingEmailChange({ pendingEmail: 'n•••@e•••.com', pendingEmailExpiresAt: '2026-12-13T14:40:00.000Z' }, now)).toEqual({
      email: 'n•••@e•••.com',
      expiresAt: '2026-12-13T14:40:00.000Z',
    })
  })

  it('no devuelve uno vencido, incompleto o con fecha inválida', () => {
    expect(activePendingEmailChange({ pendingEmail: 'n•••@e•••.com', pendingEmailExpiresAt: '2026-12-13T14:00:00.000Z' }, now)).toBeNull()
    expect(activePendingEmailChange({ pendingEmail: 'n•••@e•••.com', pendingEmailExpiresAt: '2026-12-13T13:00:00.000Z' }, now)).toBeNull()
    expect(activePendingEmailChange({ pendingEmail: 'n•••@e•••.com' }, now)).toBeNull()
    expect(activePendingEmailChange({ pendingEmail: null, pendingEmailExpiresAt: null }, now)).toBeNull()
    expect(activePendingEmailChange({ pendingEmail: 'n•••@e•••.com', pendingEmailExpiresAt: 'no-es-fecha' }, now)).toBeNull()
  })
})

describe('formatPendingExpiry', () => {
  it('usa la hora de Chile: "a las HH:mm" si vence hoy', () => {
    // 14:40 UTC es 11:40 en Chile (UTC-3 en diciembre).
    expect(formatPendingExpiry('2026-12-13T14:40:00.000Z', new Date('2026-12-13T14:00:00.000Z'))).toBe('a las 11:40')
  })
})

describe('msUntilExpiry', () => {
  const now = new Date('2026-12-13T14:00:00.000Z')

  it('cuenta los milisegundos hasta el vencimiento, sin bajar de cero', () => {
    expect(msUntilExpiry('2026-12-13T14:00:05.000Z', now)).toBe(5000)
    expect(msUntilExpiry('2026-12-13T13:00:00.000Z', now)).toBe(0)
    expect(msUntilExpiry('no-es-fecha', now)).toBe(0)
  })
})
