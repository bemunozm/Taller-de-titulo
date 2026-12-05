import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import type { Camera } from '@/types/index'
import { CameraStage } from './CameraStage'

const player = vi.hoisted(() => ({ toggleFullscreen: { calls: 0 } }))

vi.mock('@/components/CameraPlayer', async () => {
  const { useImperativeHandle } = await import('react')
  return {
    CameraPlayer: ({ ref }: { ref?: React.Ref<{ toggleFullscreen: () => void; capturePhoto: () => Promise<void> }> }) => {
      useImperativeHandle(ref, () => ({
        toggleFullscreen: () => {
          player.toggleFullscreen.calls += 1
        },
        capturePhoto: async () => {},
      }))
      return <div data-testid="player" />
    },
  }
})
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => true }))

const camera: Camera = {
  id: '3f0a7c1e-8f5e-4b53-9d3a-0f6b2a5e7c11',
  name: 'Acceso',
  active: true,
  registeredInMediamtx: true,
}

function renderStage(onNavigate = vi.fn()) {
  player.toggleFullscreen.calls = 0
  render(<CameraStage camera={camera} position={1} total={3} onNavigate={onNavigate} animateChange={false} />)
  return onNavigate
}

describe('CameraStage: teclado', () => {
  it('las flechas y F actúan una vez por pulsación', () => {
    const onNavigate = renderStage()

    fireEvent.keyDown(window, { key: 'ArrowRight' })
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    fireEvent.keyDown(window, { key: 'f' })

    expect(onNavigate).toHaveBeenNthCalledWith(1, 'next', 'keyboard')
    expect(onNavigate).toHaveBeenNthCalledWith(2, 'previous', 'keyboard')
    expect(player.toggleFullscreen.calls).toBe(1)
  })

  it('ignora la repetición al mantener la tecla (event.repeat)', () => {
    const onNavigate = renderStage()

    fireEvent.keyDown(window, { key: 'ArrowRight', repeat: true })
    fireEvent.keyDown(window, { key: 'ArrowLeft', repeat: true })
    fireEvent.keyDown(window, { key: 'F', repeat: true })

    expect(onNavigate).not.toHaveBeenCalled()
    expect(player.toggleFullscreen.calls).toBe(0)
  })
})
