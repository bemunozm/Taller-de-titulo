import { describe, expect, it } from 'vitest'
import { parseConciergeVoiceEvent } from './conciergeVoiceEvent'
import {
  DIRECT_CALL_ERROR_CODES,
  formatCallDuration,
  isDirectCallErrorCode,
  parseDirectCallResidentEvent,
  MAX_ENTRANCE_CAMERAS,
  parseDirectCallStartResponse,
  parseEntranceCameras,
} from './directCall'
import { describeResidentCallEnd, pendingDecisionNotice } from './directCallMessages'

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
    ).toEqual({
      type: 'direct_call',
      sessionId: 's',
      phase: 'ringing',
      callId: CALL_ID,
      connectTimeoutMs: 30_000,
      maxDurationMs: 180_000,
      entranceCamerasVisible: false,
    })
    expect(parseConciergeVoiceEvent({ type: 'direct_call', sessionId: 's', phase: 'connected', callId: CALL_ID, maxDurationMs: 180_000 })).toMatchObject({
      phase: 'connected',
    })
    expect(
      parseConciergeVoiceEvent({ type: 'direct_call', sessionId: 's', phase: 'ended', callId: CALL_ID, cause: 'max_duration', requestPending: true }),
    ).toMatchObject({ phase: 'ended', cause: 'max_duration', requestPending: true })
  })

  it('entranceCamerasVisible: solo true literal lo activa (ringing y connected); nunca viajan ids ni nombres', () => {
    const base = { type: 'direct_call', sessionId: 's', callId: CALL_ID, maxDurationMs: 180_000 }
    expect(parseConciergeVoiceEvent({ ...base, phase: 'ringing', connectTimeoutMs: 30_000, entranceCamerasVisible: true })).toMatchObject({
      entranceCamerasVisible: true,
    })
    expect(parseConciergeVoiceEvent({ ...base, phase: 'connected', entranceCamerasVisible: true })).toMatchObject({ entranceCamerasVisible: true })
    expect(parseConciergeVoiceEvent({ ...base, phase: 'connected', entranceCamerasVisible: 'true' })).toMatchObject({ entranceCamerasVisible: false })
    const parsed = parseConciergeVoiceEvent({ ...base, phase: 'connected', entranceCamerasVisible: true, cameras: [{ id: 'cam-1', name: 'Acceso' }] })
    expect(JSON.stringify(parsed)).not.toContain('Acceso')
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

  it('cámaras de la entrada de "Hablar": en orden, sin repetidas ni basura, hasta 6; ausentes = sin video', () => {
    const base = { sessionId: 's', callId: CALL_ID, side: 'resident', phase: 'ringing', connectTimeoutMs: 30_000, maxDurationMs: 180_000 }
    expect(parseDirectCallStartResponse(base)?.entranceCameras).toEqual([])
    expect(
      parseDirectCallStartResponse({
        ...base,
        entranceCameras: [
          { id: 'b', name: 'Exterior' },
          { id: 'a', name: '  Acceso ' },
          { id: 'b', name: 'Repetida' },
          { id: 42, name: 'Mala' },
          { id: 'c' },
          'x',
          { id: 'd', name: '' },
        ],
      })?.entranceCameras,
    ).toEqual([
      { id: 'b', name: 'Exterior' },
      { id: 'a', name: 'Acceso' },
      { id: 'd', name: 'Cámara' },
    ])
    expect(parseEntranceCameras(Array.from({ length: 9 }, (_, index) => ({ id: `c${index}`, name: `C${index}` })))).toHaveLength(
      MAX_ENTRANCE_CAMERAS,
    )
    expect(parseEntranceCameras('nope')).toEqual([])
  })

  it('ended trae cuánto espera aún la solicitud (solo con requestPending y en rango)', () => {
    const base = { type: 'direct_call', sessionId: 's', phase: 'ended', callId: CALL_ID, cause: 'visitor_hangup' }
    expect(parseConciergeVoiceEvent({ ...base, requestPending: true, pendingDecisionMs: 120_000 })).toMatchObject({ pendingDecisionMs: 120_000 })
    expect(parseConciergeVoiceEvent({ ...base, requestPending: false, pendingDecisionMs: 120_000 })).not.toHaveProperty('pendingDecisionMs')
    expect(parseConciergeVoiceEvent({ ...base, requestPending: true, pendingDecisionMs: -1 })).not.toHaveProperty('pendingDecisionMs')
    expect(parseConciergeVoiceEvent({ ...base, requestPending: true, pendingDecisionMs: 10 * 3_600_000 })).not.toHaveProperty('pendingDecisionMs')
    expect(
      parseDirectCallResidentEvent({ sessionId: 's', callId: CALL_ID, phase: 'ended', answeredByYou: true, cause: 'resident_hangup', pendingDecisionMs: 60_000 }),
    ).toMatchObject({ pendingDecisionMs: 60_000 })
    expect(parseDirectCallResidentEvent({ sessionId: 's', callId: CALL_ID, phase: 'ringing', answeredByYou: true, pendingDecisionMs: 60_000 })).not.toHaveProperty(
      'pendingDecisionMs',
    )
  })

  it('códigos estables de los 409 (espejo de DIRECT_CALL_ERROR_CODES)', () => {
    expect(Object.values(DIRECT_CALL_ERROR_CODES).sort()).toEqual(['direct_call_taken', 'peer_not_ready', 'request_not_waiting', 'visitor_gone'])
    expect(isDirectCallErrorCode('visitor_gone')).toBe(true)
    expect(isDirectCallErrorCode('otra')).toBe(false)
    expect(isDirectCallErrorCode(null)).toBe(false)
  })

  it('texto del residente tras colgar sin decidir: la solicitud vence en 2 min', () => {
    expect(describeResidentCallEnd('resident_hangup')).toBe('Colgaste. Si no decides en 2 min, la solicitud vence.')
    expect(describeResidentCallEnd(null)).toBe('La llamada terminó. Si no decides en 2 min, la solicitud vence.')
    expect(describeResidentCallEnd('visitor_hangup', 60_000)).toBe('La visita colgó. Si no decides en 1 min, la solicitud vence.')
    expect(describeResidentCallEnd('decided')).toBeNull()
    expect(describeResidentCallEnd('revoked')).toBe('La llamada terminó.')
    expect(pendingDecisionNotice(10_000)).toBe('Si no decides en 1 min, la solicitud vence.')
  })

  it('duración m:ss', () => {
    expect(formatCallDuration(0)).toBe('0:00')
    expect(formatCallDuration(65_400)).toBe('1:05')
    expect(formatCallDuration(180_000)).toBe('3:00')
  })
})
