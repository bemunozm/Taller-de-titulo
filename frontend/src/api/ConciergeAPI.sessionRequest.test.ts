import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getServerOffsetMs, resetServerClock } from '@/helpers/serverClock'
import { ConciergeAPI, parseSessionRequest } from './ConciergeAPI'

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

const RAW = {
  sessionId: 'session-1',
  visitId: '11111111-1111-4111-8111-111111111111',
  awaitingResponse: true,
  visitorName: 'Ana Pérez',
  plate: 'BBCD12',
  unitIdentifier: 'A-303',
  requestedAt: '2026-12-09T15:00:00.000Z',
  expiresAt: '2026-12-09T15:30:00.000Z',
}

beforeEach(() => {
  vi.clearAllMocks()
  resetServerClock()
})

describe('parseSessionRequest', () => {
  it('lee los datos de quien llama', () => {
    // Sin `attempt` (backend anterior): solicitud original, sin mensaje.
    // Sin `canTalk`/`visitorWantsToTalk` (backend anterior): no se puede hablar y nadie lo pidió.
    expect(parseSessionRequest(RAW)).toEqual({
      ...RAW,
      attempt: 1,
      visitorMessage: null,
      canTalk: false,
      visitorWantsToTalk: false,
      channel: undefined,
    })
  })

  it('canTalk y visitorWantsToTalk (llamada directa) solo son verdaderos cuando el servidor lo dice', () => {
    expect(parseSessionRequest({ ...RAW, canTalk: true, visitorWantsToTalk: true })).toMatchObject({ canTalk: true, visitorWantsToTalk: true })
    expect(parseSessionRequest({ ...RAW, canTalk: 'true', visitorWantsToTalk: 1 })).toMatchObject({ canTalk: false, visitorWantsToTalk: false })
  })

  it('segunda solicitud: attempt 2 con el mensaje de la visita; en la original el mensaje se descarta', () => {
    expect(parseSessionRequest({ ...RAW, attempt: 2, visitorMessage: ' Soy Pedro ' })).toMatchObject({
      attempt: 2,
      visitorMessage: 'Soy Pedro',
    })
    expect(parseSessionRequest({ ...RAW, attempt: 1, visitorMessage: 'no' })).toMatchObject({ attempt: 1, visitorMessage: null })
    expect(parseSessionRequest({ ...RAW, attempt: 3 })).toMatchObject({ attempt: 1 })
  })

  it('lee channel "virtual-kiosk" (llamada desde el QR) y descarta cualquier otro valor', () => {
    expect(parseSessionRequest({ sessionId: 's-1', channel: 'virtual-kiosk' })?.channel).toBe('virtual-kiosk')
    expect(parseSessionRequest({ sessionId: 's-1', channel: 'web-kiosk' })?.channel).toBeUndefined()
    expect(parseSessionRequest({ sessionId: 's-1' })?.channel).toBeUndefined()
  })

  it('una patente ausente es null y un nombre ausente es "Visitante"', () => {
    expect(parseSessionRequest({ sessionId: 's', plate: null, visitorName: '  ' })).toMatchObject({ plate: null, visitorName: 'Visitante' })
  })

  it('sin sessionId o con otra forma no sirve', () => {
    expect(parseSessionRequest({ visitorName: 'Ana' })).toBeNull()
    expect(parseSessionRequest(null)).toBeNull()
    expect(parseSessionRequest('x')).toBeNull()
  })

  it('awaitingResponse solo es falso cuando el servidor lo dice', () => {
    expect(parseSessionRequest({ sessionId: 's' })?.awaitingResponse).toBe(true)
    expect(parseSessionRequest({ sessionId: 's', awaitingResponse: false })?.awaitingResponse).toBe(false)
  })
})

describe('ConciergeAPI.getSessionRequest', () => {
  it('pide GET /concierge/session/:id/request y guarda el desfase del servidor', async () => {
    apiMock.get.mockResolvedValue({ data: { ...RAW, serverNow: new Date(Date.now() + 60_000).toISOString() } })
    const detail = await ConciergeAPI.getSessionRequest('session-1')
    expect(apiMock.get).toHaveBeenCalledWith(expect.stringMatching(/\/concierge\/session\/session-1\/request$/))
    expect(detail.visitorName).toBe('Ana Pérez')
    expect(Math.abs(getServerOffsetMs() - 60_000)).toBeLessThan(2_000)
  })

  it('una respuesta inválida lanza', async () => {
    apiMock.get.mockResolvedValue({ data: {} })
    await expect(ConciergeAPI.getSessionRequest('session-1')).rejects.toThrow()
  })
})
