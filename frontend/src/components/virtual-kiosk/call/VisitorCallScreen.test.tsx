import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { INITIAL_CALL_STATE, type VisitorCallState } from '@/services/visitorCallController'
import { SILENT_ACTIVITY } from '@/services/directCallTransport'
import type { VisitorDirectCallState } from '@/services/visitorDirectCall'
import { VisitorCallScreen } from './VisitorCallScreen'

// CI has no VITE_API_URL: the real client would throw on import.
vi.mock('@/lib/axios', () => ({ default: { post: vi.fn(), get: vi.fn() } }))

const DIRECT: VisitorDirectCallState = {
  phase: 'ringing',
  callId: 'call-1',
  connectedAt: null,
  maxDurationMs: 180_000,
  activity: SILENT_ACTIVITY,
  cause: null,
  requestPending: true,
  mediaProblem: false,
  playbackBlocked: false,
  entranceCamerasVisible: false,
}

const CAMERA_NOTICE = 'El residente puede verte por la cámara de la entrada.'

function renderScreen(call: Partial<VisitorCallState>, confirmingHangUp = false) {
  const handlers = { onAskHangUp: vi.fn(), onCancelHangUp: vi.fn(), onHangUp: vi.fn(), onResumeAudio: vi.fn() }
  render(
    <VisitorCallScreen
      call={{ ...INITIAL_CALL_STATE, phase: 'live', house: 'A-303', awaitingResident: true, ...call }}
      confirmingHangUp={confirmingHangUp}
      {...handlers}
    />,
  )
  return handlers
}

describe('VisitorCallScreen: llamada directa con el residente', () => {
  it('ringing: "Te estamos comunicando con el residente"', () => {
    renderScreen({ direct: DIRECT })
    expect(screen.getByText('Te estamos comunicando con el residente')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Te estamos comunicando con el residente.')
  })

  it('connected: "Hablando con el residente" con la duración y Colgar', () => {
    renderScreen({ direct: { ...DIRECT, phase: 'connected', connectedAt: Date.now(), activity: { remoteFlowing: true, remoteSpeaking: true, localSpeaking: false } } })
    expect(screen.getByText('Hablando con el residente')).toBeInTheDocument()
    expect(screen.getByText('0:00')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Colgar' })).toBeEnabled()
  })

  it('la confirmación de Colgar con el residente en línea explica que la solicitud sigue', () => {
    renderScreen({ direct: { ...DIRECT, phase: 'connected', connectedAt: Date.now() } }, true)
    expect(screen.getByText('¿Colgar al residente?')).toBeInTheDocument()
    expect(screen.getByText(/el residente todavía podrá decidir si entras/)).toBeInTheDocument()
  })

  it('con cámaras de la entrada: el aviso se ve sonando y conectada, y desaparece al terminar', () => {
    renderScreen({ direct: { ...DIRECT, entranceCamerasVisible: true } })
    expect(screen.getByText(CAMERA_NOTICE)).toBeVisible()
    cleanup()
    renderScreen({ direct: { ...DIRECT, phase: 'connected', connectedAt: Date.now(), entranceCamerasVisible: true } })
    expect(screen.getByText(CAMERA_NOTICE)).toBeVisible()
    cleanup()
    renderScreen({ direct: { ...DIRECT, phase: 'ended', cause: 'resident_hangup', entranceCamerasVisible: true } })
    expect(screen.queryByText(CAMERA_NOTICE)).not.toBeInTheDocument()
  })

  it('sin cámaras de la entrada no hay aviso', () => {
    renderScreen({ direct: { ...DIRECT, phase: 'connected', connectedAt: Date.now() } })
    expect(screen.queryByText(CAMERA_NOTICE)).not.toBeInTheDocument()
  })

  it('ended con requestPending: "Esperando la decisión del residente" y por qué terminó', () => {
    renderScreen({ direct: { ...DIRECT, phase: 'ended', cause: 'resident_hangup', requestPending: true } })
    expect(screen.getByText('Esperando la decisión del residente')).toBeInTheDocument()
    expect(screen.getByText(/El residente terminó la conversación/)).toBeInTheDocument()
  })

  it('el aviso de cierre automático no aparece durante la llamada directa', () => {
    renderScreen({ closing: true, direct: { ...DIRECT, phase: 'connected', connectedAt: Date.now() } })
    expect(screen.queryByText('La llamada terminará en unos segundos')).not.toBeInTheDocument()
  })

  it('sonido bloqueado: el botón reactiva al residente', () => {
    const handlers = renderScreen({ direct: { ...DIRECT, phase: 'connected', connectedAt: Date.now(), playbackBlocked: true } })
    expect(screen.getByText(/Toca el botón para escuchar al residente/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Activar sonido' }))
    expect(handlers.onResumeAudio).toHaveBeenCalled()
  })

  it('la decisión manda sobre el estado de la llamada directa', () => {
    renderScreen({ decision: 'admitted', direct: { ...DIRECT, phase: 'ended', cause: 'decided', requestPending: false } })
    expect(screen.queryByText('Esperando la decisión del residente')).not.toBeInTheDocument()
  })
})
