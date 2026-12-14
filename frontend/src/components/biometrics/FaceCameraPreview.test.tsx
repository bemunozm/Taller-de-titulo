import { act, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FacePoseGuide } from '@/hooks/useFacePoseGuide'
import type { BiometricPose } from '@/types/biometrics'
import { FaceCameraPreview, GUIDE_ANNOUNCE_DELAY_MS } from './FaceCameraPreview'

function guide(patch: Partial<FacePoseGuide> = {}): FacePoseGuide {
  return {
    status: 'ready',
    guidance: { status: 'turn_more', progress: 0.5, direction: 'left' },
    faces: 1,
    readyPose: null,
    autoCaptureReady: false,
    consumeAutoCapture: () => undefined,
    getClientPose: () => null,
    debug: null,
    ...patch,
  }
}

function renderPreview(options: { pose?: BiometricPose; guide?: FacePoseGuide; reviewing?: boolean; mirrored?: boolean } = {}) {
  const props = {
    status: 'live' as const,
    videoRef: createRef<HTMLVideoElement>(),
    mirrored: options.mirrored ?? true,
    takeLabel: 'Toma 2 de 5',
    reviewing: options.reviewing ?? false,
    pose: options.pose ?? 'left',
    guide: options.guide,
    onStart: vi.fn(),
  }
  const view = render(<FaceCameraPreview {...props} />)
  return { ...view, props, update: (next: Partial<typeof props>) => view.rerender(<FaceCameraPreview {...props} {...next} />) }
}

const ring = (container: HTMLElement) => container.querySelector('[data-guide], div[aria-hidden="true"].rounded-\\[50\\%\\]') as HTMLElement
const liveRegion = (container: HTMLElement) => container.querySelector('[aria-live="polite"]') as HTMLElement

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('FaceCameraPreview: guía en vivo', () => {
  it('sin guía es la vista previa de siempre: sin texto de guía ni barra', () => {
    const { container } = renderPreview()
    expect(screen.queryByTestId('guide-text')).toBeNull()
    expect(screen.queryByTestId('guide-meter')).toBeNull()
    expect(screen.getByText('Toma 2 de 5')).toBeInTheDocument()
    expect(ring(container).className).toContain('border-white/90')
  })

  it('cargando: "Preparando la guía…" discreto y sin barra', () => {
    renderPreview({ guide: guide({ status: 'loading' }) })
    expect(screen.getByTestId('guide-text')).toHaveTextContent('Preparando la guía…')
    expect(screen.queryByTestId('guide-meter')).toBeNull()
  })

  it('no disponible: no muestra nada de la guía', () => {
    renderPreview({ guide: guide({ status: 'unavailable' }) })
    expect(screen.queryByTestId('guide-text')).toBeNull()
    expect(screen.queryByTestId('guide-meter')).toBeNull()
  })

  it('falta girar: texto de la dirección, barra hacia la izquierda de la pantalla y óvalo neutro', () => {
    const { container } = renderPreview({ guide: guide() })
    expect(screen.getByTestId('guide-text')).toHaveTextContent('Gira un poco más hacia tu izquierda')
    const meter = screen.getByTestId('guide-meter')
    expect(meter).toHaveAttribute('data-direction', 'left')
    expect((meter.firstElementChild as HTMLElement).style.width).toBe('25%')
    expect(ring(container).className).toContain('border-white/90')
  })

  it('la vista previa es un espejo: la derecha de la persona va a la derecha de la pantalla', () => {
    renderPreview({ pose: 'right', guide: guide({ guidance: { status: 'turn_more', progress: 1, direction: 'right' } }) })
    expect(screen.getByTestId('guide-meter')).toHaveAttribute('data-direction', 'right')
  })

  it('sin espejo se invierte el sentido horizontal para dibujar', () => {
    renderPreview({ mirrored: false, pose: 'left', guide: guide() })
    expect(screen.getByTestId('guide-meter')).toHaveAttribute('data-direction', 'right')
  })

  it('arriba y abajo usan una barra vertical', () => {
    renderPreview({ pose: 'down', guide: guide({ guidance: { status: 'turn_more', progress: 0.4, direction: 'down' } }) })
    const meter = screen.getByTestId('guide-meter')
    expect(meter).toHaveAttribute('data-direction', 'down')
    expect((meter.firstElementChild as HTMLElement).style.height).toBe('20%')
  })

  it('en la zona: óvalo en color de éxito y "Mantén así…"', () => {
    const { container } = renderPreview({ guide: guide({ guidance: { status: 'in_target', progress: 1, direction: null } }) })
    expect(ring(container).className).toContain('border-pass-tone-success')
    expect(screen.getByTestId('guide-text')).toHaveTextContent('Mantén así…')
  })

  it('pasado de giro o torcido: óvalo en color de aviso y el texto correspondiente', () => {
    const { container, update } = renderPreview({ guide: guide({ guidance: { status: 'turn_less', progress: 1, direction: 'right' } }) })
    expect(ring(container).className).toContain('border-pass-tone-warning')
    expect(screen.getByTestId('guide-text')).toHaveTextContent('Te pasaste, vuelve un poco')
    update({ guide: guide({ guidance: { status: 'straighten', progress: 0.5, direction: 'up' } }) })
    expect(screen.getByTestId('guide-text')).toHaveTextContent('Endereza la cabeza')
  })

  it('sin cara: "No vemos tu cara" y sin barra', () => {
    renderPreview({ guide: guide({ guidance: { status: 'no_face', progress: 0, direction: null }, faces: 0 }) })
    expect(screen.getByTestId('guide-text')).toHaveTextContent('No vemos tu cara')
    expect(screen.queryByTestId('guide-meter')).toBeNull()
  })

  it('de frente no hay barra, solo el texto y el color', () => {
    renderPreview({ pose: 'front', guide: guide({ guidance: { status: 'straighten', progress: 0.5, direction: 'left' } }) })
    expect(screen.queryByTestId('guide-meter')).toBeNull()
    expect(screen.getByTestId('guide-text')).toHaveTextContent('Endereza la cabeza')
  })

  it('mientras se revisa una foto la guía se oculta', () => {
    renderPreview({ reviewing: true, guide: guide() })
    expect(screen.queryByTestId('guide-text')).toBeNull()
    expect(screen.getByText('Revisando la foto…')).toBeInTheDocument()
  })
})

describe('FaceCameraPreview: aria-live', () => {
  it('el texto visible no se anuncia y la región anuncia solo cuando el estado se asienta', () => {
    const { container, update } = renderPreview({ guide: guide() })
    expect(screen.getByTestId('guide-text').parentElement).toHaveAttribute('aria-hidden', 'true')
    expect(liveRegion(container)).toHaveTextContent('')

    act(() => {
      vi.advanceTimersByTime(GUIDE_ANNOUNCE_DELAY_MS)
    })
    expect(liveRegion(container)).toHaveTextContent('Gira un poco más hacia tu izquierda')

    // Cambia solo el avance: el mensaje es el mismo y no hay nuevo anuncio.
    update({ guide: guide({ guidance: { status: 'turn_more', progress: 0.8, direction: 'left' } }) })
    expect(liveRegion(container)).toHaveTextContent('Gira un poco más hacia tu izquierda')
  })

  it('los cambios rápidos de estado no se anuncian cuadro a cuadro: solo el último, tras la espera', () => {
    const { container, update } = renderPreview({ guide: guide() })
    act(() => {
      vi.advanceTimersByTime(GUIDE_ANNOUNCE_DELAY_MS)
    })
    update({ guide: guide({ guidance: { status: 'turn_less', progress: 1, direction: 'right' } }) })
    act(() => {
      vi.advanceTimersByTime(300)
    })
    update({ guide: guide({ guidance: { status: 'straighten', progress: 0.5, direction: 'up' } }) })
    act(() => {
      vi.advanceTimersByTime(300)
    })
    update({ guide: guide({ guidance: { status: 'turn_more', progress: 0.9, direction: 'left' } }) })
    act(() => {
      vi.advanceTimersByTime(300)
    })
    update({ guide: guide({ guidance: { status: 'turn_less', progress: 1, direction: 'right' } }) })
    expect(liveRegion(container)).toHaveTextContent('Gira un poco más hacia tu izquierda')
    act(() => {
      vi.advanceTimersByTime(GUIDE_ANNOUNCE_DELAY_MS)
    })
    expect(liveRegion(container)).toHaveTextContent('Te pasaste, vuelve un poco')
  })

  it('"Mantén así…" se anuncia de inmediato, sin la espera de 1,2 s (la foto sale 600 ms después)', () => {
    const { container, update } = renderPreview({ guide: guide() })
    act(() => {
      vi.advanceTimersByTime(GUIDE_ANNOUNCE_DELAY_MS)
    })
    expect(liveRegion(container)).toHaveTextContent('Gira un poco más hacia tu izquierda')

    update({ guide: guide({ guidance: { status: 'in_target', progress: 1, direction: null } }) })
    expect(liveRegion(container)).toHaveTextContent('Mantén así…')
  })

  it('las demás guías conservan la espera aunque antes se haya anunciado "Mantén así…"', () => {
    const { container, update } = renderPreview({ guide: guide({ guidance: { status: 'in_target', progress: 1, direction: null } }) })
    expect(liveRegion(container)).toHaveTextContent('Mantén así…')
    update({ guide: guide({ guidance: { status: 'turn_less', progress: 1, direction: 'right' } }) })
    act(() => {
      vi.advanceTimersByTime(GUIDE_ANNOUNCE_DELAY_MS - 1)
    })
    expect(liveRegion(container)).toHaveTextContent('Mantén así…')
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(liveRegion(container)).toHaveTextContent('Te pasaste, vuelve un poco')
  })

  it('sin guía no hay nada que anunciar', () => {
    const { container } = renderPreview()
    act(() => {
      vi.advanceTimersByTime(GUIDE_ANNOUNCE_DELAY_MS * 3)
    })
    expect(liveRegion(container)).toHaveTextContent('')
  })
})
