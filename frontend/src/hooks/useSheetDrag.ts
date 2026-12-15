import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'

/** Fracción de su alto que hay que arrastrar la hoja hacia abajo para que se cierre al soltar. */
export const SHEET_DISMISS_DISTANCE_RATIO = 0.25
/** Velocidad (px/ms) hacia abajo con la que un gesto corto, un "tirón", basta para cerrar. */
export const SHEET_DISMISS_VELOCITY = 0.11
/** Duración de la salida de una hoja en línea y del fundido del fondo al cerrar. */
export const SHEET_EXIT_MS = 220
/** Marca el cuerpo con scroll de una hoja: un gesto hacia arriba ahí es scroll, no arrastre. */
export const SHEET_BODY_ATTRIBUTE = 'data-sheet-body'
/** Marca lo que nunca inicia un arrastre (p. ej. el botón de mantener presionado). */
export const SHEET_NO_DRAG_ATTRIBUTE = 'data-sheet-no-drag'

const SNAP_BACK_MS = 300
/** Movimiento mínimo (px) para decidir si el gesto es un arrastre; así un toque no mueve la hoja. */
const DRAG_SLOP_PX = 5
/** Ventana (ms) con la que se mide la velocidad al soltar. */
const VELOCITY_WINDOW_MS = 100
/** Escala (px) del amortiguado al arrastrar hacia arriba: sin tope duro, cada vez cuesta más. */
const RUBBER_BAND_PX = 40
const SHEET_EASING = 'cubic-bezier(0.32, 0.72, 0, 1)'
/** Controles donde arrastrar significa otra cosa: escribir, elegir texto, mover un control deslizante. */
const NO_DRAG_SELECTOR = [
  'input',
  'select',
  'textarea',
  '[contenteditable]:not([contenteditable="false"])',
  '[role="slider"]',
  `[${SHEET_NO_DRAG_ATTRIBUTE}]`,
].join(',')

interface Sample {
  time: number
  y: number
}

interface Gesture {
  pointerId: number
  startX: number
  startY: number
  /** El gesto partió dentro del cuerpo con scroll: hacia arriba es scroll, no arrastre. */
  fromBody: boolean
  dragging: boolean
  /** Desplazamiento vertical actual de la hoja (px), ya amortiguado hacia arriba. */
  offset: number
  height: number
  samples: Sample[]
}

export interface UseSheetDragOptions {
  /** Fondo oscuro a desvanecer según el arrastre (solo hojas modales). */
  backdropRef?: RefObject<HTMLElement | null>
  /** `false` (escritorio) desactiva el gesto. */
  enabled?: boolean
  /** `false` mientras hay una acción en curso: el gesto sigue al dedo pero siempre vuelve a su sitio. */
  dismissible?: boolean
  /**
   * La hoja se desliza fuera ella misma antes de llamar a `onDismiss` (hojas en línea,
   * que se desmontan al cerrar). Las modales lo dejan en `false`: su transición de salida
   * parte de la posición actual.
   */
  animateExit?: boolean
  onDismiss: () => void
}

export interface SheetDragHandlers {
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void
}

export interface SheetDrag {
  /** Ref (de callback) de la hoja que se mueve. */
  bindSheet: (element: HTMLElement | null) => void
  /** Se esparcen sobre la hoja entera. */
  handlers: SheetDragHandlers
}

function rubberBand(distance: number): number {
  return -RUBBER_BAND_PX * Math.log1p(distance / RUBBER_BAND_PX)
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** ¿Hay contenido desplazado entre el punto tocado y la hoja? Entonces el gesto es scroll hacia arriba. */
function isScrolledAway(target: Element, sheet: HTMLElement): boolean {
  let element: Element | null = target
  while (element) {
    if (element.scrollTop > 0) return true
    if (element === sheet) break
    element = element.parentElement
  }
  return false
}

/** Velocidad vertical (px/ms) en los últimos instantes antes de soltar; positiva hacia abajo. */
function releaseVelocity(samples: ReadonlyArray<Sample>, now: number): number {
  const recent = samples.filter((sample) => now - sample.time <= VELOCITY_WINDOW_MS)
  if (recent.length < 2) return 0
  const first = recent[0]
  const last = recent[recent.length - 1]
  const elapsed = last.time - first.time
  return elapsed > 0 ? (last.y - first.y) / elapsed : 0
}

/**
 * Gesto de cerrar una hoja deslizándola hacia abajo (Pointer Events).
 *
 * - Parte de la agarradera, la cabecera o el pie; y del cuerpo solo si su scroll está arriba del todo
 *   y el dedo baja. Un gesto horizontal o hacia arriba dentro del cuerpo se deja al navegador.
 * - Mientras dura, la hoja sigue al dedo con `transform: translateY()` aplicado directo al elemento
 *   (ni variables CSS ni estado de React por cuadro). Hacia arriba hay resistencia, sin tope duro.
 * - Al soltar se cierra si pasó el 25 % de su alto o si iba más rápido que 0,11 px/ms; si no, vuelve.
 * - Un segundo puntero se ignora mientras hay uno en curso.
 *
 * El `touchmove` se cancela con un listener propio (no pasivo) mientras se arrastra: sin eso el
 * navegador toma el gesto como scroll y envía `pointercancel`.
 */
export function useSheetDrag({
  backdropRef,
  enabled = true,
  dismissible = true,
  animateExit = false,
  onDismiss,
}: UseSheetDragOptions): SheetDrag {
  const sheetRef = useRef<HTMLElement | null>(null)
  const gestureRef = useRef<Gesture | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const exitingRef = useRef(false)
  const onDismissRef = useRef(onDismiss)

  useEffect(() => {
    onDismissRef.current = onDismiss
  })

  const handleTouchMove = useCallback((event: TouchEvent) => {
    if (gestureRef.current?.dragging && event.cancelable) event.preventDefault()
  }, [])

  const bindSheet = useCallback(
    (element: HTMLElement | null) => {
      sheetRef.current?.removeEventListener('touchmove', handleTouchMove)
      sheetRef.current = element
      element?.addEventListener('touchmove', handleTouchMove, { passive: false })
    },
    [handleTouchMove],
  )

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  // La hoja deja de ser arrastrable (p. ej. pasa a escritorio) o se desmonta: no queda nada a medias.
  useEffect(() => {
    if (!enabled) gestureRef.current = null
  }, [enabled])
  useEffect(() => clearTimer, [clearTimer])

  const settleBack = useCallback(() => {
    const sheet = sheetRef.current
    const backdrop = backdropRef?.current
    if (sheet) {
      sheet.style.transition = `transform ${SNAP_BACK_MS}ms ${SHEET_EASING}`
      sheet.style.transform = 'translateY(0px)'
    }
    if (backdrop) {
      backdrop.style.transition = `opacity ${SNAP_BACK_MS}ms ${SHEET_EASING}`
      backdrop.style.opacity = ''
    }
    clearTimer()
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      if (sheet) {
        sheet.style.transition = ''
        sheet.style.transform = ''
        sheet.style.userSelect = ''
      }
      if (backdrop) backdrop.style.transition = ''
    }, SNAP_BACK_MS + 30)
  }, [backdropRef, clearTimer])

  const dismiss = useCallback(() => {
    const sheet = sheetRef.current
    const backdrop = backdropRef?.current
    if (backdrop) {
      backdrop.style.transition = `opacity ${SHEET_EXIT_MS}ms ${SHEET_EASING}`
      backdrop.style.opacity = '0'
    }
    if (animateExit && sheet && !prefersReducedMotion()) {
      exitingRef.current = true
      sheet.style.transition = `transform ${SHEET_EXIT_MS}ms ${SHEET_EASING}`
      sheet.style.transform = 'translateY(110%)'
      clearTimer()
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        exitingRef.current = false
        onDismissRef.current()
      }, SHEET_EXIT_MS)
      return
    }
    // La transición de salida de la hoja parte de donde quedó el dedo: el `transform` en línea se conserva.
    if (sheet) sheet.style.transition = ''
    onDismissRef.current()
  }, [animateExit, backdropRef, clearTimer])

  const beginDrag = (gesture: Gesture, sheet: HTMLElement, event: ReactPointerEvent<HTMLElement>) => {
    gesture.dragging = true
    // Desde aquí se mide el arrastre: la hoja no da un salto del tamaño del umbral.
    gesture.startY = event.clientY
    gesture.height = sheet.getBoundingClientRect().height || sheet.offsetHeight
    gesture.samples = [{ time: performance.now(), y: event.clientY }]
    clearTimer()
    sheet.style.transition = 'none'
    sheet.style.userSelect = 'none'
    const backdrop = backdropRef?.current
    if (backdrop) backdrop.style.transition = 'none'
    try {
      sheet.setPointerCapture?.(event.pointerId)
    } catch {
      // Puntero ya liberado: el arrastre sigue con los eventos que lleguen.
    }
  }

  const handlePointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    const sheet = sheetRef.current
    if (!enabled || !sheet || gestureRef.current || exitingRef.current) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const target = event.target
    if (!(target instanceof Element) || target.closest(NO_DRAG_SELECTOR)) return
    if (isScrolledAway(target, sheet)) return

    gestureRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      fromBody: target.closest(`[${SHEET_BODY_ATTRIBUTE}]`) !== null,
      dragging: false,
      offset: 0,
      height: 0,
      samples: [],
    }
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const gesture = gestureRef.current
    const sheet = sheetRef.current
    if (!gesture || !sheet || event.pointerId !== gesture.pointerId) return

    if (!gesture.dragging) {
      const dx = event.clientX - gesture.startX
      const dy = event.clientY - gesture.startY
      if (Math.abs(dx) < DRAG_SLOP_PX && Math.abs(dy) < DRAG_SLOP_PX) return
      // Horizontal, o hacia arriba dentro del cuerpo: no es nuestro, que siga el scroll normal.
      if (Math.abs(dx) > Math.abs(dy) || (gesture.fromBody && dy < 0)) {
        gestureRef.current = null
        return
      }
      beginDrag(gesture, sheet, event)
      return
    }

    const dy = event.clientY - gesture.startY
    gesture.offset = dy >= 0 ? dy : rubberBand(-dy)
    sheet.style.transform = `translateY(${gesture.offset}px)`

    const backdrop = backdropRef?.current
    if (backdrop && gesture.height > 0) {
      const progress = Math.min(Math.max(gesture.offset / gesture.height, 0), 1)
      backdrop.style.opacity = String(1 - progress)
    }

    const now = performance.now()
    gesture.samples.push({ time: now, y: event.clientY })
    while (gesture.samples.length > 2 && now - gesture.samples[0].time > VELOCITY_WINDOW_MS) {
      gesture.samples.shift()
    }
  }

  const finishGesture = (event: ReactPointerEvent<HTMLElement>, cancelled: boolean) => {
    const gesture = gestureRef.current
    const sheet = sheetRef.current
    if (!gesture || event.pointerId !== gesture.pointerId) return
    gestureRef.current = null
    if (!gesture.dragging || !sheet) return

    try {
      sheet.releasePointerCapture?.(event.pointerId)
    } catch {
      // Ya liberado por el navegador.
    }

    const velocity = releaseVelocity(gesture.samples, performance.now())
    const pastDistance = gesture.offset > gesture.height * SHEET_DISMISS_DISTANCE_RATIO
    const fastEnough = gesture.offset > 0 && velocity > SHEET_DISMISS_VELOCITY
    if (!cancelled && dismissible && (pastDistance || fastEnough)) {
      dismiss()
    } else {
      settleBack()
    }
  }

  const handlers: SheetDragHandlers = {
    onPointerDown: handlePointerDown,
    onPointerMove: handlePointerMove,
    onPointerUp: (event) => finishGesture(event, false),
    onPointerCancel: (event) => finishGesture(event, true),
  }

  return { bindSheet, handlers }
}
