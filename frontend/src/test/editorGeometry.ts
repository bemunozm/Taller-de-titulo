import { fireEvent } from '@testing-library/react'
import { afterAll, beforeAll } from 'vitest'

/** Medidas simuladas: jsdom no calcula layout. El video 16:9 llena el escenario, así 1 px = 1/640 en x. */
export const STAGE = { width: 640, height: 360 }

let originalRect: (() => DOMRect) | null = null

/** Registra las medidas del escenario y del lienzo en un `describe`. */
export function installEditorGeometry(): void {
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => STAGE.width })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => STAGE.height })
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { configurable: true, get: () => 1920 })
    Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { configurable: true, get: () => 1080 })
    // restoreMocks (vite.config) deshace los espías antes de cada prueba: se reemplaza el método a mano.
    originalRect = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
      const isSurface = this.getAttribute('data-testid') === 'editor-surface'
      const width = isSurface ? STAGE.width : 0
      const height = isSurface ? STAGE.height : 0
      return { left: 0, top: 0, right: width, bottom: height, width, height, x: 0, y: 0, toJSON: () => ({}) }
    }
  })
  afterAll(() => {
    if (originalRect) Element.prototype.getBoundingClientRect = originalRect
  })
}

type PointerKind = 'touch' | 'mouse' | 'pen'

/** Posición de pantalla de un punto normalizado (0 a 1) del lienzo. */
export function at(x: number, y: number): { clientX: number; clientY: number } {
  return { clientX: x * STAGE.width, clientY: y * STAGE.height }
}

interface PointerOptions {
  kind?: PointerKind
  pointerId?: number
  altKey?: boolean
}

function init(x: number, y: number, { kind = 'touch', pointerId = 1, altKey = false }: PointerOptions) {
  return { ...at(x, y), pointerType: kind, pointerId, button: 0, isPrimary: true, altKey }
}

/** Un toque (o clic) sobre el lienzo en el punto normalizado (x, y). */
export function tapAt(surface: Element, x: number, y: number, options: PointerOptions = {}): void {
  fireEvent.pointerDown(surface, init(x, y, options))
  fireEvent.pointerUp(surface, init(x, y, options))
}

/** Arrastra un punto (botón) hasta (x, y) y suelta. */
export function dragTo(handle: Element, x: number, y: number, options: PointerOptions = {}): void {
  const start = at(0.5, 0.5)
  fireEvent.pointerDown(handle, { ...init(0.5, 0.5, options), ...start })
  fireEvent.pointerMove(handle, init(x / 2, y / 2, options))
  fireEvent.pointerMove(handle, init(x, y, options))
  fireEvent.pointerUp(handle, init(x, y, options))
}

/** Toca un punto sin moverlo (lo elige). */
export function pressPoint(handle: Element, options: PointerOptions = {}): void {
  fireEvent.pointerDown(handle, init(0.5, 0.5, options))
  fireEvent.pointerUp(handle, init(0.5, 0.5, options))
}
