import { describe, expect, it } from 'vitest'
import {
  KIOSK_QR_CODE_PATTERN,
  describeQrOutcome,
  formatCountdown,
  isShortCodeShape,
  TYPED_CODE_NOT_FOUND_MESSAGE,
  outcomeFromRedeemResult,
  type KioskQrOutcome,
} from './kioskQr'

describe('KIOSK_QR_CODE_PATTERN', () => {
  it.each(['ABCD1234', 'a1b2c3d4e5', 'A'.repeat(64), 'K7MQ-2RX9', 'k7mq-2rx9'])('acepta %s', (code) => {
    expect(KIOSK_QR_CODE_PATTERN.test(code)).toBe(true)
  })

  it.each(['', 'ABC123', 'A'.repeat(65), 'ABCD 1234', 'ABCD-123', 'ABCDE-1234', 'ABCD-1234-5678', 'https://x.cl/ABCD1234', 'ABCD1234\n'])(
    'rechaza %j',
    (code) => {
      expect(KIOSK_QR_CODE_PATTERN.test(code)).toBe(false)
    },
  )
})

describe('outcomeFromRedeemResult', () => {
  it('traduce el contrato del backend', () => {
    expect(outcomeFromRedeemResult({ status: 'granted', access: 'vehicular', doorOpened: false })).toEqual({
      kind: 'granted',
      access: 'vehicular',
      doorOpened: false,
    })
    expect(outcomeFromRedeemResult({ status: 'denied', reason: 'expired' })).toEqual({ kind: 'denied', reason: 'expired' })
  })

  it('traduce la pausa por demasiados intentos con su espera', () => {
    expect(
      outcomeFromRedeemResult({ status: 'denied', reason: 'too_many_attempts', retryAfterSeconds: 48 }),
    ).toEqual({ kind: 'too-many-attempts', retryAfterSeconds: 48 })
  })
})

describe('formatCountdown', () => {
  it.each([
    [48, '0:48'],
    [75, '1:15'],
    [60, '1:00'],
    [5, '0:05'],
    [0, '0:00'],
    [-3, '0:00'],
    [47.2, '0:48'],
  ])('%s segundos se muestran %s', (seconds, expected) => {
    expect(formatCountdown(seconds)).toBe(expected)
  })
})

describe('isShortCodeShape', () => {
  it.each(['K7MQ2RX9', 'k7mq2rx9', 'K7MQ-2RX9', '12345678'])('%s tiene forma de código corto', (code) => {
    expect(isShortCodeShape(code)).toBe(true)
  })

  it.each(['K7MQ2RX', 'K7MQ2RX99', 'K7M-Q2RX9', 'K7MQ-2RX', 'A'.repeat(32), '', 'K7MQ 2RX9'])('%j no la tiene', (code) => {
    expect(isShortCodeShape(code)).toBe(false)
  })
})

describe('TYPED_CODE_NOT_FOUND_MESSAGE', () => {
  it('no distingue entre "no existe" y "venció", y ofrece una salida', () => {
    expect(TYPED_CODE_NOT_FOUND_MESSAGE).toEqual({
      tone: 'danger',
      title: 'Ese código no sirve',
      detail: 'Revisa las letras o pídele un pase nuevo a quien visitas.',
    })
  })
})

describe('el aviso de demasiados intentos', () => {
  it('dice cuánto falta y que el QR y la llamada siguen disponibles', () => {
    expect(describeQrOutcome({ kind: 'too-many-attempts', retryAfterSeconds: 48 })).toEqual({
      tone: 'danger',
      title: 'Demasiados intentos',
      detail: 'Podrás escribir de nuevo en 0:48. Mientras tanto puedes mostrar tu QR o llamar a la casa.',
    })
  })
})

describe('describeQrOutcome', () => {
  const OUTCOMES: KioskQrOutcome[] = [
    { kind: 'granted', access: 'pedestrian', doorOpened: true },
    { kind: 'granted', access: 'vehicular', doorOpened: true },
    { kind: 'granted', access: 'pedestrian', doorOpened: false },
    { kind: 'denied', reason: 'invalid' },
    { kind: 'denied', reason: 'not_yet_valid' },
    { kind: 'denied', reason: 'expired' },
    { kind: 'denied', reason: 'already_inside' },
    { kind: 'denied', reason: 'no_uses_left' },
    { kind: 'denied', reason: 'host_inactive' },
    { kind: 'rate-limited' },
    { kind: 'too-many-attempts', retryAfterSeconds: 48 },
    { kind: 'error' },
    { kind: 'camera-error' },
  ]

  it('cada caso tiene título y detalle propios, sin repetir ninguno', () => {
    const messages = OUTCOMES.map((outcome) => describeQrOutcome(outcome))
    const unique = new Set(messages.map((message) => JSON.stringify(message)))

    expect(unique.size).toBe(OUTCOMES.length)
    expect(messages.every((message) => message.title.trim() !== '' && message.detail.trim() !== '')).toBe(true)
  })

  it('solo "permitido con puerta abierta" es de éxito', () => {
    const successes = OUTCOMES.filter((outcome) => describeQrOutcome(outcome).tone === 'success')

    expect(successes).toEqual([
      { kind: 'granted', access: 'pedestrian', doorOpened: true },
      { kind: 'granted', access: 'vehicular', doorOpened: true },
    ])
  })

  it('permitido sin apertura pide avisar al conserje (no dice que la puerta se abre)', () => {
    const message = describeQrOutcome({ kind: 'granted', access: 'pedestrian', doorOpened: false })

    expect(message.title).toBe('Avise al conserje')
    expect(message.tone).toBe('warning')
    expect(message.detail).not.toMatch(/se está abriendo/)
  })

  it('no revela datos de la visita ni del residente en ningún mensaje', () => {
    for (const outcome of OUTCOMES) {
      const { title, detail } = describeQrOutcome(outcome)
      expect(`${title} ${detail}`).not.toMatch(/residente|nombre|rut|departamento \d|casa \d/i)
    }
  })
})
