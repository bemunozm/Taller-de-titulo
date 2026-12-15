import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { FaceDebugInfo } from '@/hooks/useFaceCaptureController'
import { FaceDebugPanel } from './FaceDebugPanel'

function info(patch: Partial<FaceDebugInfo> = {}): FaceDebugInfo {
  return {
    phone: { rawYaw: 0.321, rawPitch: -0.1, yaw: 0.3, pitch: -0.05, scalePx: 140, inZone: true, stillDeltaYaw: 0.012, stillDeltaPitch: 0.071, stillMaxDelta: 0.05, still: false, holdRemainingMs: 200 },
    guideStatus: 'ready',
    guidanceStatus: 'in_target',
    faces: 1,
    autoCaptureReady: false,
    server: { reason: 'wrong_pose', detectedPose: 'front', yaw: 0.18, pitch: 0.2 },
    ...patch,
  }
}

describe('FaceDebugPanel', () => {
  it('muestra crudo y suavizado, la zona con histéresis, lo que falta para el disparo y los ángulos del servidor', () => {
    render(<FaceDebugPanel info={info()} />)
    const panel = screen.getByTestId('face-debug')
    expect(panel).toHaveTextContent('0.321 / -0.100')
    expect(panel).toHaveTextContent('0.300 / -0.050')
    expect(panel).toHaveTextContent('dentro')
    expect(panel).toHaveTextContent('faltan 200 ms')
    expect(panel).toHaveTextContent('0.180 / 0.200 (wrong_pose, front)')
  })

  it('muestra la quietud: variación actual de yaw / pitch contra el límite', () => {
    render(<FaceDebugPanel info={info()} />)
    expect(screen.getByTestId('face-debug')).toHaveTextContent('0.012 / 0.071 (0.050) · moviéndose')
  })

  it('con la cabeza quieta lo dice', () => {
    render(<FaceDebugPanel info={info({ phone: { ...(info().phone as NonNullable<FaceDebugInfo['phone']>), still: true } })} />)
    expect(screen.getByTestId('face-debug')).toHaveTextContent('· quieto')
  })

  it('sin datos del teléfono ni del servidor muestra guiones; con el disparo listo lo dice', () => {
    render(<FaceDebugPanel info={info({ phone: null, server: null, autoCaptureReady: true })} />)
    const panel = screen.getByTestId('face-debug')
    expect(panel).toHaveTextContent('fuera')
    expect(panel).toHaveTextContent('listo')
    expect(panel).not.toHaveTextContent('wrong_pose')
  })
})
