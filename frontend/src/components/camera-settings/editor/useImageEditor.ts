import { useMemo, useReducer } from 'react'
import type { DirectionLine, GuardianZoneType, LprExitSide, ZonePoint } from '@/types/index'
import {
  createEditorState,
  editorReducer,
  type EditorInit,
  type EditorState,
  type EditorTool,
  type EditorZone,
  type PointRef,
} from './editorState'

export interface ImageEditorActions {
  setTool: (tool: EditorTool) => void
  addTracePoint: (point: ZonePoint) => void
  closeZone: (zoneType?: GuardianZoneType) => void
  insertPoint: (zone: number, index: number, point: ZonePoint) => void
  movePoint: (ref: PointRef, point: ZonePoint, coalesceKey?: string) => void
  removePoint: (ref: PointRef) => void
  selectPoint: (ref: PointRef | null) => void
  selectZone: (zone: number | null) => void
  deleteZone: (zone: number) => void
  discardTrace: () => void
  clearZones: () => void
  setLinePoint: (point: ZonePoint, exitSide: LprExitSide) => void
  cancelLineStart: () => void
  deleteLine: () => void
  flipLine: () => void
  /** Cambia la línea sin pasar por el historial (la recalcula la hoja, no la persona). */
  replaceLine: (line: DirectionLine | null) => void
  updateZone: (
    zone: number,
    patch: Partial<Pick<EditorZone, 'type' | 'loiterSeconds'>>,
    coalesceKey?: string,
  ) => void
  undo: () => void
}

export interface ImageEditorController {
  state: EditorState
  actions: ImageEditorActions
}

/**
 * Estado del editor sobre la imagen: zonas, trazado en curso, línea, selección e historial. Vive en la
 * hoja (no dentro del lienzo) para que la hoja sepa qué cambió y pueda elegir la herramienta desde sus
 * propias tarjetas. El arrastre NO pasa por aquí hasta soltar: el lienzo lo sigue con estado propio.
 */
export function useImageEditor(init: EditorInit = {}): ImageEditorController {
  const [state, dispatch] = useReducer(editorReducer, init, createEditorState)

  const actions = useMemo<ImageEditorActions>(
    () => ({
      setTool: (tool) => dispatch({ type: 'setTool', tool }),
      addTracePoint: (point) => dispatch({ type: 'addTracePoint', point }),
      closeZone: (zoneType) => dispatch({ type: 'closeZone', zoneType }),
      insertPoint: (zone, index, point) => dispatch({ type: 'insertPoint', zone, index, point }),
      movePoint: (ref, point, coalesceKey) => dispatch({ type: 'movePoint', ref, point, coalesceKey }),
      removePoint: (ref) => dispatch({ type: 'removePoint', ref }),
      selectPoint: (ref) => dispatch({ type: 'selectPoint', ref }),
      selectZone: (zone) => dispatch({ type: 'selectZone', zone }),
      deleteZone: (zone) => dispatch({ type: 'deleteZone', zone }),
      discardTrace: () => dispatch({ type: 'discardTrace' }),
      clearZones: () => dispatch({ type: 'clearZones' }),
      setLinePoint: (point, exitSide) => dispatch({ type: 'setLinePoint', point, exitSide }),
      cancelLineStart: () => dispatch({ type: 'cancelLineStart' }),
      deleteLine: () => dispatch({ type: 'deleteLine' }),
      flipLine: () => dispatch({ type: 'flipLine' }),
      replaceLine: (line) => dispatch({ type: 'replaceLine', line }),
      updateZone: (zone, patch, coalesceKey) => dispatch({ type: 'updateZone', zone, patch, coalesceKey }),
      undo: () => dispatch({ type: 'undo' }),
    }),
    [],
  )

  return useMemo(() => ({ state, actions }), [state, actions])
}
