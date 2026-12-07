import { describe, expect, it } from 'vitest'
import { DIRECTION_LINE_MIN_LENGTH, LOITER_SECONDS, ZONE_LIMITS, type DirectionLine, type ZonePoint } from '@/types/index'
import {
  EDITOR_MESSAGES,
  createEditorState,
  editorReducer,
  hasPendingDrawing,
  toGuardianZoneList,
  toPolygons,
  type EditorAction,
  type EditorState,
} from './editorState'

const TRIANGLE: ZonePoint[] = [
  { x: 0.1, y: 0.1 },
  { x: 0.9, y: 0.1 },
  { x: 0.9, y: 0.9 },
]
const LINE: DirectionLine = { from: { x: 0.2, y: 0.5 }, to: { x: 0.8, y: 0.5 }, exitSide: 'left' }

function run(state: EditorState, ...actions: EditorAction[]): EditorState {
  return actions.reduce(editorReducer, state)
}

function trace(state: EditorState, points: ZonePoint[]): EditorState {
  return run(state, ...points.map((point): EditorAction => ({ type: 'addTracePoint', point })))
}

describe('editorState: trazado y cierre de zonas', () => {
  it('agrega puntos al trazado y elige el último', () => {
    const state = trace(createEditorState(), TRIANGLE.slice(0, 2))

    expect(state.trace).toHaveLength(2)
    expect(state.selectedPoint).toEqual({ kind: 'trace', index: 1 })
    expect(hasPendingDrawing(state)).toBe(true)
  })

  it('no cierra con menos de 3 puntos y lo dice', () => {
    const state = run(trace(createEditorState(), TRIANGLE.slice(0, 2)), { type: 'closeZone' })

    expect(state.zones).toHaveLength(0)
    expect(state.notice?.text).toBe(EDITOR_MESSAGES.needThreePoints)
  })

  it('cierra con 3 o más puntos: la zona nace como intrusión, queda elegida y el trazado se vacía', () => {
    const state = run(trace(createEditorState(), TRIANGLE), { type: 'closeZone' })

    expect(state.zones).toHaveLength(1)
    expect(state.zones[0]).toMatchObject({ type: 'intrusion', loiterSeconds: LOITER_SECONDS.default })
    expect(state.trace).toEqual([])
    expect(state.selectedZone).toBe(0)
  })

  it('con 100 puntos avisa y no agrega más', () => {
    let state = createEditorState()
    for (let i = 0; i < ZONE_LIMITS.maxPoints; i++) state = run(state, { type: 'addTracePoint', point: { x: i / 200, y: 0.5 } })
    state = run(state, { type: 'addTracePoint', point: { x: 0.9, y: 0.9 } })

    expect(state.trace).toHaveLength(ZONE_LIMITS.maxPoints)
    expect(state.notice?.text).toBe(EDITOR_MESSAGES.maxPoints)
  })

  it('con 20 zonas avisa y no cierra otra', () => {
    const zones = Array.from({ length: ZONE_LIMITS.maxZones }, () => ({ points: TRIANGLE }))
    const state = run(trace(createEditorState({ zones }), TRIANGLE), { type: 'closeZone' })

    expect(state.zones).toHaveLength(ZONE_LIMITS.maxZones)
    expect(state.trace).toHaveLength(3)
    expect(state.notice?.text).toBe(EDITOR_MESSAGES.maxZones)
  })

  it('inserta un punto en un borde y lo elige', () => {
    const state = run(createEditorState({ zones: [{ points: TRIANGLE }] }), {
      type: 'insertPoint',
      zone: 0,
      index: 1,
      point: { x: 0.5, y: 0.1 },
    })

    expect(state.zones[0]?.points).toHaveLength(4)
    expect(state.zones[0]?.points[1]).toEqual({ x: 0.5, y: 0.1 })
    expect(state.selectedPoint).toEqual({ kind: 'zone', zone: 0, index: 1 })
  })
})

describe('editorState: mover y quitar puntos', () => {
  it('mover recorta a 0..1', () => {
    const state = run(createEditorState({ zones: [{ points: TRIANGLE }] }), {
      type: 'movePoint',
      ref: { kind: 'zone', zone: 0, index: 0 },
      point: { x: -3, y: 9 },
    })

    expect(state.zones[0]?.points[0]).toEqual({ x: 0, y: 1 })
  })

  it('mover a la misma posición no ensucia el historial', () => {
    const state = run(createEditorState({ zones: [{ points: TRIANGLE }] }), {
      type: 'movePoint',
      ref: { kind: 'zone', zone: 0, index: 0 },
      point: { x: 0.1, y: 0.1 },
    })

    expect(state.history).toHaveLength(0)
  })

  it('las flechas seguidas se funden en un solo paso de historial', () => {
    const ref = { kind: 'zone', zone: 0, index: 0 } as const
    const state = run(
      createEditorState({ zones: [{ points: TRIANGLE }] }),
      { type: 'movePoint', ref, point: { x: 0.11, y: 0.1 }, coalesceKey: 'k' },
      { type: 'movePoint', ref, point: { x: 0.12, y: 0.1 }, coalesceKey: 'k' },
      { type: 'movePoint', ref, point: { x: 0.13, y: 0.1 }, coalesceKey: 'k' },
    )

    expect(state.history).toHaveLength(1)
    expect(run(state, { type: 'undo' }).zones[0]?.points[0]).toEqual({ x: 0.1, y: 0.1 })
  })

  it('quitar un punto de una zona de 4 la deja de 3', () => {
    const state = run(createEditorState({ zones: [{ points: [...TRIANGLE, { x: 0.1, y: 0.9 }] }] }), {
      type: 'removePoint',
      ref: { kind: 'zone', zone: 0, index: 3 },
    })

    expect(state.zones[0]?.points).toHaveLength(3)
  })

  it('quitar un punto de una zona de 3 la elimina y lo dice', () => {
    const state = run(createEditorState({ zones: [{ points: TRIANGLE }] }), {
      type: 'removePoint',
      ref: { kind: 'zone', zone: 0, index: 0 },
    })

    expect(state.zones).toEqual([])
    expect(state.notice?.text).toBe(EDITOR_MESSAGES.zoneRemovedTooSmall)
  })

  it('quitar un extremo de la línea la borra', () => {
    const state = run(createEditorState({ line: LINE }), { type: 'removePoint', ref: { kind: 'line', index: 0 } })

    expect(state.line).toBeNull()
  })

  it('quitar un punto del trazado en curso', () => {
    const state = run(trace(createEditorState(), TRIANGLE), { type: 'removePoint', ref: { kind: 'trace', index: 1 } })

    expect(state.trace).toEqual([TRIANGLE[0], TRIANGLE[2]])
  })

  it('al borrar una zona, la elegida se ajusta', () => {
    const zones = [{ points: TRIANGLE }, { points: TRIANGLE }, { points: TRIANGLE }]
    const state = run(createEditorState({ zones }), { type: 'selectZone', zone: 2 }, { type: 'deleteZone', zone: 0 })

    expect(state.zones).toHaveLength(2)
    expect(state.selectedZone).toBe(1)
  })
})

describe('editorState: línea', () => {
  it('dos puntos definen la línea con el lado de salida recibido', () => {
    const state = run(
      createEditorState({ tool: 'line' }),
      { type: 'setLinePoint', point: { x: 0.2, y: 0.5 }, exitSide: 'right' },
      { type: 'setLinePoint', point: { x: 0.8, y: 0.5 }, exitSide: 'right' },
    )

    expect(state.line).toEqual({ from: { x: 0.2, y: 0.5 }, to: { x: 0.8, y: 0.5 }, exitSide: 'right' })
    expect(state.lineStart).toBeNull()
  })

  it('un segundo punto demasiado cerca no define la línea', () => {
    const state = run(
      createEditorState({ tool: 'line' }),
      { type: 'setLinePoint', point: { x: 0.5, y: 0.5 }, exitSide: 'left' },
      { type: 'setLinePoint', point: { x: 0.5 + DIRECTION_LINE_MIN_LENGTH / 2, y: 0.5 }, exitSide: 'left' },
    )

    expect(state.line).toBeNull()
    expect(state.lineStart).toEqual({ x: 0.5, y: 0.5 })
    expect(state.notice?.text).toBe(EDITOR_MESSAGES.lineTooShort)
  })

  it('con una línea ya hecha avisa en vez de dibujar otra', () => {
    const state = run(createEditorState({ line: LINE, tool: 'line' }), {
      type: 'setLinePoint',
      point: { x: 0.1, y: 0.1 },
      exitSide: 'left',
    })

    expect(state.line).toEqual(LINE)
    expect(state.notice?.text).toBe(EDITOR_MESSAGES.lineExists)
  })

  it('arrastrar un extremo hasta dejar la línea muy corta se rechaza', () => {
    const state = run(createEditorState({ line: LINE }), {
      type: 'movePoint',
      ref: { kind: 'line', index: 1 },
      point: { x: 0.21, y: 0.5 },
    })

    expect(state.line).toEqual(LINE)
    expect(state.notice?.text).toBe(EDITOR_MESSAGES.lineTooShort)
  })

  it('invertir cambia el lado y se puede deshacer; borrar quita la línea', () => {
    const flipped = run(createEditorState({ line: LINE }), { type: 'flipLine' })
    expect(flipped.line?.exitSide).toBe('right')
    expect(run(flipped, { type: 'undo' }).line?.exitSide).toBe('left')
    expect(run(flipped, { type: 'deleteLine' }).line).toBeNull()
  })

  it('replaceLine no entra al historial', () => {
    const state = run(createEditorState({ line: LINE }), { type: 'replaceLine', line: { ...LINE, exitSide: 'right' } })

    expect(state.line?.exitSide).toBe('right')
    expect(state.history).toHaveLength(0)
  })

  it('cancelar el primer punto lo quita', () => {
    const state = run(
      createEditorState({ tool: 'line' }),
      { type: 'setLinePoint', point: { x: 0.2, y: 0.5 }, exitSide: 'left' },
      { type: 'cancelLineStart' },
    )

    expect(state.lineStart).toBeNull()
  })

  it('cambiar de herramienta descarta el primer punto de la línea', () => {
    const state = run(
      createEditorState({ tool: 'line' }),
      { type: 'setLinePoint', point: { x: 0.2, y: 0.5 }, exitSide: 'left' },
      { type: 'setTool', tool: 'zones' },
    )

    expect(state.lineStart).toBeNull()
  })
})

describe('editorState: deshacer cubre zonas, trazado y línea', () => {
  it('revierte en orden inverso', () => {
    let state = createEditorState({ tool: 'line' })
    state = run(
      state,
      { type: 'setLinePoint', point: { x: 0.2, y: 0.5 }, exitSide: 'left' },
      { type: 'setLinePoint', point: { x: 0.8, y: 0.5 }, exitSide: 'left' },
      { type: 'setTool', tool: 'zones' },
    )
    state = trace(state, TRIANGLE)
    state = run(state, { type: 'closeZone' })
    expect(state.zones).toHaveLength(1)

    state = run(state, { type: 'undo' })
    expect(state.zones).toHaveLength(0)
    expect(state.trace).toHaveLength(3)

    state = run(state, { type: 'undo' }, { type: 'undo' }, { type: 'undo' })
    expect(state.trace).toHaveLength(0)
    expect(state.line).not.toBeNull()

    state = run(state, { type: 'undo' })
    expect(state.line).toBeNull()
    expect(state.lineStart).not.toBeNull()

    state = run(state, { type: 'undo' })
    expect(state.lineStart).toBeNull()
    expect(state.history).toHaveLength(0)
    expect(run(state, { type: 'undo' })).toBe(state)
  })

  it('borrar todas se deshace', () => {
    const state = run(createEditorState({ zones: [{ points: TRIANGLE }, { points: TRIANGLE }] }), { type: 'clearZones' })

    expect(state.zones).toEqual([])
    expect(run(state, { type: 'undo' }).zones).toHaveLength(2)
  })

  it('el historial tiene tope', () => {
    let state = createEditorState()
    for (let i = 0; i < 80; i++) state = run(state, { type: 'addTracePoint', point: { x: i / 100, y: 0.5 } }, { type: 'discardTrace' })

    expect(state.history.length).toBeLessThanOrEqual(50)
  })
})

describe('editorState: conversiones', () => {
  it('toGuardianZoneList solo manda segundos en merodeo y los acota', () => {
    const state = createEditorState({
      zones: [
        { points: TRIANGLE, type: 'intrusion' },
        { points: TRIANGLE, type: 'loitering', loiterSeconds: 9999 },
        { points: TRIANGLE, type: 'gate-safety', loiterSeconds: 30 },
      ],
    })

    expect(toGuardianZoneList(state.zones)).toEqual([
      { points: TRIANGLE, type: 'intrusion' },
      { points: TRIANGLE, type: 'loitering', loiterSeconds: LOITER_SECONDS.max },
      { points: TRIANGLE, type: 'gate-safety' },
    ])
    expect(toPolygons(state.zones)).toEqual([TRIANGLE, TRIANGLE, TRIANGLE])
  })
})

describe('editorState: replaceLine y el historial', () => {
  it('al cambiar el lado de salida, un Deshacer posterior no revive el lado viejo', () => {
    // La persona invierte la línea (queda 'right'; el paso anterior guarda 'left').
    const flipped = run(createEditorState({ line: LINE }), { type: 'flipLine' })
    // Cambia el sentido de la cámara: la hoja recalcula exitSide ('right' pasa a 'left').
    const replaced = run(flipped, { type: 'replaceLine', line: { ...LINE, exitSide: 'left' } })
    expect(replaced.line?.exitSide).toBe('left')

    const undone = run(replaced, { type: 'undo' })

    // El estado anterior sigue siendo "el opuesto" del actual bajo el sentido nuevo.
    expect(undone.line?.exitSide).toBe('right')
    expect(undone.line?.from).toEqual(LINE.from)
  })

  it('sin cambio de lado el historial queda igual', () => {
    const flipped = run(createEditorState({ line: LINE }), { type: 'flipLine' })
    const same = run(flipped, { type: 'replaceLine', line: { ...flipped.line!, exitSide: 'right' } })
    expect(same.history).toBe(flipped.history)
  })

  it('los pasos sin línea no se tocan', () => {
    const withZone = run(createEditorState({ line: LINE }), { type: 'addTracePoint', point: { x: 0.1, y: 0.1 } })
    const replaced = run(withZone, { type: 'replaceLine', line: { ...LINE, exitSide: 'right' } })
    expect(replaced.history[0]?.trace).toEqual([])
    expect(replaced.history[0]?.line?.exitSide).toBe('right')
  })
})
