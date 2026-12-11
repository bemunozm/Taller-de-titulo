import {
  ArrowPathIcon,
  ArrowTrendingUpIcon,
  CubeTransparentIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
} from '@heroicons/react/24/outline'
import clsx from 'clsx'
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { CameraPlayer, type CameraPlayerHandle, type CameraPlayerStatus } from '@/components/CameraPlayer'
import {
  DEFAULT_VIDEO_ASPECT,
  arrowSideFor,
  exitSideFor,
  getArrowTowards,
  type TravelMeaning,
} from '@/helpers/directionLine'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { SHEET_NO_DRAG_ATTRIBUTE } from '@/hooks/useSheetDrag'
import type { DirectionLine, ZonePoint } from '@/types/index'
import { EDITOR_BUTTON } from './editorButtons'
import { DRAW_COLORS, GUARDIAN_ZONE_COLOR, LINE_COLOR } from './editorColors'
import {
  centroid,
  clamp01,
  computeVideoRect,
  findNearestEdge,
  pixelDistance,
  toNormalizedPoint,
  type SurfaceRect,
} from './editorGeometry'
import type { EditorTool, EditorZone, PointRef } from './editorState'
import { EditorToolbar, type EditorLineKind } from './EditorToolbar'
import type { ImageEditorController } from './useImageEditor'

export type ImageEditorZoneStyle = 'plates' | 'guardian'

export interface EditorToolLabel {
  label: string
  /** Texto corto para escenas angostas; el nombre accesible sigue siendo `label`. */
  shortLabel: string
}

export interface ImageEditorProps {
  editor: ImageEditorController
  /** Id o `mountPath` de la cámara para el reproductor. */
  cameraId: string
  cameraName: string
  /** `false`: cámara desactivada; no se conecta y se muestran las zonas guardadas. */
  active?: boolean
  /** Solo se ve: sin puntos que tocar ni botones de dibujo. */
  readOnly?: boolean
  /** Qué dibujan las zonas: la zona de lectura de patentes (verde) o las del Guardián (color por tipo). */
  zoneStyle: ImageEditorZoneStyle
  /** Qué es la línea de la hoja; `null` si no tiene herramienta de línea. */
  lineKind: EditorLineKind | null
  zonesTool: EditorToolLabel
  lineTool?: EditorToolLabel
  /** Qué representa la flecha de la línea de sentido (en la de paso siempre es "afuera"). */
  lineMeaning?: TravelMeaning
  className?: string
}

type Mode = 'live' | 'waiting' | 'offline'

const TAP_SLOP_PX = 8
const DRAG_SLOP_PX = 4
const SAME_SPOT_PX = 6
const EDGE_HIT_MOUSE_PX = 10
const EDGE_HIT_TOUCH_PX = 18
const KEY_STEP = 0.01
const KEY_STEP_FINE = 0.002
const SVG_SIZE = 1000

const ARROW_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'])

interface DragState {
  ref: PointRef
  point: ZonePoint
}

function refKey(ref: PointRef): string {
  if (ref.kind === 'zone') return `zone-${ref.zone}-${ref.index}`
  if (ref.kind === 'trace') return `trace-${ref.index}`
  return `line-${ref.index}`
}

function sameRef(a: PointRef | null, b: PointRef): boolean {
  return a !== null && refKey(a) === refKey(b)
}

function toSvgPoints(points: ReadonlyArray<ZonePoint>): string {
  return points.map((point) => `${point.x * SVG_SIZE},${point.y * SVG_SIZE}`).join(' ')
}

function zoneColor(zone: EditorZone, style: ImageEditorZoneStyle): string {
  return style === 'guardian' ? GUARDIAN_ZONE_COLOR[zone.type] : DRAW_COLORS.green
}

const ZONE_TYPE_SHORT_NAME: Record<EditorZone['type'], string> = {
  intrusion: 'Intrusión',
  loitering: 'Merodeo',
  'gate-safety': 'Protege el portón',
}

function isTextTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('input,textarea,select,[contenteditable="true"]') !== null
}

/** El relleno de una zona aparece con opacidad al montarse (150 ms); con "reducir movimiento" entra de golpe. */
function useEntered(): boolean {
  const [entered, setEntered] = useState(false)
  useEffect(() => {
    const frame = requestAnimationFrame(() => setEntered(true))
    return () => cancelAnimationFrame(frame)
  }, [])
  return entered
}

interface ZoneShapeProps {
  zone: EditorZone
  color: string
  selected: boolean
}

function ZoneShape({ zone, color, selected }: ZoneShapeProps) {
  const entered = useEntered()
  return (
    <polygon
      data-testid="zone-shape"
      data-zone-type={zone.type}
      points={toSvgPoints(zone.points)}
      className="transition-opacity duration-150 ease-(--ease-out) motion-reduce:transition-none"
      style={{
        fill: color,
        fillOpacity: selected ? 0.3 : 0.18,
        stroke: color,
        strokeWidth: selected ? 3.5 : 2.5,
        strokeLinejoin: 'round',
        vectorEffect: 'non-scaling-stroke',
        opacity: entered ? 1 : 0,
      }}
    />
  )
}

interface PointHandleProps {
  point: ZonePoint
  label: string
  color: string
  selected: boolean
  interactive: boolean
  onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => void
  onPointerMove: (event: ReactPointerEvent<HTMLButtonElement>) => void
  onPointerUp: (event: ReactPointerEvent<HTMLButtonElement>) => void
  onPointerCancel: (event: ReactPointerEvent<HTMLButtonElement>) => void
  onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => void
  onSelect: () => void
}

/**
 * Un punto del dibujo: un botón de 44 px (zona de toque invisible) con el punto de color en el centro.
 * Al elegirlo crece y se vuelve blanco con el borde de color. Arrastrarlo no se anima: sigue al dedo.
 */
function PointHandle({
  point,
  label,
  color,
  selected,
  interactive,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onKeyDown,
  onSelect,
}: PointHandleProps) {
  const position: CSSProperties = { left: `${point.x * 100}%`, top: `${point.y * 100}%` }
  const dot = (
    <span
      aria-hidden="true"
      className={clsx(
        'pointer-events-none block rounded-full border-2 transition-[width,height,background-color] duration-100 ease-(--ease-out) motion-reduce:transition-none',
        selected ? 'size-4 border-[3px]' : 'size-3',
      )}
      style={{ borderColor: selected ? color : '#ffffff', backgroundColor: selected ? '#ffffff' : color }}
    />
  )

  if (!interactive) {
    return (
      <span aria-hidden="true" className="pointer-events-none absolute flex -translate-x-1/2 -translate-y-1/2 items-center justify-center" style={position}>
        {dot}
      </span>
    )
  }

  return (
    <button
      type="button"
      data-point
      aria-label={label}
      aria-pressed={selected}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onKeyDown={onKeyDown}
      onClick={onSelect}
      className="absolute z-10 flex size-11 -translate-x-1/2 -translate-y-1/2 touch-none items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-white"
      style={position}
    >
      {dot}
    </button>
  )
}

function ImageEditorView({
  editor,
  cameraId,
  cameraName,
  active = true,
  readOnly = false,
  zoneStyle,
  lineKind,
  zonesTool,
  lineTool,
  lineMeaning = 'exiting',
  className,
}: ImageEditorProps) {
  const { state, actions } = editor
  // En celular las herramientas van bajo la imagen: encima taparían parte de lo que hay que tocar.
  const overlayTools = useIsDesktop()
  const stageRef = useRef<HTMLDivElement | null>(null)
  const surfaceRef = useRef<HTMLDivElement | null>(null)
  const playerRef = useRef<CameraPlayerHandle | null>(null)

  const [videoElement, setVideoElement] = useState<HTMLVideoElement | null>(null)
  const [videoSize, setVideoSize] = useState<{ width: number; height: number } | null>(null)
  const [status, setStatus] = useState<CameraPlayerStatus>(active ? 'connecting' : 'unavailable')
  const [stageBox, setStageBox] = useState<{ width: number; height: number } | null>(null)
  const [drag, setDrag] = useState<DragState | null>(null)
  const [blocked, setBlocked] = useState<string | null>(null)

  // --- Medidas: el video con franjas (contain) define sobre qué superficie se dibuja ---

  useLayoutEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const measure = () => {
      const width = stage.clientWidth
      const height = stage.clientHeight
      setStageBox((previous) => (previous && previous.width === width && previous.height === height ? previous : { width, height }))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(stage)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!videoElement) return
    const read = () => {
      const { videoWidth, videoHeight } = videoElement
      setVideoSize(videoWidth > 0 && videoHeight > 0 ? { width: videoWidth, height: videoHeight } : null)
    }
    read()
    videoElement.addEventListener('loadedmetadata', read)
    videoElement.addEventListener('resize', read)
    return () => {
      videoElement.removeEventListener('loadedmetadata', read)
      videoElement.removeEventListener('resize', read)
    }
  }, [videoElement, status])

  const offline = !active || status === 'failed' || status === 'unavailable'
  const videoRect = useMemo(
    () => (stageBox && videoSize ? computeVideoRect(stageBox.width, stageBox.height, videoSize.width, videoSize.height) : null),
    [stageBox, videoSize],
  )
  const mode: Mode = offline ? 'offline' : videoRect ? 'live' : 'waiting'
  const fullRect: SurfaceRect | null = stageBox ? { left: 0, top: 0, width: stageBox.width, height: stageBox.height } : null
  const surface: SurfaceRect | null = mode === 'live' ? videoRect : fullRect

  const canPlace = !readOnly && mode === 'live'
  const canPrune = !readOnly
  const hasLineTool = lineKind !== null
  const tool: EditorTool = hasLineTool ? state.tool : 'zones'
  const lineStyleColor = lineKind ? LINE_COLOR[lineKind] : LINE_COLOR.direction

  useEffect(() => {
    if (mode === 'live') setBlocked(null)
  }, [mode])

  // --- Estado visible con el arrastre en curso (el resto de la hoja no se entera hasta soltar) ---

  const view = useMemo(() => {
    if (!drag) return { zones: state.zones, trace: state.trace, line: state.line }
    const { ref, point } = drag
    if (ref.kind === 'zone') {
      return {
        zones: state.zones.map((zone, zoneIndex) =>
          zoneIndex === ref.zone ? { ...zone, points: zone.points.map((p, i) => (i === ref.index ? point : p)) } : zone,
        ),
        trace: state.trace,
        line: state.line,
      }
    }
    if (ref.kind === 'trace') {
      return { zones: state.zones, trace: state.trace.map((p, i) => (i === ref.index ? point : p)), line: state.line }
    }
    const line: DirectionLine | null = state.line
      ? ref.index === 0
        ? { ...state.line, from: point }
        : { ...state.line, to: point }
      : null
    return { zones: state.zones, trace: state.trace, line }
  }, [drag, state.zones, state.trace, state.line])

  // --- Gestos ---

  const activePointer = useRef<number | null>(null)
  const lastPointerType = useRef<string>('mouse')
  const tapRef = useRef<{ pointerId: number; x: number; y: number; pointerType: string } | null>(null)
  const dragRef = useRef<{
    ref: PointRef
    startX: number
    startY: number
    moved: boolean
  } | null>(null)
  const frameRef = useRef<number | null>(null)
  const pendingPoint = useRef<ZonePoint | null>(null)

  useEffect(
    () => () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current)
    },
    [],
  )

  const pointFromEvent = useCallback((clientX: number, clientY: number): ZonePoint | null => {
    const element = surfaceRef.current
    if (!element) return null
    return toNormalizedPoint(element.getBoundingClientRect(), clientX, clientY)
  }, [])

  const surfaceSize = useCallback((): { width: number; height: number } => {
    const rect = surfaceRef.current?.getBoundingClientRect()
    return { width: rect?.width ?? 0, height: rect?.height ?? 0 }
  }, [])

  const focusSurface = useCallback(() => {
    surfaceRef.current?.focus({ preventScroll: true })
  }, [])

  const pruneSelected = useCallback(
    (ref: PointRef) => {
      actions.removePoint(ref)
      focusSurface()
    },
    [actions, focusSurface],
  )

  const handlePointDown = (ref: PointRef) => (event: ReactPointerEvent<HTMLButtonElement>) => {
    lastPointerType.current = event.pointerType
    if (event.pointerType === 'mouse' && event.button !== 0) return
    event.stopPropagation()
    if (activePointer.current !== null) return
    if (event.altKey && event.pointerType === 'mouse') {
      pruneSelected(ref)
      return
    }
    activePointer.current = event.pointerId
    event.currentTarget.setPointerCapture?.(event.pointerId)
    dragRef.current = { ref, startX: event.clientX, startY: event.clientY, moved: false }
    actions.selectPoint(ref)
  }

  const flushPending = useCallback(() => {
    frameRef.current = null
    const point = pendingPoint.current
    const current = dragRef.current
    if (point && current) setDrag({ ref: current.ref, point })
  }, [])

  const handlePointMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const current = dragRef.current
    if (!current || event.pointerId !== activePointer.current) return
    if (!current.moved) {
      if (Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < DRAG_SLOP_PX) return
      if (!canPlace) {
        setBlocked('Sin video no se pueden mover los puntos a ciegas. Reintenta el video para ajustarlos.')
        return
      }
      current.moved = true
    }
    const point = pointFromEvent(event.clientX, event.clientY)
    if (!point) return
    pendingPoint.current = point
    if (frameRef.current === null) frameRef.current = requestAnimationFrame(flushPending)
  }

  const finishPointGesture = (event: ReactPointerEvent<HTMLButtonElement>, commit: boolean) => {
    const current = dragRef.current
    if (!current || event.pointerId !== activePointer.current) return
    event.currentTarget.releasePointerCapture?.(event.pointerId)
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current)
      frameRef.current = null
    }
    activePointer.current = null
    dragRef.current = null
    pendingPoint.current = null
    setDrag(null)
    if (!commit || !current.moved) return
    const point = pointFromEvent(event.clientX, event.clientY)
    if (point) actions.movePoint(current.ref, point)
  }

  const handlePointKey = (ref: PointRef) => (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (ARROW_KEYS.has(event.key)) {
      event.preventDefault()
      event.stopPropagation()
      if (!canPlace) {
        setBlocked('Sin video no se pueden mover los puntos a ciegas. Reintenta el video para ajustarlos.')
        return
      }
      const resolved =
        ref.kind === 'zone'
          ? state.zones[ref.zone]?.points[ref.index]
          : ref.kind === 'trace'
            ? state.trace[ref.index]
            : ref.index === 0
              ? state.line?.from
              : state.line?.to
      if (!resolved) return
      const step = event.shiftKey ? KEY_STEP_FINE : KEY_STEP
      const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
      const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
      actions.movePoint(ref, { x: clamp01(resolved.x + dx), y: clamp01(resolved.y + dy) }, `key-${refKey(ref)}`)
      return
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && canPrune) {
      event.preventDefault()
      event.stopPropagation()
      pruneSelected(ref)
    }
  }

  const handleTap = useCallback(
    (point: ZonePoint, pointerType: string) => {
      if (readOnly) return
      if (!canPlace) {
        actions.selectPoint(null)
        setBlocked(
          mode === 'waiting'
            ? 'Espera a que llegue el video para dibujar.'
            : 'Sin video no se puede dibujar. Reintenta el video para agregar puntos.',
        )
        return
      }
      setBlocked(null)
      if (hasLineTool && state.tool === 'line') {
        actions.setLinePoint(point, exitSideFor('left', lineMeaning))
        return
      }
      const { width, height } = surfaceSize()
      if (state.trace.length === 0) {
        const edge = findNearestEdge(
          state.zones.map((zone) => zone.points),
          point,
          width,
          height,
          pointerType === 'touch' ? EDGE_HIT_TOUCH_PX : EDGE_HIT_MOUSE_PX,
        )
        if (edge) {
          actions.insertPoint(edge.zoneIndex, edge.insertIndex, edge.point)
          return
        }
      } else {
        const last = state.trace[state.trace.length - 1]
        if (last && pixelDistance(last, point, width, height) < SAME_SPOT_PX) return
      }
      actions.addTracePoint(point)
    },
    [actions, canPlace, hasLineTool, lineMeaning, mode, readOnly, state.trace, state.tool, state.zones, surfaceSize],
  )

  const handleSurfaceDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    lastPointerType.current = event.pointerType
    if (event.pointerType === 'mouse' && event.button !== 0) return
    // Un clic anterior cuyo "soltar" se perdió (mouse fuera del lienzo) no debe bloquear el siguiente.
    if (activePointer.current !== null && activePointer.current !== event.pointerId) return
    activePointer.current = event.pointerId
    // Con el puntero capturado, soltar fuera del lienzo igual llega aquí.
    event.currentTarget.setPointerCapture?.(event.pointerId)
    tapRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, pointerType: event.pointerType }
  }

  const handleSurfaceMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const tap = tapRef.current
    if (!tap || event.pointerId !== tap.pointerId) return
    if (Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > TAP_SLOP_PX) tapRef.current = null
  }

  const handleSurfaceUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerId !== activePointer.current) return
    activePointer.current = null
    event.currentTarget.releasePointerCapture?.(event.pointerId)
    const tap = tapRef.current
    tapRef.current = null
    if (!tap || tap.pointerId !== event.pointerId) return
    const point = pointFromEvent(event.clientX, event.clientY)
    if (point) handleTap(point, tap.pointerType)
  }

  const handleSurfaceCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerId !== activePointer.current) return
    activePointer.current = null
    tapRef.current = null
    event.currentTarget.releasePointerCapture?.(event.pointerId)
  }

  const handleContextMenu = (event: ReactMouseEvent) => {
    event.preventDefault()
    // Una pulsación larga con el dedo también lanza este evento: solo cuenta el clic derecho.
    if (lastPointerType.current !== 'mouse' || readOnly) return
    if (hasLineTool && state.tool === 'line') actions.cancelLineStart()
    else actions.closeZone()
  }

  const handleDoubleClick = () => {
    if (readOnly || lastPointerType.current !== 'mouse' || (hasLineTool && state.tool === 'line')) return
    actions.closeZone()
  }

  const handleRootKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isTextTarget(event.target)) return
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      if (!readOnly) actions.undo()
      return
    }
    if (readOnly) return
    if (event.key === 'Enter' && event.target === surfaceRef.current && !(hasLineTool && state.tool === 'line')) {
      event.preventDefault()
      actions.closeZone()
      return
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && state.selectedPoint) {
      event.preventDefault()
      pruneSelected(state.selectedPoint)
    }
  }

  const retryVideo = () => {
    setStatus('connecting')
    playerRef.current?.retry()
  }

  // --- Dibujo ---

  const aspect = surface && surface.width > 0 && surface.height > 0 ? surface.width / surface.height : DEFAULT_VIDEO_ASPECT
  const line = view.line
  const arrowSide = line ? arrowSideFor(line.exitSide, lineKind === 'passage' ? 'exiting' : lineMeaning) : 'left'
  const arrow = line ? getArrowTowards(line, arrowSide, aspect) : null
  const meaning: TravelMeaning = lineKind === 'passage' ? 'exiting' : lineMeaning

  const selectionLabel = useMemo(() => {
    const ref = state.selectedPoint
    if (!ref) return ''
    return `${pointLabel(ref, lineTool?.label)} elegido.`
  }, [state.selectedPoint, lineTool?.label])

  const hint = describeHint({
    readOnly,
    mode,
    tool,
    zoneCount: state.zones.length,
    traceLength: state.trace.length,
    hasLine: state.line !== null,
    hasLineStart: state.lineStart !== null,
    lineKind,
    hasSelection: state.selectedPoint !== null,
  })
  const message = blocked
    ? { tone: 'warning' as const, text: blocked }
    : state.notice
      ? { tone: state.notice.tone, text: state.notice.text, id: state.notice.id }
      : null

  const offlineLabel = active ? 'Sin señal' : 'Desactivada'
  const offlineText = !active ? 'Cámara desactivada. Se muestran las zonas guardadas' : 'Se muestran las zonas guardadas'

  return (
    <div className={clsx('flex flex-col gap-3', className)} onKeyDown={handleRootKeyDown}>
      <div
        ref={stageRef}
        role="group"
        aria-label={`Imagen de ${cameraName} con las zonas y la línea`}
        data-mode={mode}
        className="@container relative aspect-video w-full shrink-0 overflow-hidden bg-video text-white max-lg:max-h-[42dvh] lg:rounded-[14px]"
      >
        <CameraPlayer
          ref={playerRef}
          cameraId={cameraId}
          name={cameraName}
          variant="minimal"
          quality="main"
          objectFit="contain"
          unavailableReason={active ? null : 'inactive'}
          videoRef={setVideoElement}
          onStatusChange={setStatus}
        />

        {offline ? (
          <div
            data-testid="offline-grid"
            className="absolute inset-0 z-10"
            style={{
              backgroundColor: 'var(--c-video)',
              backgroundImage:
                'linear-gradient(to right, rgba(255,255,255,0.07) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.07) 1px, transparent 1px)',
              backgroundSize: '10% 12.5%',
            }}
          />
        ) : null}

        {surface ? (
          <div
            ref={surfaceRef}
            data-testid="editor-surface"
            {...{ [SHEET_NO_DRAG_ATTRIBUTE]: '' }}
            tabIndex={readOnly ? -1 : 0}
            role="group"
            aria-label={
              readOnly
                ? 'Dibujo de solo lectura'
                : canPlace
                  ? 'Lienzo de dibujo: toca la imagen para agregar puntos'
                  : 'Lienzo de dibujo: solo se pueden elegir y borrar puntos'
            }
            onPointerDown={handleSurfaceDown}
            onPointerMove={handleSurfaceMove}
            onPointerUp={handleSurfaceUp}
            onPointerCancel={handleSurfaceCancel}
            onContextMenu={handleContextMenu}
            onDoubleClick={handleDoubleClick}
            className={clsx(
              'absolute z-20 touch-none select-none outline-none focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-inset',
              canPlace ? 'cursor-crosshair' : 'cursor-default',
            )}
            style={{ left: surface.left, top: surface.top, width: surface.width, height: surface.height }}
          >
            <svg
              aria-hidden="true"
              viewBox={`0 0 ${SVG_SIZE} ${SVG_SIZE}`}
              preserveAspectRatio="none"
              className="pointer-events-none absolute inset-0 size-full overflow-visible"
            >
              {view.zones.map((zone, zoneIndex) => (
                <ZoneShape
                  key={`zone-${zoneIndex}`}
                  zone={zone}
                  color={zoneColor(zone, zoneStyle)}
                  selected={state.selectedZone === zoneIndex}
                />
              ))}

              {view.trace.length > 0 ? (
                <g data-testid="trace-shape">
                  {view.trace.length >= 3 ? (
                    <polygon
                      points={toSvgPoints(view.trace)}
                      style={{ fill: DRAW_COLORS.trace, fillOpacity: 0.12, stroke: 'none' }}
                    />
                  ) : null}
                  <polyline
                    points={toSvgPoints(view.trace)}
                    fill="none"
                    strokeDasharray="8 6"
                    strokeLinejoin="round"
                    style={{ stroke: DRAW_COLORS.trace, strokeWidth: 2.5, vectorEffect: 'non-scaling-stroke' }}
                  />
                </g>
              ) : null}

              {line && arrow ? (
                <g data-testid="line-shape" data-exit-side={line.exitSide} data-arrow-side={arrowSide}>
                  <line
                    x1={line.from.x * SVG_SIZE}
                    y1={line.from.y * SVG_SIZE}
                    x2={line.to.x * SVG_SIZE}
                    y2={line.to.y * SVG_SIZE}
                    strokeLinecap="round"
                    style={{ stroke: lineStyleColor, strokeWidth: 4, vectorEffect: 'non-scaling-stroke' }}
                  />
                  <line
                    data-testid="line-arrow"
                    x1={arrow.base.x * SVG_SIZE}
                    y1={arrow.base.y * SVG_SIZE}
                    x2={arrow.tip.x * SVG_SIZE}
                    y2={arrow.tip.y * SVG_SIZE}
                    strokeLinecap="round"
                    style={{ stroke: lineStyleColor, strokeWidth: 4, vectorEffect: 'non-scaling-stroke' }}
                  />
                  <polygon
                    points={toSvgPoints([arrow.tip, ...arrow.barbs])}
                    strokeLinejoin="round"
                    style={{ fill: lineStyleColor, stroke: lineStyleColor, strokeWidth: 3, vectorEffect: 'non-scaling-stroke' }}
                  />
                </g>
              ) : null}
            </svg>

            {/* Rótulos: HTML, para que el texto no se estire con el lienzo. */}
            <div aria-hidden="true" className="pointer-events-none absolute inset-0">
              {view.zones.length > 1 || zoneStyle === 'guardian'
                ? view.zones.map((zone, zoneIndex) => {
                    const center = centroid(zone.points)
                    return (
                      <span
                        key={`label-${zoneIndex}`}
                        className="absolute -translate-x-1/2 -translate-y-1/2 rounded-md bg-black/60 px-1.5 py-0.5 text-[11px] font-semibold whitespace-nowrap text-white"
                        style={{ left: `${center.x * 100}%`, top: `${center.y * 100}%` }}
                      >
                        {zoneStyle === 'guardian' ? `${zoneIndex + 1} · ${ZONE_TYPE_SHORT_NAME[zone.type]}` : `Zona ${zoneIndex + 1}`}
                      </span>
                    )
                  })
                : null}
              {line && arrow ? (
                <>
                  <span
                    data-testid="line-arrow-label"
                    className="absolute -translate-x-1/2 -translate-y-1/2 rounded-lg bg-black/70 px-2 py-1 text-xs font-bold whitespace-nowrap text-white"
                    style={{
                      left: `${clamp01(arrow.tip.x + (arrow.tip.x - arrow.base.x) * 0.55) * 100}%`,
                      top: `${clamp01(arrow.tip.y + (arrow.tip.y - arrow.base.y) * 0.55) * 100}%`,
                    }}
                  >
                    {lineKind === 'passage' ? 'Afuera' : meaning === 'entering' ? 'Entra' : 'Sale'}
                  </span>
                  {lineKind === 'passage' ? (
                    <span
                      data-testid="line-inside-label"
                      className="absolute -translate-x-1/2 -translate-y-1/2 rounded-lg bg-black/70 px-2 py-1 text-xs font-bold whitespace-nowrap text-white"
                      style={{
                        left: `${clamp01(arrow.base.x - (arrow.tip.x - arrow.base.x) * 0.55) * 100}%`,
                        top: `${clamp01(arrow.base.y - (arrow.tip.y - arrow.base.y) * 0.55) * 100}%`,
                      }}
                    >
                      Adentro
                    </span>
                  ) : null}
                </>
              ) : null}
            </div>

            {state.lineStart ? (
              <PointHandle
                point={state.lineStart}
                label="Primer extremo de la línea"
                color={lineStyleColor}
                selected={false}
                interactive={false}
                onPointerDown={() => undefined}
                onPointerMove={() => undefined}
                onPointerUp={() => undefined}
                onPointerCancel={() => undefined}
                onKeyDown={() => undefined}
                onSelect={() => undefined}
              />
            ) : null}

            {view.zones.flatMap((zone, zoneIndex) =>
              zone.points.map((point, index) => {
                const ref: PointRef = { kind: 'zone', zone: zoneIndex, index }
                return (
                  <PointHandle
                    key={refKey(ref)}
                    point={point}
                    label={pointLabel(ref)}
                    color={zoneColor(zone, zoneStyle)}
                    selected={sameRef(state.selectedPoint, ref)}
                    interactive={!readOnly}
                    onPointerDown={handlePointDown(ref)}
                    onPointerMove={handlePointMove}
                    onPointerUp={(event) => finishPointGesture(event, true)}
                    onPointerCancel={(event) => finishPointGesture(event, false)}
                    onKeyDown={handlePointKey(ref)}
                    onSelect={() => actions.selectPoint(ref)}
                  />
                )
              }),
            )}

            {view.trace.map((point, index) => {
              const ref: PointRef = { kind: 'trace', index }
              return (
                <PointHandle
                  key={refKey(ref)}
                  point={point}
                  label={pointLabel(ref)}
                  color={DRAW_COLORS.cyan}
                  selected={sameRef(state.selectedPoint, ref)}
                  interactive={!readOnly}
                  onPointerDown={handlePointDown(ref)}
                  onPointerMove={handlePointMove}
                  onPointerUp={(event) => finishPointGesture(event, true)}
                  onPointerCancel={(event) => finishPointGesture(event, false)}
                  onKeyDown={handlePointKey(ref)}
                  onSelect={() => actions.selectPoint(ref)}
                />
              )
            })}

            {line
              ? ([line.from, line.to] as const).map((point, index) => {
                  const ref: PointRef = { kind: 'line', index: index === 0 ? 0 : 1 }
                  return (
                    <PointHandle
                      key={refKey(ref)}
                      point={point}
                      label={pointLabel(ref, lineTool?.label)}
                      color={lineStyleColor}
                      selected={sameRef(state.selectedPoint, ref)}
                      interactive={!readOnly}
                      onPointerDown={handlePointDown(ref)}
                      onPointerMove={handlePointMove}
                      onPointerUp={(event) => finishPointGesture(event, true)}
                      onPointerCancel={(event) => finishPointGesture(event, false)}
                      onKeyDown={handlePointKey(ref)}
                      onSelect={() => actions.selectPoint(ref)}
                    />
                  )
                })
              : null}
          </div>
        ) : null}

        <div className="pointer-events-none absolute inset-x-0 top-0 z-30 flex items-start justify-between gap-2 p-2.5 @md:p-3">
          {mode === 'offline' ? (
            <span className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full bg-black/65 px-2.5 py-1 text-xs font-semibold text-white">
              <span aria-hidden="true" className="size-2 rounded-full bg-pass-tone-danger" />
              {offlineLabel}
            </span>
          ) : mode === 'live' ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-black/55 px-2.5 py-1 text-xs font-semibold text-white">
              <span aria-hidden="true" className="size-2 rounded-full bg-pass-tone-success" />
              En vivo
            </span>
          ) : (
            <span />
          )}

          {hasLineTool && lineTool && !readOnly && overlayTools ? (
            <div role="group" aria-label="Herramienta del dibujo" className="pointer-events-auto flex gap-1 rounded-xl bg-black/55 p-1">
              {(
                [
                  ['zones', zonesTool, CubeTransparentIcon],
                  ['line', lineTool, ArrowTrendingUpIcon],
                ] as const
              ).map(([value, labels, Icon]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={state.tool === value}
                  aria-label={labels.label}
                  onClick={() => actions.setTool(value)}
                  className={clsx(
                    'inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold transition-[background-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100',
                    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white',
                    state.tool === value ? 'bg-brand text-brand-fg' : 'text-white pointer-fine:hover:bg-white/15',
                  )}
                >
                  <Icon aria-hidden="true" className="size-4 shrink-0" />
                  <span className="@md:hidden">{labels.shortLabel}</span>
                  <span className="hidden @md:inline">{labels.label}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>

        {mode === 'offline' ? (
          <div className="absolute inset-x-0 bottom-0 z-30 flex flex-wrap items-center justify-center gap-2 p-3">
            <span className="rounded-full bg-black/65 px-3 py-1.5 text-xs font-medium text-white">{offlineText}</span>
            {active ? (
              <button type="button" onClick={retryVideo} className={clsx(EDITOR_BUTTON, 'bg-white text-[#0b1f33]')}>
                <ArrowPathIcon aria-hidden="true" className="size-4" />
                Reintentar
              </button>
            ) : null}
          </div>
        ) : null}

      </div>

      <div className="flex flex-col gap-2 max-lg:px-4">
        {hasLineTool && lineTool && !readOnly && !overlayTools ? (
          <SegmentedControl<EditorTool>
            aria-label="Herramienta del dibujo"
            className="flex! w-full *:min-w-0 *:flex-1"
            options={[
              { value: 'zones', label: zonesTool.label, icon: CubeTransparentIcon },
              { value: 'line', label: lineTool.label, icon: ArrowTrendingUpIcon },
            ]}
            value={state.tool}
            onChange={actions.setTool}
          />
        ) : null}
        <p className="min-h-5 text-[13px] leading-snug text-fg-muted">{hint}</p>

        {!readOnly ? <EditorToolbar editor={editor} lineKind={lineKind} canPlace={canPlace} readOnly={readOnly} /> : null}

        <div aria-live="polite" role="status" className={message ? undefined : 'sr-only'} data-testid="editor-message">
          {message ? (
            <p
              className={clsx(
                'flex items-start gap-2 rounded-xl px-3 py-2 text-[13px] leading-snug',
                message.tone === 'warning' ? 'bg-warning/12 text-warning' : 'bg-surface-2 text-fg-muted',
              )}
            >
              {message.tone === 'warning' ? (
                <ExclamationTriangleIcon aria-hidden="true" className="mt-px size-4 shrink-0" />
              ) : (
                <InformationCircleIcon aria-hidden="true" className="mt-px size-4 shrink-0" />
              )}
              {message.text}
            </p>
          ) : (
            selectionLabel
          )}
        </div>
      </div>
    </div>
  )
}

function pointLabel(ref: PointRef, lineLabel = 'línea'): string {
  if (ref.kind === 'zone') return `Punto ${ref.index + 1} de la zona ${ref.zone + 1}`
  if (ref.kind === 'trace') return `Punto ${ref.index + 1} del trazado en curso`
  return `Extremo ${ref.index + 1} de la ${lineLabel.charAt(0).toLowerCase()}${lineLabel.slice(1)}`
}

interface HintInput {
  readOnly: boolean
  mode: Mode
  tool: EditorTool
  zoneCount: number
  traceLength: number
  hasLine: boolean
  hasLineStart: boolean
  lineKind: EditorLineKind | null
  hasSelection: boolean
}

function describeHint(input: HintInput): string {
  if (input.readOnly) return 'Solo lectura: no se puede cambiar el dibujo.'
  if (input.mode === 'offline') return 'Sin video no se puede dibujar ni mover puntos. Puedes elegir un punto y borrarlo.'
  if (input.mode === 'waiting') return 'Esperando el video para poder dibujar.'
  if (input.lineKind !== null && input.tool === 'line') {
    if (input.hasLineStart) return 'Marca el segundo punto de la línea.'
    if (input.hasLine) {
      return input.lineKind === 'passage'
        ? 'Arrastra los extremos para moverla. Dibújala sobre la puerta, de lado a lado. La línea solo cuenta quién entra y quién sale.'
        : 'Arrastra los extremos para moverla. La flecha muestra hacia dónde se mueve el vehículo.'
    }
    return input.lineKind === 'passage'
      ? 'Marca los dos extremos de la línea sobre la puerta, de lado a lado. La línea solo cuenta quién entra y quién sale.'
      : 'Marca los dos extremos de la línea, de lado a lado del portón.'
  }
  if (input.traceLength > 0) {
    return input.traceLength < 3
      ? `Sigue marcando puntos: llevas ${input.traceLength} y se necesitan al menos 3.`
      : 'Ya puedes cerrar la zona con el botón "Cerrar zona" (también doble clic o Enter).'
  }
  if (input.hasSelection) return 'Arrastra un punto para moverlo. Toca el borde para agregar otro.'
  if (input.zoneCount > 0) return 'Toca un punto para elegirlo o toca la imagen para empezar otra zona.'
  return 'Toca la imagen para marcar los puntos de una zona nueva. Con 3 o más, pulsa "Cerrar zona".'
}

/**
 * Editor de zonas y líneas sobre la imagen en vivo de una cámara. Funciona igual con ratón, dedo y
 * lápiz (Pointer Events) y con teclado. Vive dentro de una hoja: no abre ningún modal propio.
 */
export const ImageEditor = memo(ImageEditorView)
