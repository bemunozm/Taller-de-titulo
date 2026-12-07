import {
  DIRECTION_LINE_MIN_LENGTH,
  LOITER_SECONDS,
  clampLoiterSeconds,
  ZONE_LIMITS,
  type DirectionLine,
  type GuardianZone,
  type GuardianZoneType,
  type LprExitSide,
  type ZonePoint,
} from '@/types/index'
import { directionLineLength, flipExitSide } from '@/helpers/directionLine'
import { clamp01 } from './editorGeometry'

/** Herramienta activa del editor: dibujar zonas o la línea (de sentido o de paso, según la hoja). */
export type EditorTool = 'zones' | 'line'

export interface EditorZone {
  points: ZonePoint[]
  type: GuardianZoneType
  loiterSeconds: number
}

/** Un punto del dibujo: de una zona cerrada, del trazado en curso o de la línea. */
export type PointRef =
  | { kind: 'zone'; zone: number; index: number }
  | { kind: 'trace'; index: number }
  | { kind: 'line'; index: 0 | 1 }

export interface EditorNotice {
  /** Cambia con cada aviso, así un lector de pantalla vuelve a anunciar el mismo texto. */
  id: number
  tone: 'info' | 'warning'
  text: string
}

interface Snapshot {
  zones: EditorZone[]
  trace: ZonePoint[]
  line: DirectionLine | null
  lineStart: ZonePoint | null
}

export interface EditorState extends Snapshot {
  tool: EditorTool
  selectedZone: number | null
  selectedPoint: PointRef | null
  notice: EditorNotice | null
  noticeSeq: number
  history: Snapshot[]
  /** Mover con el teclado repite la misma acción: se funde en un solo paso del historial. */
  coalesceKey: string | null
}

export const HISTORY_LIMIT = 50

export const EDITOR_MESSAGES = {
  needThreePoints: 'Se necesitan al menos 3 puntos para cerrar una zona.',
  maxPoints: `Esta zona llegó a ${ZONE_LIMITS.maxPoints} puntos, el máximo.`,
  maxZones: `Ya hay ${ZONE_LIMITS.maxZones} zonas, el máximo. Borra una para dibujar otra.`,
  zoneRemovedTooSmall: `La zona quedó con menos de ${ZONE_LIMITS.minPoints} puntos y se eliminó.`,
  lineTooShort: 'La línea es muy corta: marca el segundo punto más lejos del primero.',
  lineExists: 'Ya hay una línea: arrastra sus extremos o bórrala para dibujar otra.',
  lineRemovedByPoint: 'Quitar un extremo borra la línea.',
} as const

const MAX_TRACE_POINTS: number = ZONE_LIMITS.maxPoints

export interface EditorInit {
  zones?: ReadonlyArray<{ points: ZonePoint[]; type?: GuardianZoneType; loiterSeconds?: number }>
  line?: DirectionLine | null
  tool?: EditorTool
}

export function createEditorState({ zones = [], line = null, tool = 'zones' }: EditorInit = {}): EditorState {
  return {
    zones: zones.map((zone) => ({
      points: zone.points.map((point) => ({ ...point })),
      type: zone.type ?? 'intrusion',
      loiterSeconds: zone.loiterSeconds ?? LOITER_SECONDS.default,
    })),
    trace: [],
    line: line ? { from: { ...line.from }, to: { ...line.to }, exitSide: line.exitSide } : null,
    lineStart: null,
    tool,
    selectedZone: null,
    selectedPoint: null,
    notice: null,
    noticeSeq: 0,
    history: [],
    coalesceKey: null,
  }
}

export type EditorAction =
  | { type: 'setTool'; tool: EditorTool }
  | { type: 'addTracePoint'; point: ZonePoint }
  | { type: 'closeZone'; zoneType?: GuardianZoneType }
  | { type: 'insertPoint'; zone: number; index: number; point: ZonePoint }
  | { type: 'movePoint'; ref: PointRef; point: ZonePoint; coalesceKey?: string }
  | { type: 'removePoint'; ref: PointRef }
  | { type: 'selectPoint'; ref: PointRef | null }
  | { type: 'selectZone'; zone: number | null }
  | { type: 'deleteZone'; zone: number }
  | { type: 'discardTrace' }
  | { type: 'clearZones' }
  | { type: 'setLinePoint'; point: ZonePoint; exitSide: LprExitSide }
  | { type: 'cancelLineStart' }
  | { type: 'deleteLine' }
  | { type: 'flipLine' }
  | { type: 'replaceLine'; line: DirectionLine | null }
  | { type: 'updateZone'; zone: number; patch: Partial<Pick<EditorZone, 'type' | 'loiterSeconds'>>; coalesceKey?: string }
  | { type: 'undo' }
  | { type: 'dismissNotice' }

function snapshotOf(state: EditorState): Snapshot {
  return {
    zones: state.zones,
    trace: state.trace,
    line: state.line,
    lineStart: state.lineStart,
  }
}

/** Guarda el estado actual para "Deshacer". Las estructuras son inmutables, así que basta la referencia. */
function withHistory(state: EditorState, coalesceKey: string | null = null): EditorState {
  if (coalesceKey !== null && state.coalesceKey === coalesceKey) return state
  return {
    ...state,
    history: [...state.history, snapshotOf(state)].slice(-HISTORY_LIMIT),
    coalesceKey,
  }
}

function withNotice(state: EditorState, tone: EditorNotice['tone'], text: string): EditorState {
  const noticeSeq = state.noticeSeq + 1
  return { ...state, noticeSeq, notice: { id: noticeSeq, tone, text } }
}

function clearNotice(state: EditorState): EditorState {
  return state.notice === null ? state : { ...state, notice: null }
}

function replaceAt<T>(items: ReadonlyArray<T>, index: number, value: T): T[] {
  return items.map((item, i) => (i === index ? value : item))
}

function pointsEqual(a: ZonePoint, b: ZonePoint): boolean {
  return a.x === b.x && a.y === b.y
}

function afterZoneRemoved(selectedZone: number | null, removed: number): number | null {
  if (selectedZone === null || selectedZone === removed) return null
  return selectedZone > removed ? selectedZone - 1 : selectedZone
}

export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case 'setTool': {
      if (state.tool === action.tool) return state
      return {
        ...state,
        tool: action.tool,
        lineStart: action.tool === 'line' ? state.lineStart : null,
        selectedPoint: null,
        notice: null,
        coalesceKey: null,
      }
    }

    case 'addTracePoint': {
      if (state.trace.length >= MAX_TRACE_POINTS) return withNotice(state, 'warning', EDITOR_MESSAGES.maxPoints)
      const next = withHistory(state)
      return {
        ...next,
        trace: [...state.trace, action.point],
        selectedZone: null,
        selectedPoint: { kind: 'trace', index: state.trace.length },
        notice: null,
      }
    }

    case 'closeZone': {
      if (state.trace.length === 0) return state
      if (state.trace.length < ZONE_LIMITS.minPoints) return withNotice(state, 'info', EDITOR_MESSAGES.needThreePoints)
      if (state.zones.length >= ZONE_LIMITS.maxZones) return withNotice(state, 'warning', EDITOR_MESSAGES.maxZones)
      const next = withHistory(state)
      const zone: EditorZone = {
        points: state.trace,
        type: action.zoneType ?? 'intrusion',
        loiterSeconds: LOITER_SECONDS.default,
      }
      return {
        ...next,
        zones: [...state.zones, zone],
        trace: [],
        selectedZone: state.zones.length,
        selectedPoint: null,
        notice: null,
      }
    }

    case 'insertPoint': {
      const zone = state.zones[action.zone]
      if (!zone) return state
      if (zone.points.length >= ZONE_LIMITS.maxPoints) return withNotice(state, 'warning', EDITOR_MESSAGES.maxPoints)
      const next = withHistory(state)
      const points = [...zone.points.slice(0, action.index), action.point, ...zone.points.slice(action.index)]
      return {
        ...next,
        zones: replaceAt(state.zones, action.zone, { ...zone, points }),
        selectedZone: action.zone,
        selectedPoint: { kind: 'zone', zone: action.zone, index: action.index },
        notice: null,
      }
    }

    case 'movePoint': {
      const point = { x: clamp01(action.point.x), y: clamp01(action.point.y) }
      const { ref } = action
      const key = action.coalesceKey ?? null

      if (ref.kind === 'line') {
        const line = state.line
        if (!line) return state
        const moved = ref.index === 0 ? { ...line, from: point } : { ...line, to: point }
        if (pointsEqual(ref.index === 0 ? line.from : line.to, point)) return { ...state, selectedPoint: ref }
        if (directionLineLength(moved) < DIRECTION_LINE_MIN_LENGTH) {
          return withNotice({ ...state, selectedPoint: ref }, 'warning', EDITOR_MESSAGES.lineTooShort)
        }
        const next = withHistory(state, key)
        return { ...next, line: moved, selectedPoint: ref, notice: null, coalesceKey: key }
      }

      if (ref.kind === 'trace') {
        const current = state.trace[ref.index]
        if (!current) return state
        if (pointsEqual(current, point)) return { ...state, selectedPoint: ref }
        const next = withHistory(state, key)
        return { ...next, trace: replaceAt(state.trace, ref.index, point), selectedPoint: ref, notice: null, coalesceKey: key }
      }

      const zone = state.zones[ref.zone]
      const current = zone?.points[ref.index]
      if (!zone || !current) return state
      if (pointsEqual(current, point)) return { ...state, selectedZone: ref.zone, selectedPoint: ref }
      const next = withHistory(state, key)
      return {
        ...next,
        zones: replaceAt(state.zones, ref.zone, { ...zone, points: replaceAt(zone.points, ref.index, point) }),
        selectedZone: ref.zone,
        selectedPoint: ref,
        notice: null,
        coalesceKey: key,
      }
    }

    case 'removePoint': {
      const { ref } = action
      if (ref.kind === 'line') {
        if (!state.line) return state
        const next = withHistory(state)
        return withNotice({ ...next, line: null, lineStart: null, selectedPoint: null }, 'info', EDITOR_MESSAGES.lineRemovedByPoint)
      }
      if (ref.kind === 'trace') {
        if (!state.trace[ref.index]) return state
        const next = withHistory(state)
        return { ...next, trace: state.trace.filter((_, i) => i !== ref.index), selectedPoint: null, notice: null }
      }
      const zone = state.zones[ref.zone]
      if (!zone || !zone.points[ref.index]) return state
      const next = withHistory(state)
      const points = zone.points.filter((_, i) => i !== ref.index)
      if (points.length < ZONE_LIMITS.minPoints) {
        return withNotice(
          {
            ...next,
            zones: state.zones.filter((_, i) => i !== ref.zone),
            selectedZone: afterZoneRemoved(state.selectedZone, ref.zone),
            selectedPoint: null,
          },
          'info',
          EDITOR_MESSAGES.zoneRemovedTooSmall,
        )
      }
      return {
        ...next,
        zones: replaceAt(state.zones, ref.zone, { ...zone, points }),
        selectedZone: ref.zone,
        selectedPoint: null,
        notice: null,
      }
    }

    case 'selectPoint': {
      const ref = action.ref
      return {
        ...state,
        selectedPoint: ref,
        selectedZone: ref?.kind === 'zone' ? ref.zone : ref === null ? state.selectedZone : null,
        coalesceKey: null,
      }
    }

    case 'selectZone':
      return { ...state, selectedZone: action.zone, selectedPoint: null, coalesceKey: null }

    case 'deleteZone': {
      if (!state.zones[action.zone]) return state
      const next = withHistory(state)
      return {
        ...next,
        zones: state.zones.filter((_, i) => i !== action.zone),
        selectedZone: afterZoneRemoved(state.selectedZone, action.zone),
        selectedPoint: null,
        notice: null,
      }
    }

    case 'discardTrace': {
      if (state.trace.length === 0) return state
      const next = withHistory(state)
      return { ...next, trace: [], selectedPoint: null, notice: null }
    }

    case 'clearZones': {
      if (state.zones.length === 0 && state.trace.length === 0) return state
      const next = withHistory(state)
      return { ...next, zones: [], trace: [], selectedZone: null, selectedPoint: null, notice: null }
    }

    case 'setLinePoint': {
      if (state.line) return withNotice(state, 'info', EDITOR_MESSAGES.lineExists)
      if (!state.lineStart) {
        const next = withHistory(state)
        return { ...next, lineStart: action.point, selectedPoint: null, notice: null }
      }
      const candidate = { from: state.lineStart, to: action.point }
      if (directionLineLength(candidate) < DIRECTION_LINE_MIN_LENGTH) {
        return withNotice(state, 'warning', EDITOR_MESSAGES.lineTooShort)
      }
      const next = withHistory(state)
      return {
        ...next,
        line: { ...candidate, exitSide: action.exitSide },
        lineStart: null,
        selectedPoint: null,
        notice: null,
      }
    }

    case 'cancelLineStart': {
      if (!state.lineStart) return state
      return { ...state, lineStart: null, notice: null }
    }

    case 'deleteLine': {
      if (!state.line && !state.lineStart) return state
      const next = withHistory(state)
      return { ...next, line: null, lineStart: null, selectedPoint: null, notice: null }
    }

    case 'flipLine': {
      if (!state.line) return state
      const next = withHistory(state)
      return { ...next, line: { ...state.line, exitSide: flipExitSide(state.line.exitSide) }, notice: null }
    }

    // Lo recalcula la hoja (cambió el sentido de la cámara): no es un paso que se pueda deshacer.
    // Si cambia el lado de salida, también cambia en cada paso del historial: así un "Deshacer" posterior no
    // revive el lado viejo bajo el sentido nuevo (la flecha saltaría y eso decide entrada y salida).
    case 'replaceLine': {
      const flipped = state.line !== null && action.line !== null && state.line.exitSide !== action.line.exitSide
      const history = flipped
        ? state.history.map((snapshot) =>
            snapshot.line ? { ...snapshot, line: { ...snapshot.line, exitSide: flipExitSide(snapshot.line.exitSide) } } : snapshot,
          )
        : state.history
      return { ...state, line: action.line, lineStart: null, history }
    }

    case 'updateZone': {
      const zone = state.zones[action.zone]
      if (!zone) return state
      const key = action.coalesceKey ?? null
      const next = withHistory(state, key)
      return {
        ...next,
        zones: replaceAt(state.zones, action.zone, { ...zone, ...action.patch }),
        coalesceKey: key,
      }
    }

    case 'undo': {
      const previous = state.history.at(-1)
      if (!previous) return state
      return {
        ...state,
        ...previous,
        history: state.history.slice(0, -1),
        selectedZone: null,
        selectedPoint: null,
        notice: null,
        coalesceKey: null,
      }
    }

    case 'dismissNotice':
      return clearNotice(state)
  }
}

/** Zonas en el formato que se guarda en el Guardián: merodeo con sus segundos, los demás sin ellos. */
export function toGuardianZoneList(zones: ReadonlyArray<EditorZone>): GuardianZone[] {
  return zones.map((zone): GuardianZone => {
    switch (zone.type) {
      case 'loitering':
        return { points: zone.points, type: 'loitering', loiterSeconds: clampLoiterSeconds(zone.loiterSeconds) }
      case 'gate-safety':
        return { points: zone.points, type: 'gate-safety' }
      case 'intrusion':
        return { points: zone.points, type: 'intrusion' }
    }
  })
}

/** Solo los polígonos (zona de lectura de patentes). */
export function toPolygons(zones: ReadonlyArray<EditorZone>): ZonePoint[][] {
  return zones.map((zone) => zone.points)
}

/** Hay un trazado sin cerrar o un primer punto de línea esperando el segundo. */
export function hasPendingDrawing(state: Pick<EditorState, 'trace' | 'lineStart'>): boolean {
  return state.trace.length > 0 || state.lineStart !== null
}

/** El punto elegido, resuelto a sus coordenadas actuales. */
export function getPoint(state: EditorState, ref: PointRef): ZonePoint | null {
  if (ref.kind === 'zone') return state.zones[ref.zone]?.points[ref.index] ?? null
  if (ref.kind === 'trace') return state.trace[ref.index] ?? null
  if (!state.line) return null
  return ref.index === 0 ? state.line.from : state.line.to
}
