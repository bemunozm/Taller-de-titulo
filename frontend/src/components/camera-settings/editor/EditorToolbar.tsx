import {
  ArrowUturnLeftIcon,
  ArrowsRightLeftIcon,
  CheckIcon,
  MinusCircleIcon,
  TrashIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline'
import { useState } from 'react'
import { ZONE_LIMITS } from '@/types/index'
import { EDITOR_BUTTON, EDITOR_DANGER_BUTTON, EDITOR_TEXT_BUTTON } from './editorButtons'
import type { ImageEditorController } from './useImageEditor'

export type EditorLineKind = 'direction' | 'passage'

interface EditorToolbarProps {
  editor: ImageEditorController
  lineKind: EditorLineKind | null
  /** Se puede agregar y mover (hay video y no es solo lectura). */
  canPlace: boolean
  readOnly: boolean
}

/** Qué borra "Borrar zona": el trazado en curso o la zona elegida. */
function zoneDeleteTarget(editor: ImageEditorController): 'trace' | 'zone' | null {
  const { selectedPoint, selectedZone, trace } = editor.state
  if (selectedPoint?.kind === 'trace') return 'trace'
  if (selectedZone !== null) return 'zone'
  return trace.length > 0 ? 'trace' : null
}

/** Todo lo que se puede hacer con el ratón o el dedo, a la vista y con nombre. */
export function EditorToolbar({ editor, lineKind, canPlace, readOnly }: EditorToolbarProps) {
  const { state, actions } = editor
  const [confirmingClear, setConfirmingClear] = useState(false)
  const inLineTool = lineKind !== null && state.tool === 'line'
  const target = zoneDeleteTarget(editor)
  const zoneCount = state.zones.length
  const canClearAll = !readOnly && (zoneCount > 0 || state.trace.length > 0)

  const buttons = inLineTool ? (
    <>
      <button type="button" className={EDITOR_BUTTON} disabled={readOnly || state.history.length === 0} onClick={actions.undo}>
        <ArrowUturnLeftIcon aria-hidden="true" className="size-4" />
        Deshacer
      </button>
      <button type="button" className={EDITOR_BUTTON} disabled={!canPlace || !state.line} onClick={actions.flipLine}>
        <ArrowsRightLeftIcon aria-hidden="true" className="size-4" />
        {lineKind === 'passage' ? 'Invertir lado de afuera' : 'Invertir sentido'}
      </button>
      <button
        type="button"
        className={EDITOR_BUTTON}
        disabled={readOnly || (!state.line && !state.lineStart)}
        onClick={actions.deleteLine}
      >
        <XMarkIcon aria-hidden="true" className="size-4" />
        Borrar línea
      </button>
    </>
  ) : (
    <>
      <button type="button" className={EDITOR_BUTTON} disabled={readOnly || state.history.length === 0} onClick={actions.undo}>
        <ArrowUturnLeftIcon aria-hidden="true" className="size-4" />
        Deshacer
      </button>
      <button
        type="button"
        className={EDITOR_BUTTON}
        disabled={readOnly || state.selectedPoint === null}
        onClick={() => state.selectedPoint && actions.removePoint(state.selectedPoint)}
      >
        <MinusCircleIcon aria-hidden="true" className="size-4" />
        Quitar punto
      </button>
      {state.trace.length > 0 ? (
        <button
          type="button"
          className={EDITOR_BUTTON}
          disabled={readOnly || state.trace.length < ZONE_LIMITS.minPoints}
          onClick={() => actions.closeZone()}
        >
          <CheckIcon aria-hidden="true" className="size-4" />
          Cerrar zona
        </button>
      ) : null}
      <button
        type="button"
        className={EDITOR_BUTTON}
        disabled={readOnly || target === null}
        onClick={() => {
          if (target === 'trace') actions.discardTrace()
          else if (target === 'zone' && state.selectedZone !== null) actions.deleteZone(state.selectedZone)
        }}
      >
        <TrashIcon aria-hidden="true" className="size-4" />
        Borrar zona
      </button>
    </>
  )

  return (
    <div className="flex flex-col gap-2">
      <div role="toolbar" aria-label="Acciones del dibujo" className="flex flex-wrap items-center gap-2 max-sm:*:flex-1">
        {buttons}
        {!inLineTool && canClearAll ? (
          <button type="button" className={EDITOR_TEXT_BUTTON} onClick={() => setConfirmingClear(true)}>
            Borrar todas
          </button>
        ) : null}
      </div>

      {confirmingClear && !inLineTool ? (
        <div role="group" aria-label="Confirmar borrar todas" className="flex flex-col gap-3 rounded-2xl border border-border bg-surface p-4">
          <div className="flex flex-col gap-1">
            <p className="text-sm font-semibold text-fg">¿Borrar todas las zonas?</p>
            <p className="text-[13px] text-fg-muted">
              {zoneCount === 1
                ? 'Se quita la zona de esta cámara.'
                : zoneCount > 1
                  ? `Se quitan las ${zoneCount} zonas de esta cámara.`
                  : 'Se descarta el trazado que estás dibujando.'}{' '}
              Puedes deshacerlo antes de guardar.
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" className={EDITOR_BUTTON} onClick={() => setConfirmingClear(false)}>
              Cancelar
            </button>
            <button
              type="button"
              className={EDITOR_DANGER_BUTTON}
              onClick={() => {
                actions.clearZones()
                setConfirmingClear(false)
              }}
            >
              Borrar todas
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

