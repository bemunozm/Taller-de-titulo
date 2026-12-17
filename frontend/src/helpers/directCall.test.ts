import { describe, expect, it } from 'vitest'
import { parseConciergeVoiceEvent } from './conciergeVoiceEvent'
import { formatCallDuration, parseDirectCallResidentEvent, parseDirectCallStartResponse } from './directCall'

const CALL_ID = '0f8b2c1e-6666-4666-8666-666666666666'

describe('contrato de la llamada directa (espejo del backend)', () => {
  it('call_ended con reason handoff es válido (solo terminó la voz de Sofía)', () => {
    expect(parseConciergeVoiceEvent({ type: 'call_ended', sessionId: 's', reason: 'handoff' })).toEqual({
      type: 'call_ended',
      sessionId: 's',
      reason: 'handoff',
    })
  })

  it('direct_call ringing / connected / ended', () => {
    expect(
      parseConciergeVoiceEvent({ type: 'direct_call', sessionId: 's', phase: 'ringing', callId: CALL_ID, connectTimeoutMs: 30_000, maxDurationMs: 180_000 }),
    ).toEqual({ type: 'direct_call', sessionId: 's', phase: 'ringing', callId: CALL_ID, connectTimeoutMs: 30_000, maxDurationMs: 180_000 })
    expect(parseConciergeVoiceEvent({ type: 'direct_call', sessionId: 's', phase: 'connected', callId: CALL_ID, maxDurationMs: 180_000 })).toMatchObject({
      phase: 'connected',
    })
    expect(
      parseConciergeVoiceEvent({ type: 'direct_call', sessionId: 's', phase: 'ended', callId: CALL_ID, cause: 'max_duration', requestPending: true }),
    ).toMatchObject({ phase: 'ended', cause: 'max_duration', requestPending: true })
  })

  it('descarta lo que no cumple: causa desconocida, sin requestPending, sin callId, fase rara', () => {
    expect(parseConciergeVoiceEvent({ type: 'direct_call', sessionId: 's', phase: 'ended', callId: CALL_ID, cause: 'boom', requestPending: true })).toBeNull()
    expect(parseConciergeVoiceEvent({ type: 'direct_call', sessionId: 's', phase: 'ended', callId: CALL_ID, cause: 'decided' })).toBeNull()
    expect(parseConciergeVoiceEvent({ type: 'direct_call', sessionId: 's', phase: 'ringing' })).toBeNull()
    expect(parseConciergeVoiceEvent({ type: 'direct_call', sessionId: 's', phase: 'requested', callId: CALL_ID })).toBeNull()
  })

  it('plazos fuera de rango usan los del backend (30 s y 3 min)', () => {
    expect(
      parseConciergeVoiceEvent({ type: 'direct_call', sessionId: 's', phase: 'ringing', callId: CALL_ID, connectTimeoutMs: -1, maxDurationMs: 1e12 }),
    ).toMatchObject({ connectTimeoutMs: 30_000, maxDurationMs: 180_000 })
  })

  it('evento del residente: answeredByYou obligatorio; la causa solo si es conocida', () => {
    expect(parseDirectCallResidentEvent({ sessionId: 's', callId: CALL_ID, phase: 'ended', answeredByYou: true, cause: 'decided' })).toEqual({
      sessionId: 's',
      callId: CALL_ID,
      phase: 'ended',
      answeredByYou: true,
      cause: 'decided',
    })
    expect(parseDirectCallResidentEvent({ sessionId: 's', callId: CALL_ID, phase: 'ringing' })).toBeNull()
    expect(parseDirectCallResidentEvent({ sessionId: 's', callId: CALL_ID, phase: 'ringing', answeredByYou: false, cause: 'x' })).toEqual({
      sessionId: 's',
      callId: CALL_ID,
      phase: 'ringing',
      answeredByYou: false,
    })
  })

  it('respuesta de "Hablar"', () => {
    expect(parseDirectCallStartResponse({ sessionId: 's', callId: CALL_ID, side: 'resident', phase: 'ringing', connectTimeoutMs: 30_000, maxDurationMs: 180_000 })).toMatchObject({
      callId: CALL_ID,
      maxDurationMs: 180_000,
    })
    expect(parseDirectCallStartResponse({ sessionId: 's' })).toBeNull()
  })

  it('duración m:ss', () => {
    expect(formatCallDuration(0)).toBe('0:00')
    expect(formatCallDuration(65_400)).toBe('1:05')
    expect(formatCallDuration(180_000)).toBe('3:00')
  })
})
