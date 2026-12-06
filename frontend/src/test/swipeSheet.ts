import { fireEvent } from '@testing-library/react'

const SHEET_TEST_HEIGHT = 400

/** La hoja inferior (`BottomSheet`) dentro de un diálogo, con un alto simulado: jsdom no calcula layout. */
export function getSheetPanel(dialog: HTMLElement): HTMLElement {
  const panel = dialog.querySelector<HTMLElement>('[data-layout]')
  if (!panel) throw new Error('El diálogo no es una BottomSheet')
  panel.getBoundingClientRect = () => ({
    height: SHEET_TEST_HEIGHT,
    width: 320,
    top: 0,
    left: 0,
    right: 320,
    bottom: SHEET_TEST_HEIGHT,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  })
  return panel
}

/** Desliza la hoja hacia abajo con el dedo desde su agarradera y suelta. Devuelve la hoja. */
export function swipeSheetDown(dialog: HTMLElement, distance = 220): HTMLElement {
  const panel = getSheetPanel(dialog)
  const handle = panel.querySelector<HTMLElement>('[aria-hidden="true"].touch-none')
  if (!handle) throw new Error('La hoja no tiene agarradera (¿es la versión de escritorio?)')
  const init = { pointerId: 1, pointerType: 'touch', clientX: 100 }
  fireEvent.pointerDown(handle, { ...init, button: 0, clientY: 100 })
  fireEvent.pointerMove(handle, { ...init, clientY: 110 })
  fireEvent.pointerMove(handle, { ...init, clientY: 110 + distance })
  fireEvent.pointerUp(handle, { ...init, clientY: 110 + distance })
  return panel
}
