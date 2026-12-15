import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { playerMock } from '@/test/playerMock'
import { at, dragTo, pressPoint, tapAt, installEditorGeometry } from '@/test/editorGeometry'
import type { DirectionLine, ZonePoint } from '@/types/index'
import { ImageEditor, type ImageEditorProps } from './ImageEditor'
import type { EditorInit, EditorState } from './editorState'
import { useImageEditor, type ImageEditorController } from './useImageEditor'

vi.mock('@/components/CameraPlayer', async () => await import('@/test/cameraPlayerMock'))

installEditorGeometry()

const SQUARE: ZonePoint[] = [
  { x: 0.2, y: 0.2 },
  { x: 0.8, y: 0.2 },
  { x: 0.8, y: 0.8 },
  { x: 0.2, y: 0.8 },
]
const TRIANGLE: ZonePoint[] = [
  { x: 0.2, y: 0.2 },
  { x: 0.8, y: 0.2 },
  { x: 0.8, y: 0.8 },
]
const LINE: DirectionLine = { from: { x: 0.2, y: 0.5 }, to: { x: 0.8, y: 0.5 }, exitSide: 'left' }

let latest: ImageEditorController | null = null

function state(): EditorState {
  if (!latest) throw new Error('El editor no se montó')
  return latest.state
}

interface HarnessProps extends Partial<Omit<ImageEditorProps, 'editor'>> {
  init?: EditorInit
}

function Harness({ init, ...props }: HarnessProps) {
  const editor = useImageEditor(init)
  latest = editor
  return (
    <ImageEditor
      editor={editor}
      cameraId="porton-hd"
      cameraName="Portón HD"
      zoneStyle="plates"
      lineKind="direction"
      zonesTool={{ label: 'Zona de lectura', shortLabel: 'Zona' }}
      lineTool={{ label: 'Línea de sentido', shortLabel: 'Línea' }}
      {...props}
    />
  )
}

async function renderEditor(props: HarnessProps = {}) {
  const view = render(<Harness {...props} />)
  const surface = await screen.findByTestId('editor-surface')
  return { ...view, surface, user: userEvent.setup() }
}

beforeEach(() => {
  playerMock.status = 'live'
  playerMock.retry.mockClear()
  latest = null
})

describe('ImageEditor: calidad del video', () => {
  it('el dibujo de zonas siempre ve la calidad principal', async () => {
    await renderEditor()

    expect(screen.getByTestId('video')).toHaveAttribute('data-quality', 'main')
  })
})

describe('ImageEditor: toques con el dedo', () => {
  it('un toque agrega un punto y con 3 se enciende "Cerrar zona"', async () => {
    const { surface } = await renderEditor()

    tapAt(surface, 0.2, 0.2)
    tapAt(surface, 0.8, 0.2)
    expect(screen.getByRole('button', { name: 'Cerrar zona' })).toBeDisabled()
    tapAt(surface, 0.8, 0.8)

    expect(state().trace).toEqual([
      { x: 0.2, y: 0.2 },
      { x: 0.8, y: 0.2 },
      { x: 0.8, y: 0.8 },
    ])
    expect(screen.getByRole('button', { name: 'Cerrar zona' })).toBeEnabled()
  })

  it('cierra la zona con el botón, sin clic derecho', async () => {
    const { surface, user } = await renderEditor()
    tapAt(surface, 0.2, 0.2)
    tapAt(surface, 0.8, 0.2)
    tapAt(surface, 0.8, 0.8)

    await user.click(screen.getByRole('button', { name: 'Cerrar zona' }))

    expect(state().zones).toHaveLength(1)
    expect(state().trace).toEqual([])
    expect(screen.queryByRole('button', { name: 'Cerrar zona' })).not.toBeInTheDocument()
  })

  it('tocar un punto lo elige y lo marca como elegido', async () => {
    const { surface } = await renderEditor({ init: { zones: [{ points: TRIANGLE }] } })
    const point = screen.getByRole('button', { name: 'Punto 2 de la zona 1' })
    expect(point).toHaveAttribute('aria-pressed', 'false')

    pressPoint(point)

    expect(state().selectedPoint).toEqual({ kind: 'zone', zone: 0, index: 1 })
    expect(screen.getByRole('button', { name: 'Punto 2 de la zona 1' })).toHaveAttribute('aria-pressed', 'true')
    expect(surface).toBeInTheDocument()
  })

  it('arrastrar un punto lo mueve y lo recorta a 0..1', async () => {
    await renderEditor({ init: { zones: [{ points: TRIANGLE }] } })

    dragTo(screen.getByRole('button', { name: 'Punto 1 de la zona 1' }), 0.4, 0.3)
    expect(state().zones[0]?.points[0]).toEqual({ x: 0.4, y: 0.3 })

    dragTo(screen.getByRole('button', { name: 'Punto 3 de la zona 1' }), 3, -2)
    expect(state().zones[0]?.points[2]).toEqual({ x: 1, y: 0 })
  })

  it('un toque sin mover no mueve el punto ni llena el historial', async () => {
    await renderEditor({ init: { zones: [{ points: TRIANGLE }] } })

    pressPoint(screen.getByRole('button', { name: 'Punto 1 de la zona 1' }))

    expect(state().zones[0]?.points[0]).toEqual({ x: 0.2, y: 0.2 })
    expect(state().history).toHaveLength(0)
  })

  it('"Quitar punto" borra el punto elegido', async () => {
    const { user } = await renderEditor({ init: { zones: [{ points: SQUARE }] } })
    expect(screen.getByRole('button', { name: 'Quitar punto' })).toBeDisabled()

    pressPoint(screen.getByRole('button', { name: 'Punto 4 de la zona 1' }))
    await user.click(screen.getByRole('button', { name: 'Quitar punto' }))

    expect(state().zones[0]?.points).toHaveLength(3)
  })

  it('un segundo dedo se ignora mientras otro arrastra', async () => {
    const { surface } = await renderEditor({ init: { zones: [{ points: TRIANGLE }] } })
    const handle = screen.getByRole('button', { name: 'Punto 1 de la zona 1' })

    fireEvent.pointerDown(handle, { pointerId: 1, pointerType: 'touch', button: 0, ...at(0.2, 0.2) })
    tapAt(surface, 0.5, 0.9, { pointerId: 2 })
    fireEvent.pointerMove(handle, { pointerId: 1, pointerType: 'touch', ...at(0.5, 0.5) })
    fireEvent.pointerUp(handle, { pointerId: 1, pointerType: 'touch', ...at(0.5, 0.5) })

    expect(state().trace).toEqual([])
    expect(state().zones[0]?.points[0]).toEqual({ x: 0.5, y: 0.5 })
  })

  it('tocar el borde de una zona agrega un punto ahí', async () => {
    const { surface } = await renderEditor({ init: { zones: [{ points: SQUARE }] } })

    tapAt(surface, 0.5, 0.21)

    expect(state().zones[0]?.points).toHaveLength(5)
    expect(state().zones[0]?.points[1]?.y).toBeCloseTo(0.2)
    expect(state().trace).toEqual([])
    expect(state().selectedPoint).toEqual({ kind: 'zone', zone: 0, index: 1 })
  })

  it('tocar dentro de una zona (lejos del borde) empieza otra', async () => {
    const { surface } = await renderEditor({ init: { zones: [{ points: SQUARE }] } })

    tapAt(surface, 0.5, 0.5)

    expect(state().trace).toHaveLength(1)
    expect(state().zones[0]?.points).toHaveLength(4)
  })

  it('arrastrar sobre el lienzo (como un pase) no agrega puntos', async () => {
    const { surface } = await renderEditor()

    fireEvent.pointerDown(surface, { pointerId: 1, pointerType: 'touch', button: 0, ...at(0.2, 0.2) })
    fireEvent.pointerMove(surface, { pointerId: 1, pointerType: 'touch', ...at(0.6, 0.6) })
    fireEvent.pointerUp(surface, { pointerId: 1, pointerType: 'touch', ...at(0.6, 0.6) })

    expect(state().trace).toEqual([])
  })

  it('el lienzo no deja que el navegador interprete el gesto (touch-action: none)', async () => {
    const { surface } = await renderEditor()

    expect(surface.className).toContain('touch-none')
    expect(surface).toHaveAttribute('data-sheet-no-drag')
  })
})

describe('ImageEditor: ratón y atajos de PC', () => {
  it('el clic derecho cierra la zona; con el dedo, una pulsación larga no', async () => {
    const { surface } = await renderEditor()
    tapAt(surface, 0.2, 0.2, { kind: 'mouse' })
    tapAt(surface, 0.8, 0.2, { kind: 'mouse' })
    tapAt(surface, 0.8, 0.8, { kind: 'mouse' })

    fireEvent.contextMenu(surface)
    expect(state().zones).toHaveLength(1)

    tapAt(surface, 0.2, 0.9, { kind: 'touch' })
    tapAt(surface, 0.4, 0.9, { kind: 'touch' })
    tapAt(surface, 0.4, 0.5, { kind: 'touch' })
    fireEvent.contextMenu(surface)
    expect(state().zones).toHaveLength(1)
    expect(state().trace).toHaveLength(3)
  })

  it('el doble clic cierra la zona sin dejar un punto repetido', async () => {
    const { surface } = await renderEditor()
    tapAt(surface, 0.2, 0.2, { kind: 'mouse' })
    tapAt(surface, 0.8, 0.2, { kind: 'mouse' })
    tapAt(surface, 0.8, 0.8, { kind: 'mouse' })
    tapAt(surface, 0.2, 0.8, { kind: 'mouse' })
    tapAt(surface, 0.2, 0.8, { kind: 'mouse' })
    fireEvent.doubleClick(surface)

    expect(state().zones).toHaveLength(1)
    expect(state().zones[0]?.points).toHaveLength(4)
  })

  it('Enter en el lienzo cierra la zona', async () => {
    const { surface } = await renderEditor()
    tapAt(surface, 0.2, 0.2)
    tapAt(surface, 0.8, 0.2)
    tapAt(surface, 0.8, 0.8)

    surface.focus()
    fireEvent.keyDown(surface, { key: 'Enter' })

    expect(state().zones).toHaveLength(1)
  })

  it('Alt + clic en un punto lo quita', async () => {
    await renderEditor({ init: { zones: [{ points: SQUARE }] } })

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Punto 2 de la zona 1' }), {
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      altKey: true,
      ...at(0.8, 0.2),
    })

    expect(state().zones[0]?.points).toHaveLength(3)
  })

  it('Ctrl+Z deshace el último paso, también el trazado en curso', async () => {
    const { surface } = await renderEditor()
    tapAt(surface, 0.2, 0.2)
    tapAt(surface, 0.8, 0.2)

    fireEvent.keyDown(surface, { key: 'z', ctrlKey: true })
    expect(state().trace).toHaveLength(1)

    fireEvent.keyDown(surface, { key: 'Z', metaKey: true })
    expect(state().trace).toHaveLength(0)
  })

  it('"Deshacer" revierte también la línea', async () => {
    const { surface, user } = await renderEditor({ init: { tool: 'line' } })
    tapAt(surface, 0.2, 0.5)
    tapAt(surface, 0.8, 0.5)
    expect(state().line).not.toBeNull()

    await user.click(screen.getByRole('button', { name: 'Deshacer' }))
    await user.click(screen.getByRole('button', { name: 'Deshacer' }))

    expect(state().line).toBeNull()
    expect(state().lineStart).toBeNull()
    expect(screen.getByRole('button', { name: 'Deshacer' })).toBeDisabled()
  })
})

describe('ImageEditor: teclado y accesibilidad', () => {
  it('cada punto es un botón enfocable con nombre', async () => {
    await renderEditor({ init: { zones: [{ points: TRIANGLE }, { points: TRIANGLE }] } })

    expect(screen.getByRole('button', { name: 'Punto 3 de la zona 2' })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^Punto \d de la zona \d$/ })).toHaveLength(6)
  })

  it('las flechas mueven el punto elegido y Shift da pasos finos', async () => {
    await renderEditor({ init: { zones: [{ points: TRIANGLE }] } })
    const point = screen.getByRole('button', { name: 'Punto 1 de la zona 1' })

    point.focus()
    fireEvent.keyDown(point, { key: 'ArrowRight' })
    expect(state().zones[0]?.points[0]?.x).toBeCloseTo(0.21)

    fireEvent.keyDown(screen.getByRole('button', { name: 'Punto 1 de la zona 1' }), { key: 'ArrowDown', shiftKey: true })
    expect(state().zones[0]?.points[0]?.y).toBeCloseTo(0.202)
  })

  it('las flechas pegadas al borde no salen de 0..1', async () => {
    await renderEditor({ init: { zones: [{ points: [{ x: 0, y: 0 }, { x: 0.8, y: 0.2 }, { x: 0.8, y: 0.8 }] }] } })

    fireEvent.keyDown(screen.getByRole('button', { name: 'Punto 1 de la zona 1' }), { key: 'ArrowLeft' })

    expect(state().zones[0]?.points[0]).toEqual({ x: 0, y: 0 })
  })

  it('varias flechas seguidas se deshacen de una vez', async () => {
    await renderEditor({ init: { zones: [{ points: TRIANGLE }] } })
    const point = () => screen.getByRole('button', { name: 'Punto 1 de la zona 1' })

    fireEvent.keyDown(point(), { key: 'ArrowRight' })
    fireEvent.keyDown(point(), { key: 'ArrowRight' })
    fireEvent.keyDown(point(), { key: 'ArrowRight' })
    expect(state().history).toHaveLength(1)

    fireEvent.keyDown(point(), { key: 'z', ctrlKey: true })
    expect(state().zones[0]?.points[0]).toEqual({ x: 0.2, y: 0.2 })
  })

  it('Supr quita el punto con foco', async () => {
    await renderEditor({ init: { zones: [{ points: SQUARE }] } })

    fireEvent.keyDown(screen.getByRole('button', { name: 'Punto 1 de la zona 1' }), { key: 'Delete' })

    expect(state().zones[0]?.points).toHaveLength(3)
  })

  it('el lienzo anuncia el punto elegido y los avisos en una región con aria-live', async () => {
    const { surface } = await renderEditor({ init: { zones: [{ points: TRIANGLE }] } })
    const live = screen.getByTestId('editor-message')
    expect(live).toHaveAttribute('aria-live', 'polite')

    pressPoint(screen.getByRole('button', { name: 'Punto 2 de la zona 1' }))
    expect(live).toHaveTextContent('Punto 2 de la zona 1 elegido.')

    tapAt(surface, 0.1, 0.9, { kind: 'mouse' })
    fireEvent.contextMenu(surface)
    expect(live).toHaveTextContent('Se necesitan al menos 3 puntos para cerrar una zona.')
  })

  it('los botones y las herramientas tienen nombre y estado', async () => {
    await renderEditor()
    const tools = screen.getByRole('group', { name: 'Herramienta del dibujo' })

    expect(within(tools).getByRole('button', { name: 'Zona de lectura' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(tools).getByRole('button', { name: 'Línea de sentido' })).toHaveAttribute('aria-pressed', 'false')
    for (const name of ['Deshacer', 'Quitar punto', 'Borrar zona']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument()
    }
  })
})

describe('ImageEditor: límites y avisos', () => {
  it('cerrar con menos de 3 puntos avisa junto al lienzo', async () => {
    const { surface } = await renderEditor()
    tapAt(surface, 0.2, 0.2, { kind: 'mouse' })
    tapAt(surface, 0.8, 0.2, { kind: 'mouse' })

    fireEvent.contextMenu(surface)

    expect(screen.getByTestId('editor-message')).toHaveTextContent('Se necesitan al menos 3 puntos para cerrar una zona.')
  })

  it('con 20 zonas avisa al intentar cerrar otra', async () => {
    const zones = Array.from({ length: 20 }, () => ({ points: TRIANGLE }))
    const { surface } = await renderEditor({ init: { zones } })
    tapAt(surface, 0.1, 0.9)
    tapAt(surface, 0.3, 0.95)
    tapAt(surface, 0.5, 0.9)

    fireEvent.keyDown(surface, { key: 'Enter' })

    expect(screen.getByTestId('editor-message')).toHaveTextContent('Ya hay 20 zonas, el máximo. Borra una para dibujar otra.')
  })

  it('con 100 puntos en el trazado avisa y no agrega', async () => {
    const trace = Array.from({ length: 100 }, (_, i) => ({ x: (i % 10) / 12 + 0.05, y: Math.floor(i / 10) / 12 + 0.05 }))
    const { surface } = await renderEditor()
    for (const point of trace) tapAt(surface, point.x, point.y)
    expect(state().trace).toHaveLength(100)

    tapAt(surface, 0.95, 0.95)

    expect(state().trace).toHaveLength(100)
    expect(screen.getByTestId('editor-message')).toHaveTextContent('Esta zona llegó a 100 puntos, el máximo.')
  })

  it('quitar un punto de una zona de 3 la elimina y lo dice', async () => {
    await renderEditor({ init: { zones: [{ points: TRIANGLE }] } })

    fireEvent.keyDown(screen.getByRole('button', { name: 'Punto 1 de la zona 1' }), { key: 'Delete' })

    expect(state().zones).toHaveLength(0)
    expect(screen.getByTestId('editor-message')).toHaveTextContent('La zona quedó con menos de 3 puntos y se eliminó.')
  })

  it('"Borrar todas" pide confirmación y se puede cancelar', async () => {
    const { user } = await renderEditor({ init: { zones: [{ points: TRIANGLE }, { points: SQUARE }, { points: SQUARE }] } })

    await user.click(screen.getByRole('button', { name: 'Borrar todas' }))
    const confirm = screen.getByRole('group', { name: 'Confirmar borrar todas' })
    expect(confirm).toHaveTextContent('¿Borrar todas las zonas?')
    expect(confirm).toHaveTextContent('Se quitan las 3 zonas de esta cámara. Puedes deshacerlo antes de guardar.')
    expect(state().zones).toHaveLength(3)

    await user.click(within(confirm).getByRole('button', { name: 'Cancelar' }))
    expect(state().zones).toHaveLength(3)

    await user.click(screen.getByRole('button', { name: 'Borrar todas' }))
    await user.click(within(screen.getByRole('group', { name: 'Confirmar borrar todas' })).getByRole('button', { name: 'Borrar todas' }))
    expect(state().zones).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: 'Deshacer' }))
    expect(state().zones).toHaveLength(3)
  })

  it('"Borrar zona" quita la zona elegida o descarta el trazado en curso', async () => {
    const { surface, user } = await renderEditor({ init: { zones: [{ points: TRIANGLE }, { points: SQUARE }] } })

    pressPoint(screen.getByRole('button', { name: 'Punto 1 de la zona 2' }))
    await user.click(screen.getByRole('button', { name: 'Borrar zona' }))
    expect(state().zones).toHaveLength(1)

    tapAt(surface, 0.1, 0.9)
    tapAt(surface, 0.3, 0.95)
    await user.click(screen.getByRole('button', { name: 'Borrar zona' }))
    expect(state().trace).toEqual([])
    expect(state().zones).toHaveLength(1)
  })
})

describe('ImageEditor: línea', () => {
  it('dos toques dibujan la línea con su flecha y su rótulo', async () => {
    const { surface } = await renderEditor({ init: { tool: 'line' }, lineMeaning: 'entering' })

    tapAt(surface, 0.2, 0.5)
    expect(screen.getByRole('button', { name: 'Borrar línea' })).toBeEnabled()
    tapAt(surface, 0.8, 0.5)

    expect(state().line).toMatchObject({ from: { x: 0.2, y: 0.5 }, to: { x: 0.8, y: 0.5 }, exitSide: 'right' })
    expect(screen.getByTestId('line-shape')).toHaveAttribute('data-arrow-side', 'left')
    expect(screen.getByTestId('line-arrow-label')).toHaveTextContent('Entra')
  })

  it('con "Saliendo" el rótulo dice "Sale" y el lado de salida es el de la flecha', async () => {
    const { surface } = await renderEditor({ init: { tool: 'line' }, lineMeaning: 'exiting' })

    tapAt(surface, 0.2, 0.5)
    tapAt(surface, 0.8, 0.5)

    expect(state().line?.exitSide).toBe('left')
    expect(screen.getByTestId('line-arrow-label')).toHaveTextContent('Sale')
  })

  it('un segundo punto demasiado cerca avisa y conserva el primero', async () => {
    const { surface } = await renderEditor({ init: { tool: 'line' } })

    tapAt(surface, 0.5, 0.5)
    tapAt(surface, 0.52, 0.5)

    expect(state().line).toBeNull()
    expect(state().lineStart).toEqual({ x: 0.5, y: 0.5 })
    expect(screen.getByTestId('editor-message')).toHaveTextContent('La línea es muy corta: marca el segundo punto más lejos del primero.')
  })

  it('con una línea ya hecha, otro toque avisa en vez de dibujar', async () => {
    const { surface } = await renderEditor({ init: { tool: 'line', line: LINE } })

    tapAt(surface, 0.1, 0.1)

    expect(state().line).toEqual(LINE)
    expect(screen.getByTestId('editor-message')).toHaveTextContent('Ya hay una línea: arrastra sus extremos o bórrala para dibujar otra.')
  })

  it('"Invertir sentido" cambia el lado y "Borrar línea" la quita', async () => {
    const { user } = await renderEditor({ init: { tool: 'line', line: LINE } })

    await user.click(screen.getByRole('button', { name: 'Invertir sentido' }))
    expect(state().line?.exitSide).toBe('right')

    await user.click(screen.getByRole('button', { name: 'Borrar línea' }))
    expect(state().line).toBeNull()
  })

  it('en la línea de paso el botón dice "Invertir lado de afuera" y rotula Afuera y Adentro', async () => {
    await renderEditor({ init: { tool: 'line', line: LINE }, lineKind: 'passage' })

    expect(screen.getByRole('button', { name: 'Invertir lado de afuera' })).toBeInTheDocument()
    expect(screen.getByTestId('line-arrow-label')).toHaveTextContent('Afuera')
    expect(screen.getByTestId('line-inside-label')).toHaveTextContent('Adentro')
  })

  it('los extremos se arrastran y quedan en 0..1', async () => {
    await renderEditor({ init: { tool: 'line', line: LINE } })

    dragTo(screen.getByRole('button', { name: /^Extremo 1/ }), 0.1, 0.3)
    expect(state().line?.from).toEqual({ x: 0.1, y: 0.3 })

    dragTo(screen.getByRole('button', { name: /^Extremo 2/ }), 4, 0.6)
    expect(state().line?.to).toEqual({ x: 1, y: 0.6 })
  })

  it('arrastrar un extremo hasta dejar la línea muy corta se rechaza', async () => {
    await renderEditor({ init: { tool: 'line', line: LINE } })

    dragTo(screen.getByRole('button', { name: /^Extremo 2/ }), 0.21, 0.5)

    expect(state().line).toEqual(LINE)
    expect(screen.getByTestId('editor-message')).toHaveTextContent('La línea es muy corta')
  })

  it('cambiar de herramienta desde el lienzo no pierde lo dibujado', async () => {
    const { user } = await renderEditor({ init: { zones: [{ points: TRIANGLE }], line: LINE } })

    await user.click(screen.getByRole('button', { name: 'Línea de sentido' }))
    expect(state().tool).toBe('line')
    expect(screen.getByRole('button', { name: 'Invertir sentido' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Zona de lectura' }))
    expect(state().zones).toHaveLength(1)
    expect(state().line).toEqual(LINE)
  })
})

describe('ImageEditor: sin video', () => {
  it('con la señal caída muestra la cuadrícula, el rótulo y las zonas guardadas', async () => {
    playerMock.status = 'failed'
    await renderEditor({ init: { zones: [{ points: TRIANGLE }], line: LINE } })

    expect(screen.getByTestId('offline-grid')).toBeInTheDocument()
    expect(screen.getByText('Sin señal')).toBeInTheDocument()
    expect(screen.getByText('Se muestran las zonas guardadas')).toBeInTheDocument()
    expect(screen.getByTestId('zone-shape')).toBeInTheDocument()
    expect(screen.getByTestId('line-shape')).toBeInTheDocument()
  })

  it('no deja agregar puntos y lo explica', async () => {
    playerMock.status = 'failed'
    const { surface } = await renderEditor()

    tapAt(surface, 0.5, 0.5)

    expect(state().trace).toEqual([])
    expect(screen.getByTestId('editor-message')).toHaveTextContent('Sin video no se puede dibujar')
  })

  it('no deja mover puntos a ciegas (ni arrastrando ni con las flechas)', async () => {
    playerMock.status = 'failed'
    await renderEditor({ init: { zones: [{ points: TRIANGLE }] } })

    dragTo(screen.getByRole('button', { name: 'Punto 1 de la zona 1' }), 0.5, 0.5)
    fireEvent.keyDown(screen.getByRole('button', { name: 'Punto 1 de la zona 1' }), { key: 'ArrowRight' })

    expect(state().zones[0]?.points[0]).toEqual({ x: 0.2, y: 0.2 })
    expect(screen.getByTestId('editor-message')).toHaveTextContent('no se pueden mover los puntos a ciegas')
  })

  it('se puede elegir un punto y borrarlo, y borrar la zona', async () => {
    playerMock.status = 'failed'
    const { user } = await renderEditor({ init: { zones: [{ points: SQUARE }, { points: TRIANGLE }] } })

    pressPoint(screen.getByRole('button', { name: 'Punto 1 de la zona 1' }))
    await user.click(screen.getByRole('button', { name: 'Quitar punto' }))
    expect(state().zones[0]?.points).toHaveLength(3)

    pressPoint(screen.getByRole('button', { name: 'Punto 1 de la zona 2' }))
    await user.click(screen.getByRole('button', { name: 'Borrar zona' }))
    expect(state().zones).toHaveLength(1)
  })

  it('"Invertir" queda apagado sin video', async () => {
    playerMock.status = 'failed'
    await renderEditor({ init: { tool: 'line', line: LINE } })

    expect(screen.getByRole('button', { name: 'Invertir sentido' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Borrar línea' })).toBeEnabled()
  })

  it('"Reintentar" vuelve a pedir el video', async () => {
    playerMock.status = 'failed'
    const { user } = await renderEditor()

    await user.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(playerMock.retry).toHaveBeenCalledTimes(1)
  })

  it('una cámara desactivada dice "Desactivada" y no ofrece reintentar', async () => {
    await renderEditor({ active: false, init: { zones: [{ points: TRIANGLE }] } })

    expect(screen.getByText('Desactivada')).toBeInTheDocument()
    expect(screen.getByText(/Cámara desactivada\. Se muestran las zonas guardadas/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument()
  })

  it('mientras llega el video no se puede dibujar', async () => {
    playerMock.status = 'connecting'
    const original = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, 'videoWidth')
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { configurable: true, get: () => 0 })
    try {
      const { surface } = await renderEditor()
      tapAt(surface, 0.5, 0.5)

      expect(state().trace).toEqual([])
      expect(screen.getByTestId('editor-message')).toHaveTextContent('Espera a que llegue el video')
    } finally {
      if (original) Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', original)
    }
  })

  it('con video en vivo muestra la etiqueta "En vivo"', async () => {
    await renderEditor()

    expect(screen.getByText('En vivo')).toBeInTheDocument()
    expect(screen.queryByTestId('offline-grid')).not.toBeInTheDocument()
  })
})

describe('ImageEditor: solo lectura', () => {
  it('muestra el dibujo sin puntos que tocar ni botones de edición', async () => {
    await renderEditor({ readOnly: true, init: { zones: [{ points: TRIANGLE }], line: LINE } })

    expect(screen.getByTestId('zone-shape')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Punto/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Deshacer' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Herramienta del dibujo' })).not.toBeInTheDocument()
    expect(screen.getByText(/Solo lectura/)).toBeInTheDocument()
  })

  it('los toques no dibujan', async () => {
    const { surface } = await renderEditor({ readOnly: true })

    tapAt(surface, 0.5, 0.5)

    expect(state().trace).toEqual([])
  })
})

describe('ImageEditor: movimiento', () => {
  it('el relleno de la zona y la hoja solo usan opacidad y transform (sin animar el arrastre)', async () => {
    await renderEditor({ init: { zones: [{ points: TRIANGLE }] } })

    const shape = screen.getByTestId('zone-shape')
    expect(shape.getAttribute('class')).toContain('motion-reduce:transition-none')
    await act(async () => undefined)
  })
})

describe('ImageEditor: herramientas en celular', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('en celular las herramientas van bajo la imagen (no la tapan) y siguen siendo una sola botonera', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    const { user } = await renderEditor({ init: { zones: [{ points: TRIANGLE }], line: LINE } })
    const stage = screen.getByRole('group', { name: /^Imagen de Portón HD/ })

    const tools = screen.getAllByRole('group', { name: 'Herramienta del dibujo' })
    expect(tools).toHaveLength(1)
    expect(stage.contains(tools[0] as HTMLElement)).toBe(false)
    expect(within(tools[0] as HTMLElement).getByRole('button', { name: 'Zona de lectura' })).toHaveAttribute('aria-pressed', 'true')

    await user.click(within(tools[0] as HTMLElement).getByRole('button', { name: 'Línea de sentido' }))
    expect(state().tool).toBe('line')
  })

  it('en PC las herramientas van sobre la imagen', async () => {
    await renderEditor({ init: { zones: [{ points: TRIANGLE }] } })
    const stage = screen.getByRole('group', { name: /^Imagen de Portón HD/ })

    expect(stage.contains(screen.getByRole('group', { name: 'Herramienta del dibujo' }))).toBe(true)
  })
})

describe('ImageEditor: captura y cancelación del puntero', () => {
  it('captura el puntero al tocar el lienzo para recibir el "soltar" aunque el mouse salga', async () => {
    const { surface } = await renderEditor()
    const capture = vi.fn()
    const release = vi.fn()
    Object.assign(surface, { setPointerCapture: capture, releasePointerCapture: release })

    tapAt(surface, 0.3, 0.3, { kind: 'mouse' })

    expect(capture).toHaveBeenCalledWith(1)
    expect(release).toHaveBeenCalledWith(1)
    expect(state().trace).toHaveLength(1)
  })

  it('si el mouse se soltó fuera del lienzo (sin evento), el siguiente clic normal igual dibuja', async () => {
    const { surface } = await renderEditor()

    fireEvent.pointerDown(surface, { ...at(0.3, 0.3), pointerType: 'mouse', pointerId: 1, button: 0 })
    // No llega ningún pointerup: se soltó fuera.
    tapAt(surface, 0.6, 0.6, { kind: 'mouse' })

    expect(state().trace).toEqual([{ x: 0.6, y: 0.6 }])
  })

  it('pointercancel sobre el lienzo descarta el toque y libera el siguiente', async () => {
    const { surface } = await renderEditor()

    fireEvent.pointerDown(surface, { ...at(0.3, 0.3), pointerType: 'touch', pointerId: 4, button: 0 })
    fireEvent.pointerCancel(surface, { pointerType: 'touch', pointerId: 4 })
    expect(state().trace).toHaveLength(0)

    tapAt(surface, 0.5, 0.5, { pointerId: 5 })
    expect(state().trace).toEqual([{ x: 0.5, y: 0.5 }])
  })

  it('pointercancel durante el arrastre de un punto lo deja donde estaba y no bloquea el siguiente arrastre', async () => {
    await renderEditor({ init: { zones: [{ points: TRIANGLE }] } })
    const handle = screen.getByRole('button', { name: 'Punto 1 de la zona 1' })

    fireEvent.pointerDown(handle, { ...at(0.5, 0.5), pointerType: 'touch', pointerId: 2, button: 0 })
    fireEvent.pointerMove(handle, { ...at(0.9, 0.9), pointerType: 'touch', pointerId: 2 })
    fireEvent.pointerCancel(handle, { ...at(0.9, 0.9), pointerType: 'touch', pointerId: 2 })

    expect(state().zones[0]?.points[0]).toEqual({ x: 0.2, y: 0.2 })
    expect(state().history).toHaveLength(0)

    dragTo(screen.getByRole('button', { name: 'Punto 1 de la zona 1' }), 0.4, 0.3, { pointerId: 3 })
    expect(state().zones[0]?.points[0]).toEqual({ x: 0.4, y: 0.3 })
  })
})
