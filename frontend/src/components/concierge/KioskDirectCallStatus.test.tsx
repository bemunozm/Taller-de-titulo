import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SILENT_ACTIVITY } from '@/services/directCallTransport'
import type { VisitorDirectCallState } from '@/services/visitorDirectCall'
import { KioskDirectCallStatus } from './KioskDirectCallStatus'

// CI has no VITE_API_URL: the real client would throw on import.
vi.mock('@/lib/axios', () => ({ default: { post: vi.fn(), get: vi.fn() } }))

const NOTICE = 'El residente puede verte por la cámara de la entrada.'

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
  entranceCamerasVisible: true,
}

function renderStatus(direct: VisitorDirectCallState) {
  return render(<KioskDirectCallStatus direct={direct} decided={false} onHangUp={vi.fn()} onResumePlayback={vi.fn()} />)
}

describe('KioskDirectCallStatus: aviso de la cámara de la entrada', () => {
  it('se ve mientras la llamada suena y mientras está conectada', () => {
    const view = renderStatus(DIRECT)
    expect(screen.getByText(NOTICE)).toBeVisible()
    view.rerender(
      <KioskDirectCallStatus
        direct={{ ...DIRECT, phase: 'connected', connectedAt: Date.now() }}
        decided={false}
        onHangUp={vi.fn()}
        onResumePlayback={vi.fn()}
      />,
    )
    expect(screen.getByText(NOTICE)).toBeVisible()
  })

  it('desaparece al terminar la llamada', () => {
    renderStatus({ ...DIRECT, phase: 'ended', cause: 'resident_hangup' })
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument()
  })

  it('sin cámaras configuradas en el kiosco no hay aviso', () => {
    renderStatus({ ...DIRECT, phase: 'connected', connectedAt: Date.now(), entranceCamerasVisible: false })
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument()
  })
})
